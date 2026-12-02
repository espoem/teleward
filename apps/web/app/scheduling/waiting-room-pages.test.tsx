import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createRoutesStub } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import { createAppStore } from '~/store';
import { AppointmentPage } from './patient-pages';
import { SchedulePage } from './schedule-page';
import {
	callNextRequested,
	joinRequested,
	patientConnectionChanged,
	patientEventReceived,
	patientSnapshotLoaded,
	patientWatchRequested,
	stationConnectionChanged,
	stationSnapshotLoaded,
	stationWatchRequested,
} from './scheduling-slice';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const ID = '01a22b73-dd82-7b25-b92e-b9854e13d7be';
const OTHER = '01a22b73-dd83-7b25-b92e-b9854e13d7be';
const ENCOUNTER = '01a22b73-dd84-7b25-b92e-b9854e13d7be';
const AT = '2026-12-03T09:00:00.000Z';

function renderAt(path: string, route: string, element: React.ReactNode, locale: 'en' | 'cs' = 'en') {
	// No session: the sagas stay idle, so these tests drive the page through the store only.
	const app = createAppStore();
	const dispatch = vi.spyOn(app.store, 'dispatch');
	const Stub = createRoutesStub([{ path: route, Component: () => <>{element}</> }]);
	render(
		<Provider store={app.store}>
			<LocaleProvider initialLocale={locale}>
				<Stub initialEntries={[path]} />
			</LocaleProvider>
		</Provider>,
	);
	return { app, dispatch };
}

describe('the appointment page of a patient', () => {
	it('offers to join before arrival and sends the join', async () => {
		const { app, dispatch } = renderAt(
			`/signed-in/appointments/${ID}`,
			'/signed-in/appointments/:id',
			<AppointmentPage />,
		);
		act(() => {
			app.store.dispatch(patientSnapshotLoaded({ seq: 1, appointmentId: ID, status: 'not-arrived' }));
		});
		expect(screen.getByText('Not arrived')).toBeTruthy();
		fireEvent.click(await screen.findByRole('button', { name: 'I have arrived' }));
		expect(dispatch).toHaveBeenCalledWith(joinRequested({ appointmentId: ID }));
	});

	it('watches the appointment of the route and shows the position as a number, a word and a spoken sentence', async () => {
		const { app, dispatch } = renderAt(
			`/signed-in/appointments/${ID}`,
			'/signed-in/appointments/:id',
			<AppointmentPage />,
		);
		expect(dispatch).toHaveBeenCalledWith(patientWatchRequested({ appointmentId: ID }));
		act(() => {
			app.store.dispatch(patientConnectionChanged('live'));
			app.store.dispatch(patientSnapshotLoaded({ seq: 3, appointmentId: ID, status: 'waiting', position: 3 }));
		});
		expect(screen.getByText('Waiting')).toBeTruthy();
		expect(screen.getByText('Live')).toBeTruthy();
		expect(screen.getByText('You are number 3 in the queue.', { selector: '.sr-only' })).toBeTruthy();
		act(() => {
			app.store.dispatch(patientEventReceived({ type: 'position', seq: 4, data: { appointmentId: ID, position: 2 } }));
		});
		const status = screen
			.getAllByRole('status')
			.find((element) => element.textContent === 'You are number 2 in the queue.');
		expect(status).toBeTruthy();
		expect(screen.getByText('2', { selector: '.queue-number' })).toBeTruthy();
	});

	it('says when the doctor is ready, and does not repeat an unchanged position', async () => {
		const { app } = renderAt(`/signed-in/appointments/${ID}`, '/signed-in/appointments/:id', <AppointmentPage />);
		act(() => {
			app.store.dispatch(patientSnapshotLoaded({ seq: 3, appointmentId: ID, status: 'waiting', position: 1 }));
			app.store.dispatch(patientEventReceived({ type: 'position', seq: 4, data: { appointmentId: ID, position: 1 } }));
		});
		expect(app.store.getState().scheduling.announcementKey).toBe(0);
		act(() => {
			app.store.dispatch(
				patientEventReceived({ type: 'called', seq: 5, data: { appointmentId: ID, encounterId: ENCOUNTER } }),
			);
		});
		expect((await screen.findAllByText('The doctor is ready for you.')).length).toBeGreaterThan(0);
		expect(screen.getByText('Called')).toBeTruthy();
	});

	it('speaks Czech', async () => {
		const { app } = renderAt(`/signed-in/appointments/${ID}`, '/signed-in/appointments/:id', <AppointmentPage />, 'cs');
		act(() => {
			app.store.dispatch(patientSnapshotLoaded({ seq: 3, appointmentId: ID, status: 'not-arrived' }));
		});
		expect(await screen.findByRole('button', { name: 'Jsem tady' })).toBeTruthy();
	});
});

const entry = (appointmentId: string, patientName: string, urgency = 3) => ({
	appointmentId,
	patientId: ID,
	patientName,
	urgency,
	arrivedAt: AT,
});

describe('the Schedule page of a clinician', () => {
	it('lists the queue in calling order and calls the next patient', async () => {
		const { app, dispatch } = renderAt('/signed-in/schedule', '/signed-in/schedule', <SchedulePage />);
		act(() => {
			app.store.dispatch(stationWatchRequested({ stationId: 'icu-1' }));
			app.store.dispatch(stationConnectionChanged('live'));
			app.store.dispatch(
				stationSnapshotLoaded({
					seq: 2,
					stationId: 'icu-1',
					queue: [entry(ID, 'Eva Nováková', 1), entry(OTHER, 'Jan Novák')],
				}),
			);
		});
		const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining('1Eva Nováková1 of 5'),
			expect.stringContaining('2Jan Novák3 of 5'),
		]);
		expect(screen.getByText('2 waiting')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Call next patient' }));
		expect(dispatch).toHaveBeenCalledWith(callNextRequested({ stationId: 'icu-1' }));
	});

	it('says that nobody waits', () => {
		const { app } = renderAt('/signed-in/schedule', '/signed-in/schedule', <SchedulePage />);
		act(() => {
			app.store.dispatch(stationWatchRequested({ stationId: 'icu-1' }));
			app.store.dispatch(stationSnapshotLoaded({ seq: 0, stationId: 'icu-1', queue: [] }));
		});
		expect(screen.getByText('Nobody is waiting.')).toBeTruthy();
	});
	it.each([
		['en' as const, 'live', 'The queue updates here at once.'],
		['en' as const, 'reconnecting', 'the queue is reloaded as it stands now'],
		['cs' as const, 'live', 'Fronta se tady mění okamžitě.'],
		['cs' as const, 'reconnecting', 'fronta se načte znovu'],
	])('words the queue feed for the queue, never as Alerts (%s, %s)', (locale, connection, expected) => {
		const { app } = renderAt('/signed-in/schedule', '/signed-in/schedule', <SchedulePage />, locale);
		act(() => {
			app.store.dispatch(stationWatchRequested({ stationId: 'icu-1' }));
			app.store.dispatch(stationConnectionChanged(connection as 'live' | 'reconnecting'));
		});
		const line = document.querySelector('.alert-feed')?.textContent ?? '';
		expect(line).toContain(expected);
		expect(line).not.toMatch(/Alert|upozorn/i);
	});
});
