import { createConsultationAuthorizer } from './consultation-access.js';

const encounterId = '019b0f3c-3a2b-7c4d-8e5f-0123456789ab';
const other = '019b0f3c-3a2b-7c4d-8e5f-0123456789ac';

function authorizer(respond: (url: URL, init: RequestInit) => Response | Promise<Response>) {
	const calls: { url: URL; init: RequestInit }[] = [];
	const ask = createConsultationAuthorizer({
		apiUrl: 'http://127.0.0.1:3000',
		timeoutMs: 200,
		fetch: async (input, init) => {
			const url = new URL(String(input));
			calls.push({ url, init: init ?? {} });
			return respond(url, init ?? {});
		},
	});
	return { ask, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('the api verdict on a consultation', () => {
	it('asks the api for this Encounter with the caller bearer token and no redirect', async () => {
		const { ask, calls } = authorizer(() => json({ encounterId, role: 'patient' }));
		expect(await ask('a.b.c', encounterId)).toEqual({ outcome: 'allowed', role: 'patient' });
		expect(calls[0]!.url.pathname).toBe(`/consultations/${encounterId}/media-access`);
		expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer a.b.c' });
		expect(calls[0]!.init.redirect).toBe('manual');
	});

	it.each([
		['a clinician', { encounterId, role: 'clinician' }, { outcome: 'allowed', role: 'clinician' }],
		['an answer about another Encounter', { encounterId: other, role: 'patient' }, { outcome: 'denied' }],
		['an unknown role', { encounterId, role: 'admin' }, { outcome: 'denied' }],
		['a body without a role', { encounterId }, { outcome: 'denied' }],
		['a body that is not an object', 'yes', { outcome: 'denied' }],
		['an array', [], { outcome: 'denied' }],
	])('reads 200 with %s', async (_name, body, expected) => {
		const { ask } = authorizer(() => json(body));
		expect(await ask('a.b.c', encounterId)).toEqual(expected);
	});

	it.each([
		[401, { outcome: 'unauthenticated' }],
		[403, { outcome: 'denied' }],
		[404, { outcome: 'denied' }],
		[302, { outcome: 'unavailable' }],
		[429, { outcome: 'unavailable' }],
		[500, { outcome: 'unavailable' }],
		[503, { outcome: 'unavailable' }],
		[204, { outcome: 'unavailable' }],
	])('reads status %i as %j, and only an explicit refusal is a refusal', async (status, expected) => {
		const { ask } = authorizer(() => new Response(null, { status }));
		expect(await ask('a.b.c', encounterId)).toEqual(expected);
	});

	it('never grants on a failure: a network error, a hang and an unparsable body are all unavailable', async () => {
		const down = authorizer(() => Promise.reject(new Error('ECONNREFUSED')));
		expect(await down.ask('a.b.c', encounterId)).toEqual({ outcome: 'unavailable' });
		const hang = createConsultationAuthorizer({
			apiUrl: 'http://127.0.0.1:3000',
			timeoutMs: 100,
			fetch: (_input, init) =>
				new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
		});
		expect(await hang('a.b.c', encounterId)).toEqual({ outcome: 'unavailable' });
		const garbage = authorizer(() => new Response('<html>', { status: 200 }));
		expect(await garbage.ask('a.b.c', encounterId)).toEqual({ outcome: 'unavailable' });
	});
});
