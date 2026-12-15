import { cleanup, render, screen, within } from '@testing-library/react';
import { act } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it } from 'vitest';
import { LocaleProvider, messages, type Locale } from '~/i18n';
import { createAppStore } from '~/store';
import { BedTile } from './bed-tile';
import { statusChanged, type StreamStatus } from './stream-slice';
import type { StreamDeps } from './stream-saga';

afterEach(cleanup);

// Nobody is signed in, so the saga reports offline and opens no connection: the tile is driven by the store alone.
const idle: StreamDeps = {
	gatewayUrl: () => 'ws://127.0.0.1:1',
	accessToken: () => undefined,
	createPlayer: () => {
		throw new Error('no player without a session');
	},
	backoff: { initialDelay: 10, maxDelay: 20 },
	healthyAfterMs: 5000,
};

function renderTile(locale: Locale = 'en') {
	const app = createAppStore(idle);
	Object.defineProperty(navigator, 'languages', { value: [locale], configurable: true });
	const view = render(
		<Provider store={app.store}>
			<LocaleProvider>
				<BedTile streamId="bed-1" number={1} />
			</LocaleProvider>
		</Provider>,
	);
	return { app, ...view };
}

const STATES: [StreamStatus, string, string][] = [
	['buffering', 'Buffering', 'Waiting for the first image.'],
	['live', 'Live', 'Live, 360p.'],
	['reconnecting', 'Reconnecting', 'The connection was lost. Reconnecting.'],
	['offline', 'Offline', 'No camera signal for this Bed.'],
	['unauthorized', 'Access denied', 'Stream authorization failed (401/403). Sign in again.'],
];

describe('the Bed tile', () => {
	it.each(STATES)('shows %s as a shape mark with the label "%s" and a note', (status, label, note) => {
		const { app } = renderTile();
		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', status, attempt: 0 }));
		});
		const tile = screen.getByRole('article', { name: 'Bed 1' });
		expect(tile.getAttribute('data-status')).toBe(status);
		const mark = within(tile).getByText(label);
		// The shape is drawn by the mark's class (shell.css); the label is its text, so state is never colour alone.
		expect(mark.className).toContain('mark');
		expect(mark.className).toContain(`mark-${status}`);
		expect(within(tile).getByText(note)).toBeTruthy();
	});

	it('names the camera for assistive technology and plays muted and inline', () => {
		renderTile();
		const video = screen.getByLabelText('Bed 1 camera, synthetic Stream') as HTMLVideoElement;
		expect(video.muted).toBe(true);
		expect(video.hasAttribute('playsinline')).toBe(true);
	});

	it('announces each change of state in a polite live region and has a text fallback inside the video', () => {
		const { app, container } = renderTile();
		const region = screen.getByText('No camera signal for this Bed.');
		expect(region.getAttribute('aria-live')).toBe('polite');
		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', status: 'live', attempt: 0 }));
		});
		// The same element changes its text, so assistive technology hears the change.
		expect(region.textContent).toBe('Live, 360p.');
		expect(container.querySelector('video')?.textContent).toContain('This browser cannot play the live video.');
	});

	it('speaks Czech', () => {
		const { app } = renderTile('cs');
		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', status: 'buffering', attempt: 0 }));
		});
		expect(screen.getByRole('article', { name: 'Lůžko 1' })).toBeTruthy();
		expect(screen.getByText(messages.cs.stateBuffering)).toBeTruthy();
	});

	it('stops watching when it unmounts', () => {
		const { app, unmount } = renderTile();
		expect(app.store.getState().streams['bed-1']).toBeDefined();
		unmount();
		expect(app.store.getState().streams['bed-1']).toBeUndefined();
	});
});
