import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import { completeSignInWith, resetSession } from '~/test-support/sign-in';
import { PatientsPage } from './patients-page';

beforeEach(async () => {
	await completeSignInWith({ 'cognito:groups': ['doctor'] });
});

afterEach(() => {
	cleanup();
	resetSession();
	vi.unstubAllGlobals();
});

const connection = (names: string[], next: string | null, total = names.length) => ({
	data: {
		patients: {
			totalCount: total,
			edges: names.map((name, index) => ({
				cursor: `c${index}`,
				node: { id: `id-${name}`, name, birthDate: '1992-05-14' },
			})),
			pageInfo: { hasNextPage: next !== null, endCursor: next },
		},
	},
});

/** Stubs the api: each call answers the next entry (a body, or an Error for a network failure). */
function stubApi(...answers: Array<unknown>) {
	const calls: Array<{ headers: Headers; body: any }> = [];
	const stub = vi.fn<typeof fetch>(async (_url, init) => {
		calls.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
		const answer = answers.shift();
		if (answer instanceof Error) throw answer;
		if (typeof answer === 'number') return new Response('{}', { status: answer });
		return Response.json(answer);
	});
	vi.stubGlobal('fetch', stub);
	return calls;
}

const renderPage = () =>
	render(
		<LocaleProvider>
			<PatientsPage />
		</LocaleProvider>,
	);

describe('the Patients page', () => {
	it('shows a loading label, then the list, reading the connection with the access token and a persisted hash', async () => {
		const calls = stubApi(connection(['Alice Springs', 'Bob Brno'], null));
		renderPage();
		expect(screen.getByText('Loading Patients')).toBeTruthy();
		expect(await screen.findByText('Alice Springs')).toBeTruthy();
		expect(screen.getByText('Bob Brno')).toBeTruthy();
		expect(screen.getByText('Showing 2 of 2')).toBeTruthy();
		expect(calls[0]!.headers.get('authorization')).toBe('Bearer access-token');
		expect(calls[0]!.body.query).toBeUndefined();
		expect(calls[0]!.body.extensions.persistedQuery.sha256Hash).toMatch(/^[0-9a-f]{64}$/);
		expect(screen.queryByText('Load more')).toBeNull();
	});

	it('says so when there are no Patients', async () => {
		stubApi(connection([], null));
		renderPage();
		expect(await screen.findByText('No Patients are recorded yet.')).toBeTruthy();
	});

	it('shows an error label and recovers on retry', async () => {
		stubApi(500, connection(['Alice Springs'], null));
		renderPage();
		expect(await screen.findByText('Patients could not be loaded')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('Alice Springs')).toBeTruthy();
		expect(screen.queryByText('Patients could not be loaded')).toBeNull();
	});

	it('treats a GraphQL error body like a failure', async () => {
		stubApi({ errors: [{ message: 'PersistedQueryOnly' }] });
		renderPage();
		expect(await screen.findByText('Patients could not be loaded')).toBeTruthy();
	});

	it('pages with the cursor and appends the next page', async () => {
		const calls = stubApi(connection(['Alice'], 'cursor-1', 2), connection(['Bob'], null, 2));
		renderPage();
		await screen.findByText('Alice');
		fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
		expect(await screen.findByText('Bob')).toBeTruthy();
		expect(screen.getByText('Alice')).toBeTruthy();
		expect(calls[1]!.body.variables).toEqual({ first: 20, after: 'cursor-1' });
		expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
	});

	it('keeps the rows and labels them stale when a refresh fails', async () => {
		stubApi(connection(['Alice'], null), new Error('offline'));
		renderPage();
		await screen.findByText('Alice');
		fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
		expect(await screen.findByText('Showing earlier data')).toBeTruthy();
		expect(screen.getByText('Alice')).toBeTruthy();
	});
});
