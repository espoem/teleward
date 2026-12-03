import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { LocaleProvider, messages, type Locale } from '~/i18n';
import { createAppStore } from '~/store';
import { ConsultationPage } from './consultation-page';
import type { WebcamDeps } from './webcam-saga';
import { phaseChanged, type StopReason, type WebcamPhase } from './webcam-slice';

afterEach(cleanup);

const ENCOUNTER = '0b1f6a52-8f4c-4d4b-9a57-2c5d1f0e7a11';
const deps: WebcamDeps = {
	gatewayUrl: () => 'ws://127.0.0.1:1',
	accessToken: () => undefined,
	getUserMedia: () => Promise.reject(new DOMException('x', 'NotAllowedError')),
	mimeType: () => 'video/webm;codecs=vp8',
	createRecorder: () => {
		throw new Error('unused');
	},
	createSocket: () => {
		throw new Error('unused');
	},
	backoff: { initialDelay: 10, maxDelay: 20 },
	maxAttempts: 1,
	healthyAfterMs: 100,
	trackCheckMs: 100,
};

function renderPage(path: string, locale: Locale = 'en') {
	const app = createAppStore(undefined, undefined, undefined, deps);
	Object.defineProperty(navigator, 'languages', { value: [locale], configurable: true });
	render(
		<Provider store={app.store}>
			<LocaleProvider>
				<MemoryRouter initialEntries={[path]}>
					<Routes>
						<Route path="/signed-in/consultations/:encounterId" element={<ConsultationPage />} />
					</Routes>
				</MemoryRouter>
			</LocaleProvider>
		</Provider>,
	);
	return app;
}

const PHASES: [WebcamPhase, string, string][] = [
	['requesting', 'Asking permission', 'mark-webcam-requesting'],
	['denied', 'Camera blocked', 'mark-webcam-denied'],
	['no-camera', 'No camera', 'mark-webcam-no-camera'],
	['sharing', 'Sharing', 'mark-webcam-sharing'],
	['interrupted', 'Reconnecting', 'mark-webcam-interrupted'],
	['camera-lost', 'Camera lost', 'mark-webcam-camera-lost'],
	['stopped', 'Stopped', 'mark-webcam-stopped'],
];

describe('the consultation page', () => {
	it.each(PHASES)('shows %s as a shape class and the text "%s"', (phase, label, shape) => {
		const app = renderPage(`/signed-in/consultations/${ENCOUNTER}`);
		act(() => {
			app.store.dispatch(phaseChanged({ phase, attempt: 2, reason: 'ended' satisfies StopReason }));
		});
		const mark = screen.getByText(label);
		expect(mark.className).toContain(shape);
		expect(mark.className).toContain('mark');
	});

	it('every state has a Czech label that differs from the English one', () => {
		for (const key of Object.keys(messages.en).filter((k) => k.startsWith('webcamState'))) {
			expect(messages.cs[key as keyof typeof messages.cs]).not.toBe(messages.en[key as keyof typeof messages.en]);
		}
	});

	it('names the permission denial after the browser refuses', async () => {
		renderPage(`/signed-in/consultations/${ENCOUNTER}`);
		fireEvent.click(screen.getByRole('button', { name: 'Share my camera' }));
		expect(await screen.findByText('Camera blocked')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
	});

	it('refuses a link that is not a consultation id and offers no camera', () => {
		renderPage('/signed-in/consultations/not-an-id');
		expect(screen.getByRole('alert').textContent).toBe('This consultation link is not valid.');
		expect(screen.queryByRole('button', { name: 'Share my camera' })).toBeNull();
	});

	it('speaks Czech', () => {
		renderPage(`/signed-in/consultations/${ENCOUNTER}`, 'cs');
		expect(screen.getByRole('button', { name: messages.cs.consultationShare })).toBeTruthy();
	});
});
