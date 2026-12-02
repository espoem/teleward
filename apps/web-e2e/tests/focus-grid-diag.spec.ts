import { test, type Page } from '@playwright/test';
import { loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

const { accounts } = loadEnv();
const doctor = accounts.find((a) => a.role === 'doctor')!;
const tile = (page: Page, n: number) => page.getByRole('article', { name: `Bed ${n}` });
const VARIANTS = ['focus', 'hover-only', 'focus-pause-underneath', 'focus-pause-one-other'] as const;

for (const variant of VARIANTS) {
	test(`diag ${variant}`, async ({ page }) => {
		test.setTimeout(180_000);
		await signInThroughHostedLogin(page, doctor);
		for (const n of [1, 2, 3, 4]) await tile(page, n).getByText('Live', { exact: true }).waitFor({ timeout: 90_000 });
		await page.waitForTimeout(3000);
		const log = page.evaluate(
			(v) =>
				new Promise<string>((resolve) => {
					const vids = [1, 2, 3, 4].map((n) =>
						document.querySelector<HTMLVideoElement>(`article[aria-label="Bed ${n}"] video:not([data-rendition])`)!,
					);
					const article = document.querySelector<HTMLElement>('article[aria-label="Bed 2"]')!;
					const out: string[] = [];
					const snap = () =>
						vids.map(
							(x) =>
								[
									x.getVideoPlaybackQuality().totalVideoFrames,
									x.getVideoPlaybackQuality().droppedVideoFrames,
									x.currentTime,
									x.readyState,
									x.paused ? 1 : 0,
								] as const,
						);
					let prev = snap();
					let t = 0;
					const iv = setInterval(() => {
						t += 1;
						if (v === 'focus-pause-underneath' && article.dataset.hd === 'shown' && t === 4) vids[1]!.pause();
						if (v === 'focus-pause-one-other' && article.dataset.hd === 'shown' && t === 4) vids[0]!.pause();
						const cur = snap();
						out.push(
							cur
								.map(
									(c, i) =>
										`${c[0] - prev[i]![0]}f/${(c[2] - prev[i]![2]).toFixed(1)}s/d${c[1] - prev[i]![1]}/rs${c[3]}${c[4] ? 'P' : ''}`,
								)
								.join(' ') + `@${article.dataset.hd}`,
						);
						prev = cur;
						if (t >= 10) {
							clearInterval(iv);
							resolve(`cores=${navigator.hardwareConcurrency} ` + out.join(' | '));
						}
					}, 1000);
				}),
			variant,
		);
		await page.waitForTimeout(1000);
		if (variant === 'hover-only') await tile(page, 2).hover();
		else await tile(page, 2).getByRole('button', { name: /Focus/ }).click();
		console.log(`DIAG2 ${variant}: ` + (await log));
	});
}
