import { expect, test } from '@playwright/test';
import { loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

// One synthetic Bed plays in the doctor's Rack tile, in Chromium, Firefox and WebKit. Frames are counted from the
// decoder (getVideoPlaybackQuality), not from the DOM, so a frozen or black video fails. Needs stream-sim,
// media-gateway and the web app: the `media-*` projects start them (playwright.config.ts).
const { accounts } = loadEnv();
const doctor = accounts.find((account) => account.role === 'doctor')!;

/** One GOP is a second of video; the tile must play within one GOP of joining, plus connection and decode slack. */
const JOIN_BUDGET_MS = 4000;

test('the doctor sees one live Bed tile that decodes frames', async ({ page }) => {
	// The first run in a browser also pulls the ffmpeg image and warms the dev server.
	test.setTimeout(120_000);
	const sockets: string[] = [];
	page.on('websocket', (socket) => sockets.push(socket.url()));
	await signInThroughHostedLogin(page, doctor);
	const joinedAt = Date.now();

	const tile = page.getByRole('article', { name: 'Bed 1' });
	const video = tile.locator('video:not([data-rendition])');
	const decodedFrames = () =>
		video.evaluate((element: HTMLVideoElement) => element.getVideoPlaybackQuality().totalVideoFrames);

	// Live means the video element is playing, not that a socket opened: the label waits for the `playing` event.
	await expect(tile.getByText('Live', { exact: true })).toBeVisible({ timeout: 30_000 });
	await expect.poll(decodedFrames, { timeout: 10_000 }).toBeGreaterThan(0);
	expect(Date.now() - joinedAt).toBeLessThan(JOIN_BUDGET_MS);

	// The Stream keeps decoding in real time (25 fps): about 37 frames in 1.5 s, so 15 is far from a stall.
	const before = await decodedFrames();
	await page.waitForTimeout(1500);
	expect((await decodedFrames()) - before).toBeGreaterThan(15);

	// Tile state is a shape plus a text label, and the note says it in words.
	await expect(tile.locator('.mark-live')).toHaveText('Live');
	await expect(tile.getByText('Live, 360p.')).toBeVisible();

	// Every viewer socket goes to the gateway's viewer path of a Bed in the grid, at 360p (nobody asked for Focus, so
	// no 720p feed is open), and the access token is in none of the URLs. (The dev server's own hot-reload socket is
	// not one of them; development mounts each tile twice, so there may be two sockets per Bed.)
	const viewerUrls = sockets.map((socket) => new URL(socket)).filter((url) => url.port === '8090');
	expect(viewerUrls.length).toBeGreaterThan(0);
	for (const url of viewerUrls) {
		expect(url.pathname).toMatch(/^\/streams\/bed-[1-4]$/);
		expect(url.search).toBe('');
		expect(url.username).toBe('');
	}
});
