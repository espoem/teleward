import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, messages, type Locale } from '~/i18n';
import { createAppStore } from '~/store';
import { BedGrid, PRELOAD_GRACE_MS } from './bed-grid';
import { FOCUS_SWITCH_MEASURE, type FocusSwitchDetail } from './focus-latency';
import { statusChanged } from './stream-slice';
import type { StreamDeps } from './stream-saga';

// jsdom has no requestVideoFrameCallback: this stand-in lets a test decide when a video presents a frame.
const frameCallbacks = new Map<HTMLVideoElement, Map<number, (now: number) => void>>();
let nextHandle = 1;
function presentFrame(video: HTMLVideoElement, now = performance.now()) {
	const callbacks = frameCallbacks.get(video);
	frameCallbacks.delete(video);
	for (const callback of callbacks?.values() ?? []) callback(now);
}

beforeEach(() => {
	frameCallbacks.clear();
	Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
		configurable: true,
		value(this: HTMLVideoElement, callback: (now: number) => void) {
			const handle = nextHandle++;
			frameCallbacks.set(this, (frameCallbacks.get(this) ?? new Map()).set(handle, callback));
			return handle;
		},
	});
	Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', {
		configurable: true,
		value(this: HTMLVideoElement, handle: number) {
			frameCallbacks.get(this)?.delete(handle);
		},
	});
	performance.clearMeasures(FOCUS_SWITCH_MEASURE);
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

// Nobody is signed in, so the saga reports offline and opens no connection: the grid is driven by the store alone.
const idle: StreamDeps = {
	gatewayUrl: () => 'ws://127.0.0.1:1',
	accessToken: () => undefined,
	createPlayer: () => {
		throw new Error('no player without a session');
	},
	backoff: { initialDelay: 10, maxDelay: 20 },
	healthyAfterMs: 5000,
};

const BEDS = [
	{ streamId: 'bed-1', number: 1 },
	{ streamId: 'bed-2', number: 2 },
	{ streamId: 'bed-3', number: 3 },
] as const;

function renderGrid(locale: Locale = 'en') {
	const app = createAppStore(idle);
	Object.defineProperty(navigator, 'languages', { value: [locale], configurable: true });
	const view = render(
		<Provider store={app.store}>
			<LocaleProvider>
				<BedGrid beds={BEDS} />
			</LocaleProvider>
		</Provider>,
	);
	return { app, ...view };
}

const tile = (number: number) => screen.getByRole('article', { name: `Bed ${number}` });
const focusButton = (number: number) => within(tile(number)).getByRole('button', { name: /Focus/ });
const hdVideo = (number: number) => tile(number).querySelector<HTMLVideoElement>('video[data-rendition="720p"]')!;
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const measures = () => performance.getEntriesByName(FOCUS_SWITCH_MEASURE) as PerformanceMeasure[];
const watched = (app: ReturnType<typeof renderGrid>['app']) => Object.keys(app.store.getState().streams).toSorted();

/** Makes a Bed's 720p feed live and has its video present a frame, as the real player does. */
function hdPlays(app: ReturnType<typeof renderGrid>['app'], number: number) {
	act(() => {
		app.store.dispatch(statusChanged({ streamId: `bed-${number}`, rendition: '720p', status: 'live', attempt: 0 }));
	});
	act(() => presentFrame(hdVideo(number)));
}

