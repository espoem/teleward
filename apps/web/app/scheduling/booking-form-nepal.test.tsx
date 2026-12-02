import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import { createAppStore } from '~/store';
import { BookingForm } from './booking-form';
import { bookRequested } from './scheduling-slice';

// UTC+05:45: the whole form, not only the list, must work where the local clock never shows a UTC :00 or :30.
const originalZone = process.env['TZ'];
beforeAll(() => {
	process.env['TZ'] = 'Asia/Kathmandu';
	if (new Date(2026, 11, 3).getTimezoneOffset() !== -345)
		throw new Error('This runtime did not switch to Asia/Kathmandu.');
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});
afterAll(() => {
	if (originalZone === undefined) delete process.env['TZ'];
	else process.env['TZ'] = originalZone;
});

const pad = (n: number) => String(n).padStart(2, '0');

describe('the booking form in Asia/Kathmandu', () => {
	it('books a listed Slot: every offered time is a UTC half hour, so the api takes it', async () => {
		const app = createAppStore();
		const dispatch = vi.spyOn(app.store, 'dispatch');
		render(
			<Provider store={app.store}>
				<LocaleProvider initialLocale="en">
					<BookingForm />
				</LocaleProvider>
			</Provider>,
		);
		const tomorrow = new Date(Date.now() + 2 * 86_400_000);
		fireEvent.change(screen.getByLabelText('Date'), {
			target: { value: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}` },
		});
		const time = screen.getByLabelText('Time') as HTMLSelectElement;
		const options = [...time.options].filter((option) => option.value);
		expect(options).toHaveLength(48);
		expect(options.every((option) => /:(15|45) /.test(option.textContent ?? ''))).toBe(true);
		fireEvent.change(time, { target: { value: options[20]!.value } });
		fireEvent.change(screen.getByLabelText('Reason for the visit'), { target: { value: 'Chest pain since morning' } });
		await waitFor(() => expect(time.validity.valid).toBe(true));
		expect(time.getAttribute('aria-invalid')).toBe('false');
		fireEvent.click(screen.getByRole('button', { name: 'Book' }));
		await waitFor(() =>
			expect(dispatch).toHaveBeenCalledWith(
				bookRequested({ stationId: 'icu-1', start: options[20]!.value, reason: 'Chest pain since morning' }),
			),
		);
		expect(new Date(options[20]!.value).getTime() % (30 * 60_000)).toBe(0);
	});
});
