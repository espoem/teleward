import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import { createAppStore } from '~/store';
import { BookingForm } from './booking-form';
import { bookRequested, bookSucceeded } from './scheduling-slice';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function setup(locale: 'en' | 'cs' = 'en') {
	const app = createAppStore();
	const dispatch = vi.spyOn(app.store, 'dispatch');
	render(
		<Provider store={app.store}>
			<LocaleProvider initialLocale={locale}>
				<BookingForm />
			</LocaleProvider>
		</Provider>,
	);
	return { app, dispatch };
}

const reason = () => screen.getByLabelText('Reason for the visit') as HTMLTextAreaElement;
const day = () => screen.getByLabelText('Date') as HTMLInputElement;
const start = () => screen.getByLabelText('Time') as HTMLSelectElement;

const pad = (n: number) => String(n).padStart(2, '0');
const SLOT_MS = 30 * 60_000;

/** A Slot a day ahead (an instant on the UTC half hour) and the local calendar day it falls on, in the runner's zone. */
function tomorrowSlot(): { day: string; instant: string } {
	const date = new Date(Math.ceil((Date.now() + 86_400_000) / SLOT_MS) * SLOT_MS);
	return {
		day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
		instant: date.toISOString(),
	};
}

const pickDay = (value: string) => fireEvent.change(day(), { target: { value } });
const optionValues = () => [...start().options].map((option) => option.value).filter(Boolean);
/** Picks the day, then the Slot, the way a patient does. */
function pickSlot(slot: { day: string; instant: string }) {
	pickDay(slot.day);
	fireEvent.change(start(), { target: { value: slot.instant } });
}

