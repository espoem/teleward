import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test';
import { loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

// The Station grid against the real media path: four Beds, each live at 360p in its own warm buffer, one Bed in
// Focus swapping to 720p with no black frame, and the switch latency measured in the page. Runs in Chromium,
// Firefox and WebKit (the `media-*` projects start stream-sim, the media-gateway and the web app).
const { accounts } = loadEnv();
const doctor = accounts.find((account) => account.role === 'doctor')!;

const BEDS = [1, 2, 3, 4] as const;
/** How many Focus switches are timed per mode and per browser. */
const SAMPLES = 20;
const MEASURE = 'teleward:focus-switch';

const tile = (page: Page, number: number) => page.getByRole('article', { name: `Bed ${number}` });
const focusButton = (page: Page, number: number) => tile(page, number).getByRole('button', { name: /Focus/ });

/** Nearest-rank percentile of a sorted list: small enough to read, and exact for the p50 and p95 we report. */
function percentile(sorted: number[], p: number): number {
	return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** Signs in and waits until every Bed's 360p tile is live. The first run also pulls the ffmpeg image. */
async function openGrid(page: Page) {
	await signInThroughHostedLogin(page, doctor);
	for (const number of BEDS) {
		await expect(tile(page, number).getByText('Live', { exact: true })).toBeVisible({ timeout: 90_000 });
	}
}

/** The 720p viewer sockets that are open now, so a test can wait for a preload to be let go. */
function trackHdSockets(page: Page) {
	const open = new Set<string>();
	page.on('websocket', (socket) => {
		if (!socket.url().endsWith('/720p')) return;
		open.add(socket.url());
		socket.on('close', () => open.delete(socket.url()));
	});
	return { count: () => open.size };
}

const decodedFrames = (video: Locator) =>
	video.evaluate((element: HTMLVideoElement) => element.getVideoPlaybackQuality().totalVideoFrames);

test('every Bed keeps a warm 360p buffer, and each buffer stays bounded', async ({ page }) => {
	test.setTimeout(180_000);
	await openGrid(page);
	const sample = () =>
		page.evaluate(() =>
			[...document.querySelectorAll<HTMLVideoElement>('video:not([data-rendition])')].map((video) => {
				const { buffered } = video;
				const start = buffered.length > 0 ? buffered.start(0) : 0;
				const end = buffered.length > 0 ? buffered.end(buffered.length - 1) : 0;
				return {
					frames: video.getVideoPlaybackQuality().totalVideoFrames,
					behind: Math.max(0, video.currentTime - start),
					span: end - start,
				};
			}),
		);

	const first = await sample();
	expect(first).toHaveLength(BEDS.length);
	let widestBehind = 0;
	let widestSpan = 0;
	// Long enough for several trims: the buffer keeps 3 s behind the playhead once 6 s have played.
	for (let second = 0; second < 24; second += 1) {
		await page.waitForTimeout(1000);
		for (const video of await sample()) {
			widestBehind = Math.max(widestBehind, video.behind);
			widestSpan = Math.max(widestSpan, video.span);
		}
	}
	const last = await sample();
	for (const [index, video] of last.entries()) {
		// 25 fps for 24 s is about 600 frames; 300 is far from a stall.
		expect(video.frames - first[index]!.frames).toBeGreaterThan(300);
	}
	// Trimmed behind the playhead: the played part never passes the 6 s bound by more than one fragment and a tick.
	expect(widestBehind).toBeLessThan(9);
	expect(widestSpan).toBeLessThan(13);
});

test('Focus swaps to 720p with no black frame while the other tiles stay live', async ({ page }) => {
	test.setTimeout(180_000);
	// Focus puts the other Beds below the first row. WebKit on Linux stops decoding a video that is outside the viewport
	// (measured in CI: 25 frames a second while visible, none while scrolled out, back within a second of scrolling in),
	// so a short viewport would measure that policy and not the app. This viewport keeps every tile in view.
	await page.setViewportSize({ width: 1280, height: 2400 });
	await openGrid(page);
	const hd = tile(page, 2).locator('video[data-rendition="720p"]');
	const sd = tile(page, 2).locator('video:not([data-rendition])');
	const others = [1, 3, 4].map((number) => tile(page, number).locator('video'));
	const othersBefore = await Promise.all(others.map((video) => decodedFrames(video.first())));

	// Sample what the clinician sees on every animation frame, from before the request until well after the swap:
	// the 720p video once it is shown, otherwise the 360p video. A black frame is a mean luminance near zero.
	const sampler = page.evaluate(
		() =>
			new Promise<{ frames: number; black: number; hdFrames: number; minLuma: number; unplayable: number }>(
				(resolve) => {
					const article = document.querySelector<HTMLElement>('article[aria-label="Bed 2"]')!;
					const sdVideo = article.querySelector<HTMLVideoElement>('video:not([data-rendition])')!;
					const hdVideo = article.querySelector<HTMLVideoElement>('video[data-rendition="720p"]')!;
					const canvas = document.createElement('canvas');
					canvas.width = 16;
					canvas.height = 9;
					const context = canvas.getContext('2d', { willReadFrequently: true })!;
					const result = { frames: 0, black: 0, hdFrames: 0, minLuma: 255, unplayable: 0 };
					const startedAt = performance.now();
					const tick = () => {
						const shown = article.dataset.hd === 'shown';
						const video = shown ? hdVideo : sdVideo;
						if (video.readyState < 2 || video.videoWidth === 0) result.unplayable += 1;
						context.drawImage(video, 0, 0, 16, 9);
						const { data } = context.getImageData(0, 0, 16, 9);
						let sum = 0;
						for (let index = 0; index < data.length; index += 4) {
							sum += 0.2126 * data[index]! + 0.7152 * data[index + 1]! + 0.0722 * data[index + 2]!;
						}
						const luma = sum / (data.length / 4);
						result.frames += 1;
						if (shown) result.hdFrames += 1;
						result.minLuma = Math.min(result.minLuma, luma);
						if (luma < 8) result.black += 1;
						if (performance.now() - startedAt < 7000) requestAnimationFrame(tick);
						else resolve(result);
					};
					requestAnimationFrame(tick);
				},
			),
	);

	await page.waitForTimeout(500);
	await focusButton(page, 2).click();
	await expect(tile(page, 2)).toHaveAttribute('data-focused', '');
	await expect(tile(page, 2)).toHaveAttribute('data-hd', 'shown', { timeout: 30_000 });
	await expect(tile(page, 2).getByText('Live, 720p.')).toBeVisible();

	const seen = await sampler;
	// The grid kept drawing frames the whole time, none of them black, and none from a video that had no picture.
	expect(seen.frames).toBeGreaterThan(60);
	expect(seen.black, `minimum luminance seen: ${seen.minLuma}`).toBe(0);
	expect(seen.unplayable).toBe(0);
	// The 720p video really was on screen, and it is a 1280x720 picture.
	expect(seen.hdFrames).toBeGreaterThan(20);
	expect(await hd.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(1280);
	expect(await sd.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBe(640);

	// The other Beds stayed live at 360p the whole time, and the focused Bed's 360p buffer is still warm underneath.
	const viewportHeight = await page.evaluate(() => window.innerHeight);
	for (const number of [1, 3, 4]) {
		const box = (await tile(page, number).boundingBox())!;
		expect(box.y + box.height, `Bed ${number} must be in view for its frames to count`).toBeLessThanOrEqual(
			viewportHeight,
		);
	}
	const othersAfter = await Promise.all(others.map((video) => decodedFrames(video.first())));
	for (const [index, frames] of othersAfter.entries()) expect(frames - othersBefore[index]!).toBeGreaterThan(100);
	for (const number of [1, 3, 4]) await expect(tile(page, number).getByText('Live', { exact: true })).toBeVisible();
	const warmBefore = await decodedFrames(sd);
	await page.waitForTimeout(1000);
	expect((await decodedFrames(sd)) - warmBefore).toBeGreaterThan(15);

	// Leaving Focus goes back to the 360p picture at once (the pointer still rests here, so 720p stays warm).
	await page.keyboard.press('Escape');
	await expect(tile(page, 2)).not.toHaveAttribute('data-focused', '');
	await expect(tile(page, 2)).not.toHaveAttribute('data-hd', 'shown');
});

test('the Focus switch latency is measured in the page and reported', async ({ page }, testInfo) => {
	test.setTimeout(600_000);
	await openGrid(page);
	const hdSockets = trackHdSockets(page);
	const bed = tile(page, 2);

	const readSamples = () =>
		page.evaluate((name) => {
			const entries = performance.getEntriesByName(name) as PerformanceMeasure[];
			performance.clearMeasures(name);
			return entries.map((entry) => ({ ms: entry.duration, ...(entry.detail as { streamId: string; warm: boolean }) }));
		}, MEASURE);
	const leaveFocus = async () => {
		await page.keyboard.press('Escape');
		await page.mouse.move(0, 0);
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		// The 720p feed closes after the preload grace period: the next cold switch starts from nothing.
		await expect.poll(hdSockets.count, { timeout: 15_000 }).toBe(0);
	};
	await readSamples();

	// Cold: nothing preloaded. A programmatic click neither moves the pointer nor focuses the button.
	const cold: number[] = [];
	for (let run = 0; run < SAMPLES; run += 1) {
		await focusButton(page, 2).evaluate((button: HTMLButtonElement) => button.click());
		await expect(bed).toHaveAttribute('data-hd', 'shown', { timeout: 30_000 });
		await expect
			.poll(async () => await page.evaluate((name) => performance.getEntriesByName(name).length, MEASURE))
			.toBe(1);
		const [sample] = await readSamples();
		expect(sample).toMatchObject({ streamId: 'bed-2', warm: false });
		cold.push(sample!.ms);
		await leaveFocus();
	}

	// Warm: the pointer rests on the tile until its 720p feed has a frame, then the clinician asks for Focus.
	const warm: number[] = [];
	for (let run = 0; run < SAMPLES; run += 1) {
		await bed.hover();
		await expect(bed).toHaveAttribute('data-hd', 'ready', { timeout: 30_000 });
		await focusButton(page, 2).click();
		await expect(bed).toHaveAttribute('data-hd', 'shown');
		await expect
			.poll(async () => await page.evaluate((name) => performance.getEntriesByName(name).length, MEASURE))
			.toBe(1);
		const [sample] = await readSamples();
		expect(sample).toMatchObject({ streamId: 'bed-2', warm: true });
		warm.push(sample!.ms);
		await leaveFocus();
	}

	const summary = Object.fromEntries(
		Object.entries({ cold, warm }).map(([mode, values]) => {
			const sorted = values.toSorted((a, b) => a - b);
			return [
				mode,
				{
					samples: sorted.length,
					p50: Math.round(percentile(sorted, 50)),
					p95: Math.round(percentile(sorted, 95)),
					max: Math.round(sorted.at(-1)!),
				},
			];
		}),
	);
	const report = { engine: testInfo.project.name, unit: 'ms', ...summary };
	console.log(`FOCUS_SWITCH_LATENCY ${JSON.stringify(report)}`);
	// Every sample too, so the numbers can be computed again from the committed evidence (scripts/evidence.ts).
	console.log(`FOCUS_SWITCH_SAMPLES ${JSON.stringify({ engine: report.engine, unit: report.unit, cold, warm })}`);
	await testInfo.attach('focus-switch-latency.json', {
		body: JSON.stringify(report, null, 2),
		contentType: 'application/json',
	});

	// Budgets: a warm swap is a frame or two; a cold swap waits for a connection and one GOP at most.
	expect(summary.warm!.p95).toBeLessThan(500);
	expect(summary.cold!.p95).toBeLessThan(4000);
});

test('a lost 360p connection shows Reconnecting and recovers on its own', async ({ page }) => {
	test.setTimeout(180_000);
	let current: WebSocketRoute | undefined;
	let connections = 0;
	let outage = false;
	await page.routeWebSocket(/:8090\/streams\/bed-1$/, async (route) => {
		connections += 1;
		// While the gateway is "down", the browser's attempt waits, so Reconnecting stays on screen long enough to see.
		if (outage) await new Promise((resolve) => setTimeout(resolve, 3000));
		route.connectToServer();
		current = route;
	});
	await openGrid(page);
	const bed = tile(page, 1);
	const connectionsBefore = connections;
	await expect.poll(() => current).toBeDefined();

	outage = true;
	await current!.close({ code: 1011, reason: 'test outage' });
	// Shape plus text: the label says Reconnecting and the note says why.
	await expect(bed.getByText('Reconnecting', { exact: true })).toBeVisible();
	await expect(bed.locator('.mark-reconnecting')).toBeVisible();
	await expect(bed.getByText('The connection was lost. Reconnecting.')).toBeVisible();
	await expect(bed).toHaveAttribute('data-status', 'reconnecting');

	outage = false;
	await expect(bed.getByText('Live', { exact: true })).toBeVisible({ timeout: 30_000 });
	expect(connections).toBeGreaterThan(connectionsBefore);
	// The other Beds never noticed.
	for (const number of [2, 3, 4]) await expect(tile(page, number).getByText('Live', { exact: true })).toBeVisible();
});

test('a lost 720p connection falls back to the 360p picture, says so, and recovers', async ({ page }) => {
	test.setTimeout(180_000);
	let current: WebSocketRoute | undefined;
	let outage = false;
	await page.routeWebSocket(/:8090\/streams\/bed-2\/720p$/, async (route) => {
		if (outage) await new Promise((resolve) => setTimeout(resolve, 3000));
		route.connectToServer();
		current = route;
	});
	await openGrid(page);
	const bed = tile(page, 2);
	await focusButton(page, 2).click();
	await expect(bed).toHaveAttribute('data-hd', 'shown', { timeout: 30_000 });

	outage = true;
	await current!.close({ code: 1011, reason: 'test outage' });
	await expect(bed).toHaveAttribute('data-hd', 'off');
	await expect(bed.getByText('Reconnecting', { exact: true })).toBeVisible();
	await expect(bed.getByText('Reconnecting 720p. Showing 360p.')).toBeVisible();
	// The 360p video underneath never stopped: there is always a picture.
	const sd = bed.locator('video:not([data-rendition])');
	const before = await decodedFrames(sd);
	await page.waitForTimeout(1000);
	expect((await decodedFrames(sd)) - before).toBeGreaterThan(15);

	outage = false;
	await expect(bed).toHaveAttribute('data-hd', 'shown', { timeout: 30_000 });
	await expect(bed.getByText('Live, 720p.')).toBeVisible();
});

test('the keyboard switches Focus: arrows move, Enter focuses, Escape leaves', async ({ page }) => {
	test.setTimeout(180_000);
	await openGrid(page);
	const activeLabel = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');

	await focusButton(page, 1).focus();
	// One roving tab stop: only the Bed the keyboard is on is in the tab order.
	expect(
		await page.locator('button[data-focus-control]').evaluateAll((all) => all.map((b) => (b as HTMLElement).tabIndex)),
	).toEqual([0, -1, -1, -1]);
	await page.keyboard.press('ArrowRight');
	expect(await activeLabel()).toBe('Focus Bed 2');
	expect(
		await page.locator('button[data-focus-control]').evaluateAll((all) => all.map((b) => (b as HTMLElement).tabIndex)),
	).toEqual([-1, 0, -1, -1]);
	await page.keyboard.press('End');
	expect(await activeLabel()).toBe('Focus Bed 4');
	await page.keyboard.press('ArrowLeft');
	expect(await activeLabel()).toBe('Focus Bed 3');

	// Tab leaves the grid instead of walking through every Bed.
	await page.keyboard.press('Tab');
	expect(await activeLabel()).not.toMatch(/^Focus Bed/);
	await page.keyboard.press('Shift+Tab');
	expect(await activeLabel()).toBe('Focus Bed 3');

	// Keyboard focus preloads 720p, so Enter swaps within a frame or two.
	await expect(tile(page, 3)).toHaveAttribute('data-hd', 'ready', { timeout: 30_000 });
	await page.keyboard.press('Enter');
	await expect(tile(page, 3)).toHaveAttribute('data-focused', '');
	await expect(tile(page, 3)).toHaveAttribute('data-hd', 'shown');
	expect(await activeLabel()).toBe('Leave Focus on Bed 3');
	await expect(page.getByText('Bed 3 is in Focus at 720p.')).toBeAttached();

	await page.keyboard.press('Escape');
	await expect(tile(page, 3)).not.toHaveAttribute('data-focused', '');
	await expect(tile(page, 3)).toHaveAttribute('data-hd', 'ready');
	await expect(page.getByText('Focus left. All Beds show 360p.')).toBeAttached();

	// Space works like Enter, and the second press leaves Focus again.
	await page.keyboard.press('Space');
	await expect(tile(page, 3)).toHaveAttribute('data-focused', '');
	await page.keyboard.press('Space');
	await expect(tile(page, 3)).not.toHaveAttribute('data-focused', '');
});

test('prefers-reduced-motion removes the movement of the swap', async ({ page }) => {
	test.setTimeout(180_000);
	await openGrid(page);
	const fadeSeconds = () =>
		tile(page, 1)
			.locator('video[data-rendition="720p"]')
			.evaluate((video) => Number.parseFloat(getComputedStyle(video).transitionDuration));
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	expect(await fadeSeconds()).toBeGreaterThan(0);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	expect(await fadeSeconds()).toBe(0);

	// Under reduced motion the swap still works; it just does not fade.
	await focusButton(page, 1).click();
	await expect(tile(page, 1)).toHaveAttribute('data-hd', 'shown', { timeout: 30_000 });
});

test('a full SourceBuffer is trimmed and retried: playback goes on and nothing reconnects', async ({ page }) => {
	test.setTimeout(180_000);
	// The browser raises QuotaExceededError itself only after minutes; this makes the next append raise it once.
	await page.addInitScript(() => {
		// Counts what the player does around the failure, in the page: the removals after arming, and whether the fragment
		// that was refused is appended again to the same buffer (identified by its length and a sample of its bytes).
		const state = {
			armed: false,
			thrown: 0,
			failed: undefined as string | undefined,
			failedOn: undefined as SourceBuffer | undefined,
			removals: [] as { start: number; end: number }[],
			reappended: 0,
		};
		(window as unknown as { quotaProbe: typeof state }).quotaProbe = state;
		const append = SourceBuffer.prototype.appendBuffer;
		SourceBuffer.prototype.appendBuffer = function (this: SourceBuffer, data: BufferSource) {
			const bytes = ArrayBuffer.isView(data)
				? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
				: new Uint8Array(data);
			let sum = 0;
			for (let index = 0; index < bytes.length; index += Math.max(1, Math.floor(bytes.length / 64)))
				sum += bytes[index]!;
			const key = `${bytes.length}:${sum}`;
			if (state.armed) {
				state.armed = false;
				state.thrown += 1;
				state.failed = key;
				state.failedOn = this;
				throw new DOMException('The SourceBuffer is full.', 'QuotaExceededError');
			}
			const result = append.call(this, data);
			// The four Beds carry the same picture, so the bytes alone could match another tile's append.
			if (state.failed === key && state.failedOn === this) state.reappended += 1;
			return result;
		};
		const remove = SourceBuffer.prototype.remove;
		SourceBuffer.prototype.remove = function (this: SourceBuffer, start: number, end: number) {
			if (state.thrown > 0) state.removals.push({ start, end });
			return remove.call(this, start, end);
		};
	});
	const viewerSockets: string[] = [];
	page.on('websocket', (socket) => {
		if (socket.url().includes(':8090/streams/')) viewerSockets.push(socket.url());
	});
	await openGrid(page);
	// Let some video play so there is played video to trim.
	for (const number of BEDS) {
		await expect
			.poll(() => decodedFrames(tile(page, number).locator('video').first()), { timeout: 30_000 })
			.toBeGreaterThan(90);
	}
	const socketsBefore = viewerSockets.length;
	const framesBefore = await Promise.all(
		BEDS.map((number) => decodedFrames(tile(page, number).locator('video').first())),
	);

	await page.evaluate(() => {
		(window as unknown as { quotaProbe: { armed: boolean } }).quotaProbe.armed = true;
	});
	await expect
		.poll(() => page.evaluate(() => (window as unknown as { quotaProbe: { thrown: number } }).quotaProbe.thrown), {
			timeout: 15_000,
		})
		.toBe(1);

	// Wait for the frames themselves, not a fixed time: playback must go on past the trimmed append.
	for (const [index, number] of BEDS.entries()) {
		await expect(tile(page, number).getByText('Live', { exact: true })).toBeVisible();
		await expect
			.poll(async () => (await decodedFrames(tile(page, number).locator('video').first())) - framesBefore[index]!, {
				timeout: 30_000,
			})
			.toBeGreaterThan(60);
	}
	// Handled in place: no Bed had to reconnect.
	expect(viewerSockets.length).toBe(socketsBefore);
	// The way it was handled: played video was removed (a non-empty span), and the refused fragment went in again.
	const probe = await page.evaluate(
		() =>
			(window as unknown as { quotaProbe: { removals: { start: number; end: number }[]; reappended: number } })
				.quotaProbe,
	);
	expect(probe.removals.length).toBeGreaterThan(0);
	expect(probe.removals.every((span) => span.end > span.start)).toBe(true);
	expect(probe.reappended).toBe(1);
});
