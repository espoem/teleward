import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type ClinicalStack, CLINICIAN, PATIENT, startClinicalStack, WRITE_ONLY } from './support/clinical-stack.js';

const document = readFileSync(new URL('../../web/app/graphql/patients-page.graphql', import.meta.url), 'utf8');
const hash = createHash('sha256').update(document).digest('hex');
const persisted = { persistedQuery: { version: 1, sha256Hash: hash } };

let production: ClinicalStack;
let development: ClinicalStack;
let doctor: string;
let devDoctor: string;

beforeAll(async () => {
	[production, development] = await Promise.all([startClinicalStack(), startClinicalStack({ development: true })]);
	doctor = await production.token(CLINICIAN);
	devDoctor = await development.token(CLINICIAN);
}, 120_000);

afterAll(async () => {
	await Promise.all([production?.stop(), development?.stop()]);
});

async function graphql(
	stack: ClinicalStack,
	token: string | undefined,
	body: { query?: string; variables?: object; extensions?: object },
) {
	const response = await fetch(`${stack.base}/graphql`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify(body),
	});
	const text = await response.text();
	return { status: response.status, headers: response.headers, body: JSON.parse(text) as any };
}

const persistedPage = (stack: ClinicalStack, token: string | undefined, variables: object) =>
	graphql(stack, token, { extensions: persisted, variables });

async function seedPatients(stack: ClinicalStack, count: number, tag: string): Promise<string[]> {
	const token = await stack.token(CLINICIAN);
	const ids: string[] = [];
	for (let index = 0; index < count; index++) {
		const response = await fetch(`${stack.base}/fhir/Patient`, {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/fhir+json' },
			body: JSON.stringify({ resourceType: 'Patient', name: [{ text: `${tag} ${index}` }], birthDate: '1992-05-14' }),
		});
		ids.push(((await response.json()) as { id: string }).id);
	}
	return ids;
}

describe('access (F1)', () => {
	it('answers 401 problem+json without a token and exposes no patient', async () => {
		const response = await persistedPage(production, undefined, { first: 5 });
		expect(response.status).toBe(401);
		expect(response.headers.get('content-type')).toContain('application/problem+json');
		expect(JSON.stringify(response.body)).not.toContain('edges');
	});

	it('answers 401 for a bad token, 403 for a token with no clinical scope, and an error for a write-only token', async () => {
		expect((await persistedPage(production, 'not-a-jwt', { first: 5 })).status).toBe(401);
		expect((await persistedPage(production, await production.token('openid launch'), { first: 5 })).status).toBe(403);
		// The gate lets user/*.write through so the acknowledge mutation is reachable; a read still fails closed.
		const writeOnly = await persistedPage(production, await production.token(WRITE_ONLY), { first: 5 });
		expect(writeOnly.status).toBe(200);
		expect(writeOnly.body.errors[0].extensions.code).toBe('FORBIDDEN');
		expect(writeOnly.body.data).toBeFalsy();
	});

	it('gives a patient token only its own Patient and a patient token with no link an error', async () => {
		const [mine, other] = await seedPatients(production, 2, 'Scoped');
		const own = await persistedPage(production, await production.patientToken(PATIENT, mine!), { first: 50 });
		expect(own.body.data.patients.edges.map((edge: { node: { id: string } }) => edge.node.id)).toEqual([mine]);
		expect(own.body.data.patients.totalCount).toBe(1);
		expect(JSON.stringify(own.body)).not.toContain(other);
		const unlinked = await persistedPage(production, await production.token(PATIENT), { first: 50 });
		expect(unlinked.body.errors[0].extensions.code).toBe('FORBIDDEN');
	});
});