describe('the Station grid', () => {
	it('shows one tile per Bed, every one watching its warm 360p Stream and none watching 720p', () => {
		const { app } = renderGrid();
		expect(screen.getAllByRole('article')).toHaveLength(3);
		expect(watched(app)).toEqual(['bed-1', 'bed-2', 'bed-3']);
	});

	it('has one tab stop: the roving Focus button is tabbable, the others are not', () => {
		renderGrid();
		expect([1, 2, 3].map((n) => focusButton(n).tabIndex)).toEqual([0, -1, -1]);
	});

	it('moves the tab stop and DOM focus with the arrow keys, Home and End, and stops at the ends', () => {
		renderGrid();
		act(() => focusButton(1).focus());
		press('ArrowRight');
		expect(document.activeElement).toBe(focusButton(2));
		expect([1, 2, 3].map((n) => focusButton(n).tabIndex)).toEqual([-1, 0, -1]);
		press('ArrowDown');
		expect(document.activeElement).toBe(focusButton(3));
		press('ArrowRight');
		expect(document.activeElement).toBe(focusButton(3));
		press('Home');
		expect(document.activeElement).toBe(focusButton(1));
		press('End');
		expect(document.activeElement).toBe(focusButton(3));
		press('ArrowLeft');
		press('ArrowUp');
		expect(document.activeElement).toBe(focusButton(1));
		press('ArrowUp');
		expect(document.activeElement).toBe(focusButton(1));
	});

	it('ignores keys that are not navigation', () => {
		renderGrid();
		act(() => focusButton(1).focus());
		for (const key of ['a', 'Tab', 'PageDown', 'constructor', '']) fireEvent.keyDown(document.activeElement!, { key });
		expect(document.activeElement).toBe(focusButton(1));
	});

	it('preloads 720p for the Bed the keyboard is on, one Bed at a time, and lets go after the grace period', () => {
		vi.useFakeTimers();
		const { app } = renderGrid();
		act(() => focusButton(1).focus());
		expect(watched(app)).toContain('bed-1/720p');
		act(() => focusButton(2).focus());
		// Moving on drops the previous preload at once: at most one Bed is preloaded.
		expect(watched(app).filter((key) => key.endsWith('/720p'))).toEqual(['bed-2/720p']);
		act(() => focusButton(2).blur());
		expect(watched(app)).toContain('bed-2/720p');
		act(() => void vi.advanceTimersByTime(PRELOAD_GRACE_MS + 1));
		expect(watched(app).filter((key) => key.endsWith('/720p'))).toEqual([]);
		expect(watched(app)).toEqual(['bed-1', 'bed-2', 'bed-3']);
	});

	it('preloads 720p when the pointer enters a tile and lets go after the pointer leaves', () => {
		vi.useFakeTimers();
		const { app } = renderGrid();
		fireEvent.pointerEnter(tile(3).parentElement!);
		expect(watched(app)).toContain('bed-3/720p');
		fireEvent.pointerLeave(tile(3).parentElement!);
		expect(watched(app)).toContain('bed-3/720p');
		act(() => void vi.advanceTimersByTime(PRELOAD_GRACE_MS + 1));
		expect(watched(app)).not.toContain('bed-3/720p');
	});

	it('puts a Bed in Focus without remounting its tile, keeps every other tile live, and leaves on a second press', () => {
		const { app } = renderGrid();
		const before = tile(2).querySelector('video');
		fireEvent.click(focusButton(2));
		expect(tile(2).hasAttribute('data-focused')).toBe(true);
		expect(tile(1).hasAttribute('data-focused')).toBe(false);
		expect(tile(2).querySelector('video')).toBe(before);
		expect(watched(app)).toEqual(['bed-1', 'bed-2', 'bed-2/720p', 'bed-3']);
		expect(screen.getByRole('button', { name: 'Leave Focus on Bed 2' }).textContent).toBe('Leave Focus');
		expect(screen.getByText('Bed 2 is in Focus at 720p.')).toBeTruthy();

		fireEvent.click(screen.getByRole('button', { name: 'Leave Focus on Bed 2' }));
		expect(tile(2).hasAttribute('data-focused')).toBe(false);
		expect(screen.getByText('Focus left. All Beds show 360p.')).toBeTruthy();
	});

	it('moves Focus from one Bed to another and keeps one Bed in Focus', () => {
		renderGrid();
		fireEvent.click(focusButton(1));
		fireEvent.click(focusButton(3));
		expect(tile(1).hasAttribute('data-focused')).toBe(false);
		expect(tile(3).hasAttribute('data-focused')).toBe(true);
	});

	it('leaves Focus on Escape, wherever the keyboard is', () => {
		renderGrid();
		fireEvent.click(focusButton(2));
		act(() => (document.activeElement as HTMLElement | null)?.blur());
		fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(tile(2).hasAttribute('data-focused')).toBe(false);
	});

	it('does nothing on Escape when no Bed is in Focus', () => {
		renderGrid();
		const handled = fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(handled).toBe(true);
		expect(screen.queryByText('Focus left. All Beds show 360p.')).toBeNull();
	});
});