describe('the booking form', () => {
	it('starts quiet: every field is aria-invalid=false and no error is linked to a field', () => {
		setup();
		for (const field of [reason(), start()]) {
			expect(field.getAttribute('aria-invalid')).toBe('false');
			expect(field.getAttribute('aria-describedby')).not.toContain('error');
		}
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('validates as the user types: the native validity carries the code of the schema rule, and the text is worded', async () => {
		setup();
		fireEvent.change(reason(), { target: { value: 'x' } });
		await waitFor(() => expect(reason().validationMessage).toBe('too-short'));
		expect(screen.getByText('Write at least 3 characters.')).toBeTruthy();
		fireEvent.change(reason(), { target: { value: 'Chest pain since morning' } });
		await waitFor(() => expect(reason().validity.valid).toBe(true));
		fireEvent.change(reason(), { target: { value: 'bad\u0007text' } });
		await waitFor(() => expect(reason().validationMessage).toBe('invalid'));
	});

	it('lists only the Slots of the picked day, and refuses a day in the past or too far ahead', async () => {
		setup();
		expect(optionValues()).toEqual([]);
		pickDay('2020-01-01');
		expect(optionValues().length).toBeGreaterThanOrEqual(46);
		fireEvent.change(start(), { target: { value: optionValues()[0] } });
		await waitFor(() => expect(start().validationMessage).toBe('in-the-past'));
		pickDay('2099-01-01');
		fireEvent.change(start(), { target: { value: optionValues()[0] } });
		await waitFor(() => expect(start().validationMessage).toBe('too-far-ahead'));
		pickSlot(tomorrowSlot());
		await waitFor(() => expect(start().validity.valid).toBe(true));
	});

	it('forgets the picked time when the day changes, because the other day has other Slots', async () => {
		setup();
		const slot = tomorrowSlot();
		pickSlot(slot);
		await waitFor(() => expect(start().value).toBe(slot.instant));
		pickDay('2099-01-01');
		await waitFor(() => expect(start().value).toBe(''));
		expect(optionValues()).not.toContain(slot.instant);
	});

	it('a failed submit marks the form attempted, shows the errors and sends nothing', async () => {
		const { dispatch } = setup();
		fireEvent.click(screen.getByRole('button', { name: 'Book' }));
		await waitFor(() => expect(document.querySelector('form')?.dataset['attempted']).toBe('true'));
		await waitFor(() => expect(reason().getAttribute('aria-invalid')).toBe('true'));
		expect(start().getAttribute('aria-invalid')).toBe('true');
		// The error text is linked to the field only while it shows.
		expect(reason().getAttribute('aria-describedby')).toContain('reason-error');
		expect(screen.getAllByText('Fill this in.', { selector: '.field-error' })).toHaveLength(2);
		expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: bookRequested.type }));
	});

	it('books with the UTC instant of the picked Slot, the Station and the reason, and no patient', async () => {
		const { dispatch } = setup();
		const slot = tomorrowSlot();
		const { instant } = slot;
		pickSlot(slot);
		fireEvent.change(reason(), { target: { value: 'Chest pain since morning' } });
		await waitFor(() => expect(reason().validity.valid).toBe(true));
		fireEvent.click(screen.getByRole('button', { name: 'Book' }));
		await waitFor(() =>
			expect(dispatch).toHaveBeenCalledWith(
				bookRequested({ stationId: 'icu-1', start: instant, reason: 'Chest pain since morning' }),
			),
		);
	});

	it('shows the failure of the api in words, and the booking when it went through', async () => {
		const { app } = setup();
		app.store.dispatch({ type: 'scheduling/bookFailed', payload: { failure: 'slot-taken', fieldErrors: [] } });
		expect((await screen.findByRole('alert')).textContent).toContain('That Slot was just taken. Pick another time.');
		app.store.dispatch(
			bookSucceeded({
				id: '01a22b73-dd82-7b25-b92e-b9854e13d7be',
				stationId: 'icu-1',
				start: '2026-12-03T09:00:00.000Z',
				end: '2026-12-03T09:30:00.000Z',
				status: 'booked',
				reason: 'Chest pain',
			}),
		);
		expect(await screen.findByRole('heading', { name: 'Appointment booked' })).toBeTruthy();
	});

	it('puts what the api refused on the matching field, in words, with aria-invalid and aria-describedby', async () => {
		const { app } = setup();
		pickSlot(tomorrowSlot());
		fireEvent.change(reason(), { target: { value: 'Chest pain since morning' } });
		await waitFor(() => expect(start().validity.valid).toBe(true));
		// The browser saw a future time; the api, with its own clock, did not.
		app.store.dispatch({
			type: 'scheduling/bookFailed',
			payload: { failure: 'rejected', fieldErrors: [{ field: 'start', code: 'in-the-past' }] },
		});
		await waitFor(() => expect(start().getAttribute('aria-invalid')).toBe('true'));
		expect(start().validationMessage).toBe('in-the-past');
		expect(start().getAttribute('aria-describedby')).toContain('start-error');
		const error = document.getElementById(start().dataset['error'] ?? '');
		expect(error?.textContent).toContain('Pick a time in the future.');
		expect(document.activeElement).toBe(start());
		// The other field stays quiet, and the page says the form has errors instead of a generic failure.
		expect(reason().getAttribute('aria-invalid')).toBe('false');
		expect(screen.getByRole('alert').textContent).toContain(
			'The form has errors. Fix the marked fields and book again.',
		);
		// Fixing the field runs the schema again and clears the server error.
		fireEvent.change(start(), { target: { value: optionValues().at(-1) } });
		await waitFor(() => expect(start().getAttribute('aria-invalid')).toBe('false'));
		expect(start().validity.valid).toBe(true);
	});

	it('keeps the specific words of a taken Slot and still marks the field', async () => {
		const { app } = setup();
		pickSlot(tomorrowSlot());
		await waitFor(() => expect(start().validity.valid).toBe(true));
		app.store.dispatch({
			type: 'scheduling/bookFailed',
			payload: { failure: 'slot-taken', fieldErrors: [{ field: 'start', code: 'slot-taken' }] },
		});
		await waitFor(() => expect(start().getAttribute('aria-invalid')).toBe('true'));
		expect((await screen.findByRole('alert')).textContent).toContain('That Slot was just taken. Pick another time.');
		expect(document.getElementById(start().dataset['error'] ?? '')?.textContent).toContain('taken');
	});

	it('ignores a server error for a field the form does not have', async () => {
		const { app } = setup();
		app.store.dispatch({
			type: 'scheduling/bookFailed',
			payload: { failure: 'rejected', fieldErrors: [{ field: 'patientId', code: 'invalid' }] },
		});
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).not.toContain('The form has errors');
		expect(reason().getAttribute('aria-invalid')).toBe('false');
	});

	it('speaks Czech, errors included', async () => {
		setup('cs');
		const field = screen.getByLabelText('Důvod návštěvy') as HTMLTextAreaElement;
		fireEvent.change(field, { target: { value: 'x' } });
		await waitFor(() => expect(field.validationMessage).toBe('too-short'));
		expect(screen.getByText('Napište alespoň 3 znaky.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Objednat' })).toBeTruthy();
	});
});
