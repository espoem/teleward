import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import { acknowledgeSucceeded, alertsLoaded, connectionChanged, eventReceived } from '~/monitoring/monitoring-slice';
import { createAppStore } from '~/store';
import { AlertsPage } from './alerts-page';
import { VitalsPanel } from './vitals-panel';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const IDS = ['01a22b73-0000-7b25-b92e-b9854e13d7be', '01a22b73-1111-7b25-b92e-b9854e13d7be'];
const OBS = '01a22b73-dd7c-796d-b644-ef3f8547f037';
const AT = '2026-11-30T08:00:00.000Z';

const row = (id: string, severity: 'warning' | 'critical', acknowledgedBy: string | null = null) => ({
	id,
	stationId: 'icu-1',
	observationId: OBS,
	severity,
	code: 'Heart rate',
	value: severity === 'critical' ? '150' : '120',
	unit: '/min',
	acknowledgedBy,
	acknowledgedAt: acknowledgedBy ? AT : null,
	createdAt: AT,
});

const raisedEvent = (alertId: string, seq: number, value = '150') =>
	eventReceived({
		type: 'alert.raised',
		seq,
		data: {
			alertId,
			stationId: 'icu-1',
			observationId: OBS,
			severity: 'critical',
			code: 'Heart rate',
			value,
			unit: '/min',
			createdAt: AT,
		},
	});

function setup(language: string) {
	vi.spyOn(navigator, 'languages', 'get').mockReturnValue([language]);
	// A request that never answers keeps an acknowledgement pending; no watch is started, so no stream opens.
	vi.stubGlobal('fetch', () => new Promise(() => undefined));
	const app = createAppStore(undefined, {
		apiBase: () => '',
		accessToken: () => 'header.payload.signature',
		backoff: { initialDelay: 10, maxDelay: 20 },
	});
	const dispatched = vi.spyOn(app.store, 'dispatch');
	render(
		<Provider store={app.store}>
			<LocaleProvider>
				<AlertsPage />
			</LocaleProvider>
		</Provider>,
	);
	return { app, dispatched };
}