describe('the swap from 360p to 720p', () => {
	it('keeps the 360p video as the picture until the 720p video has presented a frame', () => {
		const { app } = renderGrid();
		fireEvent.click(focusButton(1));
		expect(tile(1).dataset.hd).toBe('off');
		// 720p connected and playing, but no frame presented yet: the decoder has not shown anything.
		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', rendition: '720p', status: 'live', attempt: 0 }));
		});
		expect(tile(1).dataset.hd).toBe('off');
		expect(hdVideo(1).getAttribute('aria-hidden')).toBe('true');
		act(() => presentFrame(hdVideo(1)));
		expect(tile(1).dataset.hd).toBe('shown');
		expect(hdVideo(1).getAttribute('aria-hidden')).toBe('false');
		expect(within(tile(1)).getByText('Live, 720p.')).toBeTruthy();
	});

	it('shows the Bed as offline, not "Showing 360p", when 720p reconnects while the 360p feed is offline', () => {
		const { app } = renderGrid();
		fireEvent.click(focusButton(1));
		hdPlays(app, 1);
		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', status: 'offline', attempt: 0 }));
			app.store.dispatch(statusChanged({ streamId: 'bed-1', rendition: '720p', status: 'reconnecting', attempt: 1 }));
		});
		expect(tile(1).dataset.status).toBe('offline');
		expect(within(tile(1)).getByText('Offline', { exact: true }).className).toContain('mark-offline');
		expect(within(tile(1)).getByText('No camera signal for this Bed.')).toBeTruthy();
		expect(within(tile(1)).queryByText('Reconnecting 720p. Showing 360p.')).toBeNull();
	});

	it('goes back to 360p the moment 720p stalls or reconnects, and says so', () => {
		const { app } = renderGrid();
		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', status: 'live', attempt: 0 }));
		});
		fireEvent.click(focusButton(1));
		hdPlays(app, 1);
		expect(tile(1).dataset.hd).toBe('shown');

		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', rendition: '720p', status: 'reconnecting', attempt: 1 }));
		});
		expect(tile(1).dataset.hd).toBe('off');
		expect(tile(1).dataset.status).toBe('reconnecting');
		expect(within(tile(1)).getByText('Reconnecting', { exact: true }).className).toContain('mark-reconnecting');
		expect(within(tile(1)).getByText('Reconnecting 720p. Showing 360p.')).toBeTruthy();

		// It recovers: live again, and 720p shows once it has presented a frame again.
		act(() => {
			app.store.dispatch(statusChanged({ streamId: 'bed-1', rendition: '720p', status: 'live', attempt: 0 }));
		});
		expect(tile(1).dataset.hd).toBe('off');
		act(() => presentFrame(hdVideo(1)));
		expect(tile(1).dataset.hd).toBe('shown');
	});

	it('shows 720p only for the Bed in Focus: a preloaded Bed stays on 360p but is ready to swap', () => {
		const { app } = renderGrid();
		fireEvent.pointerEnter(tile(2).parentElement!);
		hdPlays(app, 2);
		expect(tile(2).dataset.hd).toBe('ready');
		fireEvent.click(focusButton(2));
		expect(tile(2).dataset.hd).toBe('shown');
	});

	it('leaves 720p behind when Focus ends: the 720p feed stops with the preload grace', () => {
		vi.useFakeTimers();
		const { app } = renderGrid();
		fireEvent.click(focusButton(1));
		hdPlays(app, 1);
		fireEvent.click(screen.getByRole('button', { name: 'Leave Focus on Bed 1' }));
		expect(tile(1).dataset.hd).not.toBe('shown');
		// Focus is on the button that was clicked, so 720p stays warm until the grace period ends.
		act(() => void vi.advanceTimersByTime(PRELOAD_GRACE_MS + 1));
		act(() => (document.activeElement as HTMLElement | null)?.blur());
		act(() => void vi.advanceTimersByTime(PRELOAD_GRACE_MS + 1));
		expect(watched(app)).toEqual(['bed-1', 'bed-2', 'bed-3']);
	});
});

describe('the Focus switch latency', () => {
	it('measures from the request to the first presented 720p frame, and says the feed was cold', () => {
		const { app } = renderGrid();
		fireEvent.click(focusButton(1));
		expect(measures()).toHaveLength(0);
		hdPlays(app, 1);
		// The sample ends on the frame after the swap, which has not been presented yet.
		expect(measures()).toHaveLength(0);
		act(() => presentFrame(hdVideo(1), performance.now() + 5));
		expect(measures()).toHaveLength(1);
		const [sample] = measures();
		expect(sample!.detail as FocusSwitchDetail).toEqual({ streamId: 'bed-1', warm: false });
		expect(sample!.duration).toBeGreaterThanOrEqual(0);
	});

	it('says the feed was warm when the 720p video had a frame before Focus was requested', () => {
		const { app } = renderGrid();
		fireEvent.pointerEnter(tile(3).parentElement!);
		hdPlays(app, 3);
		fireEvent.click(focusButton(3));
		act(() => presentFrame(hdVideo(3), performance.now() + 5));
		expect((measures().at(-1)!.detail as FocusSwitchDetail).warm).toBe(true);
	});

	it('records no sample for a switch that was abandoned before 720p showed', () => {
		const { app } = renderGrid();
		fireEvent.click(focusButton(1));
		fireEvent.click(screen.getByRole('button', { name: 'Leave Focus on Bed 1' }));
		hdPlays(app, 1);
		act(() => presentFrame(hdVideo(1), performance.now() + 5));
		expect(measures()).toHaveLength(0);
	});
});

describe('the grid in Czech', () => {
	it('names the group, the hint and the Focus buttons in Czech', () => {
		renderGrid('cs');
		expect(screen.getByRole('group', { name: messages.cs.gridLabel }).getAttribute('aria-describedby')).toBeTruthy();
		expect(screen.getByText(messages.cs.gridHint)).toBeTruthy();
		expect(screen.getByRole('button', { name: messages.cs.tileFocusLabel('Lůžko 1') })).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: messages.cs.tileFocusLabel('Lůžko 1') }));
		expect(screen.getByRole('button', { name: messages.cs.tileLeaveFocusLabel('Lůžko 1') })).toBeTruthy();
	});
});
