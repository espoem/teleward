import { expect, test, type Page } from '@playwright/test';
import { linkDemoPatient } from '../support/seed.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';
import { apiUrl, loadEnv } from '../support/env.ts';
import { scopesOf } from '../support/hosted-login.ts';

const { accounts } = loadEnv();

// The patient account reads through the api's `sub` link.
test.beforeAll(linkDemoPatient);

const storageLengths = (page: Page) =>
	page.evaluate(() => ({ local: window.localStorage.length, session: window.sessionStorage.length }));

for (const account of accounts) {
	test.describe(`${account.role}`, () => {
		test('signs in with PKCE, keeps tokens out of storage, and signs out', async ({ page }) => {
			await signInThroughHostedLogin(page, account);

			await expect(page.getByText(`Role: ${account.role}`)).toBeVisible();
			expect(await storageLengths(page)).toEqual({ local: 0, session: 0 });

			// The shell is role-aware and fails closed: clinicians get the four entries, a patient the booking page and no menu.
			const menu = page.getByRole('navigation', { name: 'Main' });
			if (account.role === 'patient') {
				await expect(menu).toHaveCount(0);
				await expect(page.getByRole('heading', { level: 1, name: 'My appointments' })).toBeVisible();
				await expect(page.getByRole('heading', { name: 'No access to the monitoring area' })).toHaveCount(0);
			} else {
				await expect(menu.getByRole('listitem')).toHaveText([/^Stations/, /^Alerts/, /^Patients/, /^Schedule/]);
				await expect(menu.getByRole('link')).toHaveCount(4);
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

		test('api enforces the SMART scopes on GET /fhir/Patient', async ({ page, request }) => {
			const accessToken = await signInThroughHostedLogin(page, account);
			const scopes = scopesOf(accessToken);
			// The trigger grants each role exactly its own SMART scopes; only clinicians write.
			expect(scopes.includes('patient/*.read')).toBe(account.role === 'patient');
			expect(scopes.includes('patient/Appointment.*')).toBe(account.role === 'patient');
			expect(scopes.includes('user/Appointment.*')).toBe(account.role !== 'patient');
			expect(scopes.includes('user/*.read')).toBe(account.role !== 'patient');
			expect(scopes.includes('user/*.write')).toBe(account.role !== 'patient');
			const response = await request.get(`${apiUrl}/fhir/Patient`, {
				headers: { authorization: `Bearer ${accessToken}` },
			});

			expect(response.status()).toBe(200);
			const bundle = (await response.json()) as { resourceType: string; type: string; entry?: unknown[] };
			expect(bundle).toMatchObject({ resourceType: 'Bundle', type: 'searchset' });
			// The seeded patient account is linked to one Patient (the api's `sub` link), so a patient token sees at most that one.
			if (account.role === 'patient') expect((bundle.entry ?? []).length).toBeLessThanOrEqual(1);
		});
	});
}

test('api answers 401 OperationOutcome on /fhir and problem+json on /graphql without a token', async ({ request }) => {
	const fhir = await request.get(`${apiUrl}/fhir/Patient`);
	expect(fhir.status()).toBe(401);
	expect(fhir.headers()['content-type']).toContain('application/fhir+json');
	const graphql = await request.post(`${apiUrl}/graphql`, { data: { query: '{ patients { totalCount } }' } });
	expect(graphql.status()).toBe(401);
	expect(graphql.headers()['content-type']).toContain('application/problem+json');
});
