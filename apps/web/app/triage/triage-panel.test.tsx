import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { LocaleProvider, messages, type Locale } from '~/i18n';
import { TriagePanel } from './triage-panel';
import { TriageActions, TriageNotice, TriageProposal } from './triage-parts';

afterEach(cleanup);

/** A proposal beside the button that asked for it; its answer returns focus to that button, as the panel does. */
function Holder({ onAnswer, urgency }: { onAnswer: (label: string) => void; urgency: number }) {
	const asker = useRef<HTMLButtonElement>(null);
	return (
		<>
			<button type="button" ref={asker}>
				Ask
			</button>
			<TriageProposal
				id="a"
				urgency={urgency}
				current={3}
				signed
				rationale="R"
				returnFocusTo={asker}
				onApply={() => onAnswer('apply')}
				onDismiss={() => onAnswer('dismiss')}
			/>
		</>
	);
}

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
				currentUrgency={3}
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

	it('shows a stream that ends in the stall error of the server as the critical shape and its words, in Czech too', async () => {
		for (const locale of ['en', 'cs'] as const) {
			cleanup();
			renderPanel(
				stream([
					{ type: 'RUN_STARTED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 1 },
					{ type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant', timestamp: 2 },
					{ type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'Half an answ', timestamp: 3 },
					{ type: 'RUN_ERROR', message: 'The assistant stopped.', code: 'triage-run-failed', timestamp: 4 },
				]),
				locale,
			);
			fireEvent.click(screen.getByRole('button', { name: messages[locale].triageSend }));
			const notice = await screen.findByRole('alert');
			expect(notice.getAttribute('data-problem')).toBe('failed');
			expect(within(notice).getByText(messages[locale].triageFailedTitle).className).toContain('mark-critical');
		}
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
					currentUrgency={3}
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

describe('the signature of a proposal by the server', () => {
	it('keeps the token of a proposal event and sends it back in a header with the next request', async () => {
		const seen: (string | null)[] = [];
		const replies = [
			stream([
				{ type: 'RUN_STARTED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 1 },
				{
					type: 'CUSTOM',
					name: 'triage-proposal',
					value: { toolCallId: 'call-1', token: 'signed.by.server' },
					timestamp: 2,
				},
				{ type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant', timestamp: 3 },
				{ type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'Proposed.', timestamp: 4 },
				{ type: 'TEXT_MESSAGE_END', messageId: 'a1', timestamp: 5 },
				{ type: 'RUN_FINISHED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 6 },
			]),
			stream(answer('Next answer.')),
		];
		let calls = 0;
		const fetchClient: typeof fetch = async (_input, init) => {
			seen.push(new Headers(init?.headers).get('x-triage-proposal'));
			return replies[calls++]!;
		};
		render(
			<LocaleProvider initialLocale="en">
				<TriagePanel
					appointmentId={ID}
					patientName="Eva Novak"
					currentUrgency={3}
					onClose={() => undefined}
					deps={{ fetchClient, accessToken: () => 't' }}
				/>
			</LocaleProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		await screen.findByText('Proposed.');
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		await screen.findByText('Next answer.');
		expect(seen).toEqual([null, 'signed.by.server']);
	});

	it('ignores a proposal event with a malformed value', async () => {
		const seen: (string | null)[] = [];
		const replies = [
			stream([
				{ type: 'RUN_STARTED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 1 },
				{ type: 'CUSTOM', name: 'triage-proposal', value: { toolCallId: 7, token: { x: 1 } }, timestamp: 2 },
				{ type: 'RUN_FINISHED', threadId: `triage-${ID}`, runId: 'run-1', timestamp: 3 },
			]),
			stream(answer('Fine.')),
		];
		let calls = 0;
		const fetchClient: typeof fetch = async (_input, init) => {
			seen.push(new Headers(init?.headers).get('x-triage-proposal'));
			return replies[calls++]!;
		};
		render(
			<LocaleProvider initialLocale="en">
				<TriagePanel
					appointmentId={ID}
					patientName="Eva Novak"
					currentUrgency={3}
					onClose={() => undefined}
					deps={{ fetchClient, accessToken: () => 't' }}
				/>
			</LocaleProvider>,
		);
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		await waitFor(() => expect(calls).toBe(1));
		fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
		await screen.findByText('Fine.');
		expect(seen).toEqual([null, null]);
	});
});

describe('what assistive technology is told', () => {
	it('has a polite status region from the first render, empty until something happens', () => {
		renderPanel(stream(answer('Hello.')));
		const status = screen.getByTestId('triage-status');
		expect(status.getAttribute('role')).toBe('status');
		expect(status.getAttribute('aria-live')).toBe('polite');
		expect(status.textContent).toBe('');
	});

	it('announces that the assistant is working, in English and in Czech, and hides the visual twin from the reader', async () => {
		for (const locale of ['en', 'cs'] as const) {
			cleanup();
			const gate = Promise.withResolvers<Response>();
			render(
				<LocaleProvider initialLocale={locale}>
					<TriagePanel
						appointmentId={ID}
						patientName="Eva Novak"
						currentUrgency={3}
						onClose={() => undefined}
						deps={{ fetchClient: () => gate.promise, accessToken: () => 't' }}
					/>
				</LocaleProvider>,
			);
			fireEvent.click(screen.getByRole('button', { name: messages[locale].triageSend }));
			await waitFor(() => expect(screen.getByTestId('triage-status').textContent).toBe(messages[locale].triageWorking));
			const visual = screen
				.getAllByText(messages[locale].triageWorking)
				.find((node) => node.className.includes('mark'));
			expect(visual?.getAttribute('aria-hidden')).toBe('true');
			gate.resolve(stream(answer('Done.')));
			await screen.findByText('Done.');
			await waitFor(() => expect(screen.getByTestId('triage-status').textContent).toBe(''));
		}
	});

	it('tells the clinician in an alert, not a polite message, when an Apply came too late', async () => {
		for (const locale of ['en', 'cs'] as const) {
			cleanup();
			renderPanel(
				new Response(
					JSON.stringify({
						type: 'about:blank',
						title: 'Conflict',
						status: 409,
						errors: [{ field: 'proposal', code: 'stale' }],
					}),
					{ status: 409, headers: { 'content-type': 'application/problem+json' } },
				),
				locale,
			);
			fireEvent.click(screen.getByRole('button', { name: messages[locale].triageSend }));
			const notice = await screen.findByRole('alert');
			expect(notice.getAttribute('data-problem')).toBe('stale');
			expect(within(notice).getByText(messages[locale].triageStaleTitle).className).toContain('mark-warning');
			expect(within(notice).getByText(messages[locale].triageStaleBody)).toBeTruthy();
		}
	});

	it('announces a proposal with both urgencies and which way it moves, in both languages', () => {
		for (const locale of ['en', 'cs'] as const) {
			const text = messages[locale].triageAnnounceProposal(5, 3, messages[locale].triageProposalLower);
			expect(text).toContain('5');
			expect(text).toContain('3');
			expect(text).toContain(messages[locale].triageProposalLower);
		}
	});

	it('puts a downgrade in an assertive alert and leaves the other directions to the polite region', () => {
		for (const [urgency, alert] of [
			[5, true],
			[1, false],
			[3, false],
		] as const) {
			cleanup();
			render(
				<LocaleProvider initialLocale="en">
					<TriageProposal
						id="a"
						urgency={urgency}
						current={3}
						signed
						rationale="R"
						onApply={() => undefined}
						onDismiss={() => undefined}
					/>
				</LocaleProvider>,
			);
			const direction = screen.getByTestId('triage-proposal-direction');
			expect(direction.getAttribute('role')).toBe(alert ? 'alert' : null);
		}
	});

	it('moves focus to the heading of the proposal when it appears', () => {
		render(
			<LocaleProvider initialLocale="en">
				<TriageProposal
					id="a"
					urgency={2}
					current={3}
					signed
					rationale="R"
					onApply={() => undefined}
					onDismiss={() => undefined}
				/>
			</LocaleProvider>,
		);
		expect(document.activeElement).toBe(screen.getByRole('heading', { level: 4, name: 'Proposed urgency' }));
	});

	it.each([
		['Apply urgency', 2],
		['Dismiss', 2],
	] as const)('returns focus to the control that asked after %s', (name, urgency) => {
		const answers: string[] = [];
		render(
			<LocaleProvider initialLocale="en">
				<Holder onAnswer={(label) => answers.push(label)} urgency={urgency} />
			</LocaleProvider>,
		);
		expect(document.activeElement?.tagName).toBe('H4');
		fireEvent.click(screen.getByRole('button', { name }));
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask' }));
		expect(answers).toHaveLength(1);
	});
});

describe('a downgrade needs a second confirmation', () => {
	it.each([
		['en', 'Apply urgency', 'I confirm lowering the priority from 3 to 5 of 5.'],
		['cs', 'Použít naléhavost', 'Potvrzuji snížení priority z 3 na 5 z 5.'],
	] as const)('keeps Apply disabled until the box is ticked (%s)', (locale, apply, label) => {
		const calls: string[] = [];
		render(
			<LocaleProvider initialLocale={locale}>
				<TriageProposal
					id="a"
					urgency={5}
					current={3}
					signed
					rationale="R"
					onApply={() => calls.push('apply')}
					onDismiss={() => undefined}
				/>
			</LocaleProvider>,
		);
		const button = screen.getByRole('button', { name: apply }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		fireEvent.click(button);
		expect(calls).toEqual([]);
		fireEvent.click(screen.getByRole('checkbox', { name: label }));
		expect(button.disabled).toBe(false);
		fireEvent.click(button);
		expect(calls).toEqual(['apply']);
	});

	it('asks for nothing more when the urgency does not drop', () => {
		render(
			<LocaleProvider initialLocale="en">
				<TriageProposal
					id="a"
					urgency={1}
					current={3}
					signed
					rationale="R"
					onApply={() => undefined}
					onDismiss={() => undefined}
				/>
			</LocaleProvider>,
		);
		expect(screen.queryByRole('checkbox')).toBeNull();
		expect((screen.getByRole('button', { name: 'Apply urgency' }) as HTMLButtonElement).disabled).toBe(false);
	});
});

describe('the proposal and the record of what the assistant did', () => {
	it('applies only on the clinician’s press and can be dismissed', () => {
		const calls: string[] = [];
		render(
			<LocaleProvider initialLocale="en">
				<TriageProposal
					id="a"
					urgency={2}
					current={3}
					signed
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

	it.each([
		['a downgrade', 5, 'en', 'Less urgent than now: this patient would wait longer.', true],
		['an upgrade', 1, 'en', 'More urgent than now: this patient would move up the queue.', false],
		['no change', 3, 'en', 'The same as now.', false],
		['a downgrade, in Czech', 4, 'cs', 'Méně naléhavé než nyní: pacient by čekal déle.', true],
	] as const)(
		'puts the current urgency beside the proposed one and marks %s with words (and a shape for a downgrade)',
		(_name, urgency, locale, sentence, shape) => {
			render(
				<LocaleProvider initialLocale={locale}>
					<TriageProposal
						id="a"
						urgency={urgency}
						current={3}
						signed
						rationale="Reason"
						onApply={() => undefined}
						onDismiss={() => undefined}
					/>
				</LocaleProvider>,
			);
			expect(screen.getByTestId('triage-proposal-current').textContent).toBe(messages[locale].triageProposalCurrent(3));
			const direction = screen.getByTestId('triage-proposal-direction');
			expect(direction.textContent).toBe(sentence);
			expect(direction.className.includes('mark-warning')).toBe(shape);
		},
	);

	it('offers no Apply for a proposal the server did not sign, and keeps Dismiss', () => {
		render(
			<LocaleProvider initialLocale="en">
				<TriageProposal
					id="a"
					urgency={1}
					current={3}
					signed={false}
					rationale="Reason"
					onApply={() => undefined}
					onDismiss={() => undefined}
				/>
			</LocaleProvider>,
		);
		expect(screen.queryByRole('button', { name: 'Apply urgency' })).toBeNull();
		expect(screen.getByRole('alert').textContent).toContain('cannot be applied');
		expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
	});

	it('gives each open proposal a heading id of its own', () => {
		render(
			<LocaleProvider initialLocale="en">
				<TriageProposal
					id="a"
					urgency={1}
					current={3}
					signed
					rationale="One"
					onApply={() => undefined}
					onDismiss={() => undefined}
				/>
				<TriageProposal
					id="b"
					urgency={2}
					current={3}
					signed
					rationale="Two"
					onApply={() => undefined}
					onDismiss={() => undefined}
				/>
			</LocaleProvider>,
		);
		const ids = screen.getAllByRole('heading', { level: 4 }).map((heading) => heading.id);
		expect(new Set(ids).size).toBe(2);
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
