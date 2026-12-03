import { expect, test, type Page, type Request } from '@playwright/test';
import { apiUrl, loadEnv } from '../support/env.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

// Real-user monitoring and the browser half of the end-to-end trace (docs/adr/0013): the page reports Web Vitals and
// spans through the api's same-origin /rum endpoint, and sends `traceparent` to the api only.

const { accounts } = loadEnv();
const doctor = accounts.find((account) => account.role === 'doctor')!;

/** web-vitals reports when the page is hidden; a headless page never is, so say so (the page checks the state). */
async function hidePage(page: Page) {
	await page.evaluate(() => {
		Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
		document.dispatchEvent(new Event('visibilitychange'));
	});
}

const bodyOf = (request: Request) => JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;

test('a page load reports Web Vitals through the api, one histogram point per metric with a route label', async ({
	page,
}) => {
	const metricsRequest = page.waitForRequest(
		(request) => request.url().endsWith('/rum/v1/metrics') && JSON.stringify(bodyOf(request)).includes('web_vital'),
	);
	await page.goto('/en/directory');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await page.waitForTimeout(500);
	await hidePage(page);
	const request = await metricsRequest;
	const response = await request.response();
	expect(response?.status()).toBe(204);
	const text = JSON.stringify(bodyOf(request));
	expect(text).toContain('teleward.web_vital.');
	expect(text).toContain('routes/directory/index');
	// No URL, query or element reaches the collector.
	expect(text).not.toContain('/en/directory');
});

test('the click that acknowledges an Alert is one trace; traceparent goes to the api and to no one else', async ({
	page,
	request,
}) => {
	const outgoing: { url: string; traceparent: string | undefined }[] = [];
	page.on('request', (outgoingRequest) =>
		outgoing.push({ url: outgoingRequest.url(), traceparent: outgoingRequest.headers()['traceparent'] }),
	);
	const accessToken = await signInThroughHostedLogin(page, doctor);
	const auth = { authorization: `Bearer ${accessToken}`, 'content-type': 'application/fhir+json' };
	const patient = await request.post(`${apiUrl}/fhir/Patient`, {
		headers: auth,
		data: { resourceType: 'Patient', name: [{ text: `Trace ${Date.now()}` }], birthDate: '1980-02-02' },
	});
	const { id } = (await patient.json()) as { id: string };
	const observation = await request.post(`${apiUrl}/fhir/Observation`, {
		headers: auth,
		data: {
			resourceType: 'Observation',
			status: 'final',
			code: { text: 'SpO2' },
			subject: { reference: `Patient/${id}` },
			effectiveDateTime: new Date().toISOString(),
			valueQuantity: { value: 80, unit: '%' },
		},
	});
	expect(observation.status()).toBe(201);

	await page
		.getByRole('navigation', { name: 'Main' })
		.getByRole('link', { name: /Alerts/ })
		.click();
	const mutation = page.waitForRequest(
		(candidate) =>
			candidate.url().endsWith('/graphql') &&
			(candidate.postData() ?? '').includes('persistedQuery') &&
			(candidate.postDataJSON() as { variables?: { id?: string } }).variables?.id !== undefined &&
			candidate.headers()['traceparent'] !== undefined,
	);
	await page
		.getByRole('button', { name: /Acknowledge/ })
		.first()
		.click();
	const traceparent = (await mutation).headers()['traceparent']!;
	expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
	const traceId = traceparent.split('-')[1]!;

	// The spans of the click leave through the api, in the same trace.
	const spansRequest = page.waitForRequest(
		(candidate) => candidate.url().endsWith('/rum/v1/traces') && candidate.postData()?.includes(traceId) === true,
	);
	await hidePage(page);
	const spans = await spansRequest;
	expect(JSON.stringify(bodyOf(spans))).toContain('click acknowledge-alert');
	expect((await spans.response())?.status()).toBe(204);

	// Same-origin requests only: the hosted login and token endpoint (another origin) never get the header.
	const origin = new URL(page.url()).origin;
	const foreign = outgoing.filter((entry) => !entry.url.startsWith(origin));
	expect(foreign.some((entry) => entry.url.endsWith('/oauth2/token'))).toBe(true);
	expect(foreign.filter((entry) => entry.traceparent !== undefined)).toEqual([]);
	// The exports themselves carry none either: they are not traced.
	expect(outgoing.filter((entry) => entry.url.includes('/rum/v1/') && entry.traceparent !== undefined)).toEqual([]);
});
