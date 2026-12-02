import { test, type Page } from '@playwright/test';
import { loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';
const { accounts } = loadEnv();
const doctor = accounts.find((a) => a.role === 'doctor')!;
const tile = (page: Page, n: number) => page.getByRole('article', { name: `Bed ${n}` });
for (const MODE of ['sampler', 'rvfc', 'none'])
	test(`diag ${MODE}`, async ({ page }) => {
		test.setTimeout(180_000);
		await signInThroughHostedLogin(page, doctor);
		for (const n of [1, 2, 3, 4]) await tile(page, n).getByText('Live', { exact: true }).waitFor({ timeout: 90_000 });
		await page.waitForTimeout(3000);
		const log = page.evaluate(
			(mode) =>
				new Promise<string>((resolve) => {
					const vids = [1, 3, 4].map((n) =>
						document.querySelector<HTMLVideoElement>(`article[aria-label="Bed ${n}"] video`)!,
					);
					const article = document.querySelector<HTMLElement>('article[aria-label="Bed 2"]')!;
					const sd = article.querySelector<HTMLVideoElement>('video:not([data-rendition])')!;
					const hd = article.querySelector<HTMLVideoElement>('video[data-rendition="720p"]')!;
					const canvas = document.createElement('canvas');
					canvas.width = 16;
					canvas.height = 9;
					const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
					const out: string[] = [];
					let maxGap = 0;
					let last = performance.now();
					let rafs = 0;
					const t0 = performance.now();
					let prev = vids.map((v) => v.getVideoPlaybackQuality().totalVideoFrames);
					const tick = () => {
						const now = performance.now();
						maxGap = Math.max(maxGap, now - last);
						last = now;
						rafs += 1;
						if (mode === 'sampler') {
							const v = article.dataset.hd === 'shown' ? hd : sd;
							ctx.drawImage(v, 0, 0, 16, 9);
							ctx.getImageData(0, 0, 16, 9);
						}
						if (now - t0 < 9000) requestAnimationFrame(tick);
						else {
							clearInterval(iv);
							resolve(out.join(' | ') + ` maxRafGap=${maxGap.toFixed(0)} rafs=${rafs}`);
						}
					};
					const iv = setInterval(() => {
						const cur = vids.map((v) => v.getVideoPlaybackQuality().totalVideoFrames);
						out.push(cur.map((c, i) => c - prev[i]!).join(',') + `@${article.dataset.hd}`);
						prev = cur;
					}, 1000);
					if (mode === 'rvfc') {
						for (const v of [sd, hd]) {
							const onFrame = () => {
								if ((article.dataset.hd === 'shown') === (v === hd)) {
									ctx.drawImage(v, 0, 0, 16, 9);
									ctx.getImageData(0, 0, 16, 9);
								}
								v.requestVideoFrameCallback(onFrame);
							};
							v.requestVideoFrameCallback(onFrame);
						}
					}
					requestAnimationFrame(tick);
				}),
			MODE,
		);
		await page.waitForTimeout(1000);
		await tile(page, 2).getByRole('button', { name: /Focus/ }).click();
		console.log(`DIAG ${MODE}: ` + (await log));
	});
