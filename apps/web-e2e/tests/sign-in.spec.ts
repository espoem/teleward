import { expect, test, type Page } from '@playwright/test';
import { loadEnv, type Account } from '../support/env.ts';
import { scopesOf } from '../support/hosted-login.ts';
import { totpCode } from '../support/totp.ts';

const { accounts } = loadEnv();
const apiUrl = 'http://localhost:3000';

/** Signs in through the hosted login and returns the access token the SPA received. */
async function signInThroughHostedLogin(page: Page, account: Account): Promise<string> {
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
		await codeField.fill(totpCode(account.totpSecret));
		await page.getByRole('button', { name: /sign in|verify|submit/i }).click();
	}
	const { access_token } = (await (await tokenResponse).json()) as { access_token?: string };
	expect(access_token).toBeTruthy();
	await expect(page).toHaveURL('/signed-in');
	return access_token!;
}

const storageLengths = (page: Page) =>
	page.evaluate(() => ({ local: window.localStorage.length, session: window.sessionStorage.length }));

for (const account of accounts) {
	test.describe(`${account.role}`, () => {
		test('signs in with PKCE, keeps tokens out of storage, and signs out', async ({ page }) => {
			await signInThroughHostedLogin(page, account);

			await expect(page.getByText(`Role: ${account.role}`)).toBeVisible();
			expect(await storageLengths(page)).toEqual({ local: 0, session: 0 });

			// The shell is role-aware and fails closed: clinicians get the four entries, a patient only a notice.
			const menu = page.getByRole('navigation', { name: 'Main' });
			if (account.role === 'patient') {
				await expect(menu).toHaveCount(0);
				await expect(page.getByRole('heading', { level: 1, name: 'No access to the monitoring area' })).toBeVisible();
			} else {
				await expect(menu.getByRole('listitem')).toHaveText([/^Stations/, /^Alerts/, /^Patients/, /^Schedule/]);
				await expect(menu.getByRole('link')).toHaveCount(1);
				await expect(page.getByRole('heading', { level: 1, name: 'Stations' })).toBeVisible();
			}

			// Memory does not survive a reload. The hosted session cookie makes the next sign-in silent.
			await page.reload();
			await expect(page).toHaveURL('/');
			await page.getByRole('button', { name: 'Sign in' }).click();
			await expect(page).toHaveURL('/signed-in');
			await expect(page.getByText(`Role: ${account.role}`)).toBeVisible();

			await page.getByRole('button', { name: 'Sign out' }).click();
			await expect(page).toHaveURL('/');
			expect(await storageLengths(page)).toEqual({ local: 0, session: 0 });
			await page.goto('/signed-in');
			await expect(page).toHaveURL('/');
			// Sign-out ended the hosted session too: the login form is back.
			await page.getByRole('button', { name: 'Sign in' }).click();
			await expect(page.getByLabel('Username')).toBeVisible();
		});

		test('api enforces the SMART scope user/*.read on GET /fhir/Patient', async ({ page, request }) => {
			const accessToken = await signInThroughHostedLogin(page, account);
			const scopes = scopesOf(accessToken);
			// The trigger grants each role exactly its own SMART scopes.
			expect(scopes.includes('patient/*.read')).toBe(account.role === 'patient');
			expect(scopes.includes('user/*.read')).toBe(account.role !== 'patient');
			const response = await request.get(`${apiUrl}/fhir/Patient`, {
				headers: { authorization: `Bearer ${accessToken}` },
			});

			if (account.role === 'patient') {
				expect(response.status()).toBe(403);
				expect(response.headers()['content-type']).toContain('application/problem+json');
				expect(await response.json()).toMatchObject({ status: 403, title: 'Forbidden' });
			} else {
				expect(response.status()).toBe(200);
				expect(await response.json()).toMatchObject({ resourceType: 'Bundle', type: 'searchset', total: 0 });
			}
		});
	});
}

test('api answers 401 problem+json without a token', async ({ request }) => {
	const response = await request.get(`${apiUrl}/fhir/Patient`);
	expect(response.status()).toBe(401);
	expect(response.headers()['content-type']).toContain('application/problem+json');
});
