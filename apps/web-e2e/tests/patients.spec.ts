import { expect, test } from '@playwright/test';
import { loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

const { accounts } = loadEnv();
const doctor = accounts.find((account) => account.role === 'doctor')!;
const apiUrl = 'http://localhost:3000';

test('a Patient recorded through the FHIR API appears in the dashboard list read over GraphQL', async ({
	page,
	request,
}) => {
	const accessToken = await signInThroughHostedLogin(page, doctor);
	// A unique name per run: the database outlives the run, and the list shows the newest Patient first.
	const name = `E2E Patient ${Date.now()}`;
	const created = await request.post(`${apiUrl}/fhir/Patient`, {
		headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/fhir+json' },
		data: { resourceType: 'Patient', name: [{ text: name }], birthDate: '1992-05-14' },
	});
	expect(created.status()).toBe(201);

	await page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('link', { name: /Patients/ })
		.click();
	await expect(page).toHaveURL('/signed-in/patients');
	await expect(page.getByRole('heading', { level: 1, name: 'Patients' })).toBeVisible();
	await expect(page.getByRole('cell', { name })).toBeVisible();
	await expect(page.getByRole('cell', { name: '1992-05-14' }).first()).toBeVisible();
});

test('the list shows an error label, not an empty list, when the api refuses the query', async ({ page }) => {
	await signInThroughHostedLogin(page, doctor);
	await page.route('**/graphql', (route) => route.fulfill({ status: 500, body: '{}' }));
	await page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('link', { name: /Patients/ })
		.click();
	await expect(page.getByText('Patients could not be loaded')).toBeVisible();
});
