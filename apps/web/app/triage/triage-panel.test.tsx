import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LocaleProvider, messages, type Locale } from '~/i18n';
import { TriagePanel } from './triage-panel';
import { TriageActions, TriageNotice, TriageProposal } from './triage-parts';

afterEach(cleanup);

const ID = '01a22b73-dd82-7b25-b92e-b9854e13d7be';

const problem = (status: number, code: string) =>
	new Response(JSON.stringify({ type: 'about:blank', title: 'x', status, errors: [{ field: 'quota', code }] }), {
		status,
		headers: { 'content-type': 'application/problem+json' },
	});

function stream(events: readonly Record<string, unknown>[]): Response {
	const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
	return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const answer = (text: string) => [
	{ type: 'RUN_STARTED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 1 },
	{ type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant', timestamp: 2 },
	{ type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: text, timestamp: 3 },
	{ type: 'TEXT_MESSAGE_END', messageId: 'a1', timestamp: 4 },
	{ type: 'RUN_FINISHED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 5 },
];

function renderPanel(reply: Response, locale: Locale = 'en') {
	const seen: { url: string; authorization: string | null; body: string }[] = [];
	const fetchClient: typeof fetch = async (input, init) => {
		seen.push({
			url: String(input),
			authorization: new Headers(init?.headers).get('authorization'),
			body: String(init?.body ?? ''),
		});
		return reply;
	};
	render(
		<LocaleProvider initialLocale={locale}>
			<TriagePanel
				appointmentId={ID}
				patientName="Eva Novak"
				onClose={() => undefined}
				deps={{ fetchClient, accessToken: () => 'test-access-token' }}
			/>
		</LocaleProvider>,
	);
	return seen;
}

describe('the quota states', () => {
	it.each([
		['minute', 429, 'triageQuotaMinuteTitle', 'triageQuotaMinuteBody'],
		['daily', 429, 'triageQuotaDailyTitle', 'triageQuotaDailyBody'],
		['provider', 429, 'triageQuotaProviderTitle', 'triageQuotaProviderBody'],
		['unavailable', 503, 'triageUnavailableTitle', 'triageUnavailableBody'],
		['off', 503, 'triageOffTitle', 'triageOffBody'],
	] as const)(
		'shows %s as a shape, a title and a sentence, in English and in Czech',
		async (code, status, title, body) => {
			for (const locale of ['en', 'cs'] as const) {
				cleanup();
				renderPanel(problem(status, code), locale);
				fireEvent.click(screen.getByRole('button', { name: messages[locale].triageSend }));
				const notice = await screen.findByRole('alert');
				expect(notice.getAttribute('data-problem')).toBe(code);
				expect(within(notice).getByText(messages[locale][title])).toBeTruthy();
				expect(within(notice).getByText(messages[locale][body])).toBeTruthy();
				// A shape: the title carries a `mark` class, whose ::before draws it.
				expect(within(notice).getByText(messages[locale][title]).className).toContain('mark');
			}
		},
	);

	it('shows a failure of the run as the critical shape and its words', async () => {
		renderPanel(
			stream([
				{ type: 'RUN_STARTED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 1 },
				{ type: 'RUN_ERROR', message: 'The assistant stopped.', code: 'triage-run-failed', timestamp: 2 },
			]),
		);
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		const notice = await screen.findByRole('alert');
		expect(notice.getAttribute('data-problem')).toBe('failed');
		expect(within(notice).getByText('The assistant stopped').className).toContain('mark-critical');
	});

	it('clears the notice when the next question goes through', async () => {
		let calls = 0;
		const replies = [problem(429, 'minute'), stream(answer('Second try works.'))];
		const fetchClient: typeof fetch = async () => replies[calls++]!;
		render(
			<LocaleProvider initialLocale="en">
				<TriagePanel
					appointmentId={ID}
					patientName="Eva Novak"
					onClose={() => undefined}
					deps={{ fetchClient, accessToken: () => 't' }}
				/>
			</LocaleProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		await screen.findByRole('alert');
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		await screen.findByText('Second try works.');
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
	});
});

describe('the answer', () => {
	it('streams into a polite live region, sends the token in a header and the question in the body, and shows the model text as plain text', async () => {
		const seen = renderPanel(stream(answer('<img src=x onerror=alert(1)> Consider **urgency 2**.')));
		fireEvent.change(screen.getByRole('textbox', { name: 'Question for the assistant' }), {
			target: { value: 'Is the SpO2 trend worrying?' },
		});
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		const region = screen.getByTestId('triage-answer');
		expect(region.getAttribute('aria-live')).toBe('polite');
		await within(region).findByText('<img src=x onerror=alert(1)> Consider **urgency 2**.');
		expect(region.querySelector('img')).toBeNull();
		expect(within(region).getByText('Is the SpO2 trend worrying?')).toBeTruthy();
		expect(seen).toHaveLength(1);
		expect(seen[0]!.url).toBe(`/appointments/${ID}/triage`);
		expect(seen[0]!.authorization).toBe('Bearer test-access-token');
		expect(seen[0]!.url).not.toContain('test-access-token');
		expect(seen[0]!.body).toContain('Is the SpO2 trend worrying?');
	});
});

describe('the proposal and the record of what the assistant did', () => {
	it('applies only on the clinician’s press and can be dismissed', () => {
		const calls: string[] = [];
		render(
			<LocaleProvider initialLocale="en">
				<TriageProposal
					urgency={2}
					rationale="Short of breath"
					onApply={() => calls.push('apply')}
					onDismiss={() => calls.push('dismiss')}
				/>
			</LocaleProvider>,
		);
		expect(screen.getByTestId('triage-proposal-value').textContent).toBe('2 of 5');
		expect(calls).toEqual([]);
		fireEvent.click(screen.getByRole('button', { name: 'Apply urgency' }));
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
		expect(calls).toEqual(['apply', 'dismiss']);
	});

	it('lists each tool call in words, in Czech too', () => {
		render(
			<LocaleProvider initialLocale="cs">
				<TriageNotice problem="daily" />
				<TriageActions
					actions={[
						{ id: '1', kind: 'observations' },
						{ id: '2', kind: 'assign-applied', urgency: 1 },
						{ id: '3', kind: 'assign-refused' },
					]}
				/>
			</LocaleProvider>,
		);
		expect(screen.getByText('Přečetl poslední vitální funkce.')).toBeTruthy();
		expect(screen.getByText('Naléhavost nastavena na 1 z 5.')).toBeTruthy();
		expect(screen.getByText('Naléhavost se nezměnila: požadavek byl odmítnut.')).toBeTruthy();
	});
});