describe('persisted operations, introspection and limits (F11)', () => {
	it('runs a persisted operation by hash', async () => {
		await seedPatients(production, 1, 'Persisted');
		const response = await persistedPage(production, doctor, { first: 1 });
		expect(response.status).toBe(200);
		expect(response.body.data.patients.edges).toHaveLength(1);
	});

	it('refuses an arbitrary operation in production, whatever it asks for', async () => {
		for (const query of [
			'{ patients(first: 1) { totalCount } }',
			'{ __schema { types { name } } }',
			'{ __typename }',
		]) {
			const response = await graphql(production, doctor, { query });
			expect([query, response.body.errors?.[0]?.message]).toEqual([query, 'PersistedQueryOnly']);
			expect(response.body.data).toBeUndefined();
		}
	});

	it('refuses an unknown hash', async () => {
		const response = await graphql(production, doctor, {
			extensions: { persistedQuery: { version: 1, sha256Hash: 'f'.repeat(64) } },
		});
		expect(response.body.errors[0].message).toBe('PersistedQueryNotFound');
	});

	it('keeps introspection for development', async () => {
		const introspection = '{ __schema { types { name } } }';
		expect(
			(await graphql(development, devDoctor, { query: introspection })).body.data['__schema'].types.length,
		).toBeGreaterThan(0);
	});

	it('does not serve GraphiQL or a landing page in production', async () => {
		const response = await fetch(`${production.base}/graphql`, {
			headers: { accept: 'text/html', authorization: `Bearer ${doctor}` },
		});
		expect(await response.text()).not.toMatch(/graphiql/i);
	});

	it('rejects an operation that is too deep or selects too many fields (development accepts arbitrary ones)', async () => {
		const deep = '{ patients { edges { node { id } } pageInfo { hasNextPage } } encounters { edges { node { id } } } }';
		expect((await graphql(development, devDoctor, { query: deep })).body.errors).toBeUndefined();
		const aliases = Array.from(
			{ length: 30 },
			(_value, index) => `a${index}: patients(first: 1) { totalCount edges { cursor } }`,
		).join(' ');
		const wide = await graphql(development, devDoctor, { query: `{ ${aliases} }` });
		expect(wide.body.errors[0].message).toContain('more than 60 fields');
		// An inline fragment adds no depth: the same fields through `... on Query` stay within the limits.
		const fragment = await graphql(development, devDoctor, {
			query: '{ patients { edges { node { id } } } ... on Query { encounters { edges { node { id } } } } }',
		});
		expect(fragment.body.errors).toBeUndefined();
		// Seven levels of introspection fields are deeper than the limit of six.
		const deepIntrospection = await graphql(development, devDoctor, {
			query: '{ __schema { types { fields { type { ofType { ofType { name } } } } } } }',
		});
		expect(deepIntrospection.body.errors[0].message).toContain('deeper than 6 levels');
	});
});

describe('Relay connections and keyset cursors (F7, F12)', () => {
	it('pages newest first with the endCursor, and every page is a window of the same order', async () => {
		const tag = `Relay${Date.now()}`;
		const ids = await seedPatients(production, 5, tag);
		const first = await persistedPage(production, doctor, { first: 2 });
		expect(first.body.data.patients.edges.map((edge: { node: { id: string } }) => edge.node.id)).toEqual(
			ids.toReversed().slice(0, 2),
		);
		expect(first.body.data.patients.pageInfo.hasNextPage).toBe(true);

		const seen: string[] = [];
		let after: string | null = null;
		for (let pages = 0; pages < 100; pages++) {
			const page: any = await persistedPage(production, doctor, { first: 2, after });
			seen.push(...page.body.data.patients.edges.map((edge: { node: { id: string } }) => edge.node.id));
			if (!page.body.data.patients.pageInfo.hasNextPage) break;
			after = page.body.data.patients.pageInfo.endCursor;
		}
		expect(new Set(seen).size).toBe(seen.length);
		expect(seen.slice(0, 5)).toEqual(ids.toReversed());
		expect(seen.length).toBe(first.body.data.patients.totalCount);
	});

	it('answers an invalid cursor, page size or id with a GraphQL error, never a first page', async () => {
		for (const variables of [
			{ first: 2, after: 'garbage' },
			{ first: 2, after: Buffer.from('k1:1').toString('base64url') },
			{ first: 0 },
			{ first: 101 },
			{ first: -1 },
		]) {
			const response = await persistedPage(production, doctor, variables);
			expect([JSON.stringify(variables), response.status]).toEqual([JSON.stringify(variables), 200]);
			expect([JSON.stringify(variables), response.body.errors[0].extensions.code]).toEqual([
				JSON.stringify(variables),
				'BAD_USER_INPUT',
			]);
			expect(response.body.data).toBeNull();
		}
	});

	it('answers a patientId that is not a uuid with a GraphQL error and no 500', async () => {
		const response = await graphql(development, devDoctor, { query: '{ encounters(patientId: "x") { totalCount } }' });
		expect(response.body.errors[0].extensions.code).toBe('BAD_USER_INPUT');
		const unknown = await graphql(development, devDoctor, {
			query: '{ observations(patientId: "019d0000-0000-7000-8000-00000000dead") { totalCount edges { cursor } } }',
		});
		expect(unknown.body.data.observations).toMatchObject({ totalCount: 0, edges: [] });
	});

	it('does not leak a database error', async () => {
		const response = await graphql(development, devDoctor, {
			query: '{ encounters(patientId: "00000000-0000-0000-0000-00000000000g") { totalCount } }',
		});
		expect(JSON.stringify(response.body)).not.toMatch(/postgres|syntax|invalid input/i);
	});
});
