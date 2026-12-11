import { expect, type Page } from '@playwright/test';
import type { Account } from './env.ts';
import { unusedTotpCode } from './totp.ts';

/** Signs in through the hosted login and returns the access token the SPA received. */
export async function signInThroughHostedLogin(page: Page, account: Account): Promise<string> {
	await page.goto('/');
	await page.getByRole('button', { name: 'Sign in' }).click();
	await page.getByLabel('Username').fill(account.email);
	await page.getByLabel('Password').fill(account.password);
	const tokenResponse = page.waitForResponse((response) => response.url().endsWith('/oauth2/token'));
	await page.getByRole('button', { name: 'Sign in' }).click();
	// Real Cognito asks clinicians for a TOTP code after the password; floci's hosted login never does.
	const codeField = page.getByLabel(/code/i);
	const next = await Promise.race([
		page.waitForURL('**/signed-in').then(() => 'signed-in'),
		codeField.waitFor({ state: 'visible' }).then(() => 'code'),
	]);
	if (next === 'code' && account.totpSecret) {
		await codeField.fill(await unusedTotpCode(account.totpSecret));
		await page.getByRole('button', { name: /sign in|verify|submit/i }).click();
	}
	const { access_token } = (await (await tokenResponse).json()) as { access_token?: string };
	expect(access_token).toBeTruthy();
	await expect(page).toHaveURL('/signed-in');
	return access_token!;
}
