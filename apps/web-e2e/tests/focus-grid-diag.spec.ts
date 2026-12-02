import { test, type Page } from '@playwright/test';
import { loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

const { accounts } = loadEnv();
const doctor = accounts.find((a) => a.role === 'doctor')!;
const tile = (page: Page, n: number) => page.getByRole('article', { name: `Bed ${n}` });
const VARIANTS = ['default', 'tall', 'scroll-to-others'] as const;

for (const variant of VARIANTS) {
	test(`diag ${variant}`, async ({ page }) => {
		test.setTimeout(180_000);
		if (variant === 'tall') await page.setViewportSize({ width: 1280, height: 2400 });
		await signInThroughHostedLogin(page, doctor);
		for (const n of [1, 2, 3, 4]) await tile(page, n).getByText('Live', { exact: true }).waitFor({ timeout: 90_000 });
		await page.waitForTimeout(3000);
		const log = page.evaluate(
			(v) =>
				new Promise<string>((resolve) => {
					const vids = [1, 3, 4].map((n) =>
						document.querySelector<HTMLVideoElement>(`article[aria-label="Bed ${n}"] video:not([data-rendition])`)!,
					);
					const article = document.querySelector<HTMLElement>('article[aria-label="Bed 2"]')!;
					const out: string[] = [];
					const snap = () => vids.map((x) => [x.getVideoPlaybackQuality().totalVideoFrames, x.currentTime] as const);
					let prev = snap();
					let t = 0;
					const iv = setInterval(() => {
						t += 1;
						if (v === 'scroll-to-others' && t === 5) vids[0]!.scrollIntoView();
						const cur = snap();
						out.push(
							cur
								.map(
									(c, i) =>
										`${c[0] - prev[i]![0]}f/lag${(vids[i]!.buffered.length ? vids[i]!.buffered.end(vids[i]!.buffered.length - 1) - c[1] : -1).toFixed(1)}/top${Math.round(vids[i]!.getBoundingClientRect().top)}`,
								)
								.join(' ') + `@${article.dataset.hd}`,
						);
						prev = cur;
						if (t >= 9) {
							clearInterval(iv);
							resolve(`vh=${innerHeight} ` + out.join(' | '));
						}
					}, 1000);
				}),
			variant,
		);
		await page.waitForTimeout(1000);
		await tile(page, 2).getByRole('button', { name: /Focus/ }).click();
		console.log(`DIAG3 ${variant}: ` + (await log));
	});
}