describe('the Alerts page', () => {
	it('says there are no Alerts', () => {
		setup('en-US');
		expect(screen.getByText('No Alerts are active.')).toBeTruthy();
	});

	it.each([
		['en-US', 'Critical', 'Warning', 'Acknowledge: Heart rate 150 /min'],
		['cs-CZ', 'Kritické', 'Varování', 'Potvrdit: Heart rate 150 /min'],
	])('shows every severity as a shape, a colour and a word in %s', (language, critical, warning, label) => {
		const { app } = setup(language);
		act(() => {
			app.store.dispatch(alertsLoaded([row(IDS[0]!, 'warning'), row(IDS[1]!, 'critical')]));
		});
		const items = screen.getAllByRole('listitem');
		// Newest first: the higher uuidv7 comes first.
		expect(within(items[0]!).getByText(critical).className).toContain('mark-critical');
		expect(within(items[1]!).getByText(warning).className).toContain('mark-warning');
		expect(screen.getByRole('button', { name: label })).toBeTruthy();
	});

	it('acknowledges with a real, focusable button and announces the result in the status region', async () => {
		const { app, dispatched } = setup('en-US');
		act(() => {
			app.store.dispatch(alertsLoaded([row(IDS[1]!, 'critical')]));
		});
		const button = screen.getByRole('button', { name: 'Acknowledge: Heart rate 150 /min' });
		expect(button.tagName).toBe('BUTTON');
		expect(button.getAttribute('type')).toBe('button');
		expect(button.tabIndex).toBe(0);
		button.focus();
		expect(document.activeElement).toBe(button);

		fireEvent.click(button);
		expect(dispatched).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'monitoring/acknowledgeRequested', payload: { id: IDS[1] } }),
		);
		// Pending: still focusable (not `disabled`), and a second press sends nothing.
		const busy = screen.getByRole('button', { name: 'Acknowledge: Heart rate 150 /min' });
		expect(busy.textContent).toBe('Acknowledging');
		expect(busy.getAttribute('aria-disabled')).toBe('true');
		expect((busy as HTMLButtonElement).disabled).toBe(false);
		const calls = dispatched.mock.calls.length;
		fireEvent.click(busy);
		expect(dispatched.mock.calls.length).toBe(calls);

		act(() => {
			app.store.dispatch(acknowledgeSucceeded({ id: IDS[1]!, acknowledgedBy: 'user-1', acknowledgedAt: AT }));
		});
		expect(screen.queryByRole('button', { name: /Acknowledge/ })).toBeNull();
		const state = screen.getByText('Acknowledged by user-1');
		// Focus moved to the status line, so a keyboard user is not dropped onto the page.
		expect(document.activeElement).toBe(state);
		await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Alert acknowledged.'));
	});

	it('announces a new Alert once, in the language of the page', async () => {
		const { app } = setup('cs-CZ');
		act(() => {
			app.store.dispatch(
				eventReceived({
					type: 'alert.raised',
					seq: 1,
					data: {
						alertId: IDS[1]!,
						stationId: 'icu-1',
						observationId: OBS,
						severity: 'critical',
						code: 'Heart rate',
						value: '150',
						unit: '/min',
						createdAt: AT,
					},
				}),
			);
		});
		await waitFor(() =>
			expect(screen.getByRole('status').textContent).toBe('Nové upozornění (kritické): Heart rate 150 /min.'),
		);
	});

	// F6: a live region is announced when its text changes, so the node must outlive every announcement.
	it('keeps one live region mounted and clears it before repeating the same words', () => {
		vi.useFakeTimers();
		try {
			const { app } = setup('en-US');
			const region = screen.getByRole('status');
			expect(screen.getAllByRole('status')).toHaveLength(1);
			const words = 'New critical Alert: Heart rate 150 /min.';
			act(() => app.store.dispatch(raisedEvent(IDS[0]!, 1)));
			act(() => void vi.advanceTimersByTime(100));
			expect(region.textContent).toBe(words);
			// A second Alert that reads exactly alike waits its turn, then is cleared and spoken again, same node.
			act(() => app.store.dispatch(raisedEvent(IDS[1]!, 2)));
			act(() => void vi.advanceTimersByTime(500));
			expect(region.textContent).toBe('');
			act(() => void vi.advanceTimersByTime(100));
			expect(region.textContent).toBe(words);
			expect(screen.getByRole('status')).toBe(region);
			expect(screen.getAllByRole('status')).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	// Round 2, item 2: two Alerts in one tick must both be spoken, in order, one after the other.
	it('speaks two Alerts dispatched in one act(), in order, each in its own turn', () => {
		vi.useFakeTimers();
		try {
			const { app } = setup('en-US');
			const region = screen.getByRole('status');
			act(() => {
				app.store.dispatch(raisedEvent(IDS[0]!, 1, '151'));
				app.store.dispatch(raisedEvent(IDS[1]!, 2, '172'));
			});
			const heard: string[] = [];
			for (let elapsed = 0; elapsed < 1500; elapsed += 50) {
				act(() => void vi.advanceTimersByTime(50));
				const text = region.textContent;
				if (text && text !== heard.at(-1)) heard.push(text);
			}
			expect(heard).toEqual(['New critical Alert: Heart rate 151 /min.', 'New critical Alert: Heart rate 172 /min.']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not call the first connection a buffering video', () => {
		const { app } = setup('en-US');
		expect(screen.queryByText('Buffering')).toBeNull();
		expect(screen.getByText('Connecting').className).toContain('mark-reconnecting');
		act(() => {
			app.store.dispatch(connectionChanged('live'));
		});
		expect(screen.queryByText('Connecting')).toBeNull();
	});

	it.each([
		['connecting', 'Connecting to the live feed.'],
		['live', 'New Alerts appear here at once.'],
		['reconnecting', 'The live feed was lost. Reconnecting; missed Alerts are replayed.'],
		['offline', 'The live feed is off. Sign in again to resume it.'],
	] as const)('tells the state of the live feed in words when it is %s', (connection, note) => {
		const { app } = setup('en-US');
		act(() => {
			app.store.dispatch(connectionChanged(connection));
		});
		expect(screen.getByText(note)).toBeTruthy();
	});

	it('shows the acknowledger of an Alert that is already acknowledged and offers no button', () => {
		const { app } = setup('en-US');
		act(() => {
			app.store.dispatch(alertsLoaded([row(IDS[0]!, 'warning', 'user-7')]));
		});
		expect(screen.getByText('Acknowledged by user-7')).toBeTruthy();
		expect(screen.queryByRole('button')).toBeNull();
	});
});

describe('the vitals panel', () => {
	it('shows each vital with its value and how far it is from normal, and says when there is no reading', () => {
		vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
		const app = createAppStore();
		render(
			<Provider store={app.store}>
				<LocaleProvider>
					<VitalsPanel />
				</LocaleProvider>
			</Provider>,
		);
		expect(screen.getAllByText('No readings yet.')).toHaveLength(5);
		const reading = (code: string, value: string, severity?: 'normal' | 'warning' | 'critical') =>
			act(() => {
				app.store.dispatch(
					eventReceived({
						type: 'observation',
						seq: 1,
						data: {
							stationId: 'icu-1',
							observationId: OBS,
							patientId: OBS,
							code,
							value,
							unit: null,
							effectiveAt: AT,
							...(severity ? { severity } : {}),
						},
					}),
				);
			});
		reading('Heart rate', '150', 'critical');
		reading('SpO2', '97', 'normal');
		reading('Respiratory rate', '9', 'warning');
		reading('Body temperature', '36.6');
		const rows = screen.getAllByRole('listitem');
		expect(within(rows[0]!).getByText('Critical').className).toContain('mark-critical');
		expect(within(rows[1]!).getByText('Normal').className).toContain('mark-normal');
		expect(within(rows[3]!).getByText('Warning').className).toContain('mark-warning');
		expect(within(rows[4]!).getByText('No Threshold')).toBeTruthy();
		expect(within(rows[2]!).getByText('No readings yet.')).toBeTruthy();
	});
});
