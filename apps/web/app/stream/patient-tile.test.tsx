import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it } from 'vitest';
import { LocaleProvider, messages, type Locale } from '~/i18n';
import { createAppStore } from '~/store';
import { BedGrid, type GridTile } from './bed-grid';
import { patientTileOf } from './beds';
import { patientView } from './patient-tile';
import { statusChanged, type StreamStatus } from './stream-slice';
import type { StreamDeps } from './stream-saga';

afterEach(cleanup);

const idle: StreamDeps = {
	gatewayUrl: () => 'ws://127.0.0.1:1',
	accessToken: () => undefined,
	createPlayer: () => {
		throw new Error('no player without a session');
	},
	backoff: { initialDelay: 10, maxDelay: 20 },
	healthyAfterMs: 5000,
};
const ENCOUNTER = '0b1f6a52-8f4c-4d4b-9a57-2c5d1f0e7a11';
const PATIENT = patientTileOf(ENCOUNTER);

function renderGrid(tiles: readonly GridTile[], locale: Locale = 'en') {
	const app = createAppStore(idle);
	Object.defineProperty(navigator, 'languages', { value: [locale], configurable: true });
	const view = render(
		<Provider store={app.store}>
			<LocaleProvider>
				<BedGrid beds={tiles} />
			</LocaleProvider>
		</Provider>,
	);
	return {
		app,
		...view,
		rerenderTiles: (next: readonly GridTile[]) =>
			view.rerender(
				<Provider store={app.store}>
					<LocaleProvider>
						<BedGrid beds={next} />
					</LocaleProvider>
				</Provider>,
			),
	};
}
const report = (app: ReturnType<typeof renderGrid>['app'], status: StreamStatus) =>
	act(() => {
		app.store.dispatch(statusChanged({ streamId: PATIENT.streamId, status, attempt: 0 }));
	});
const patientTile = () => screen.getByRole('article', { name: 'Patient webcam' });

describe('the patient view', () => {
	it('tells a camera that never came from one that went', () => {
		expect(patientView('offline', false)).toBe('waiting');
		expect(patientView('offline', true)).toBe('lost');
		expect(patientView('live', true)).toBe('live');
		expect(patientView('reconnecting', true)).toBe('reconnecting');
	});
});

describe('the patient webcam tile in the grid', () => {
	it('is a tile of its own kind with a hexagon badge and the text "Patient webcam" once (no duplicate header)', () => {
		renderGrid([{ streamId: 'bed-1', number: 1 }, PATIENT]);
		const tile = patientTile();
		expect(tile.getAttribute('data-kind')).toBe('patient');
		const matches = within(tile).getAllByText('Patient webcam');
		expect(matches).toHaveLength(1);
		expect(matches[0]!.className).toContain('mark-patient');
		expect(screen.getByRole('article', { name: 'Bed 1' }).getAttribute('data-kind')).toBeNull();
	});

	it('waits for the camera, plays it, then reports it lost', () => {
		const { app } = renderGrid([PATIENT]);
		report(app, 'offline');
		expect(within(patientTile()).getByText('Waiting for patient camera').className).toContain('mark-waiting');
		expect(within(patientTile()).getByText('Waiting for the patient camera.')).toBeTruthy();
		report(app, 'live');
		expect(within(patientTile()).getByText('Live').className).toContain('mark-live');
		report(app, 'offline');
		expect(within(patientTile()).getByText('Patient camera lost').className).toContain('mark-lost');
		expect(within(patientTile()).getByText('The patient camera was lost.')).toBeTruthy();
	});

	it('speaks Czech without duplicating the patient camera label', () => {
		const { app } = renderGrid([PATIENT], 'cs');
		report(app, 'offline');
		const tile = screen.getByRole('article', { name: messages.cs.patientTileName });
		expect(within(tile).getAllByText(messages.cs.patientTileName)).toHaveLength(1);
		expect(screen.getByText(messages.cs.patientStateWaiting)).toBeTruthy();
	});

	it('takes Focus like a Bed, without opening any 720p feed', () => {
		const { app } = renderGrid([{ streamId: 'bed-1', number: 1 }, PATIENT]);
		fireEvent.click(within(patientTile()).getByRole('button', { name: 'Focus Patient webcam' }));
		expect(patientTile().getAttribute('data-focused')).toBe('');
		expect(screen.getByText('Patient webcam is in Focus.')).toBeTruthy();
		expect(Object.keys(app.store.getState().streams).toSorted()).toEqual(['bed-1', PATIENT.streamId].toSorted());
		fireEvent.keyDown(document.body, { key: 'Escape' });
		expect(patientTile().getAttribute('data-focused')).toBeNull();
	});

	it('does not preload a feed on hover, and drops Focus when the tile goes', () => {
		const { app, rerenderTiles, container } = renderGrid([{ streamId: 'bed-1', number: 1 }, PATIENT]);
		fireEvent.pointerEnter(patientTile().closest('.bed-cell')!);
		expect(Object.keys(app.store.getState().streams)).not.toContain(`${PATIENT.streamId}/720p`);
		fireEvent.click(within(patientTile()).getByRole('button', { name: 'Focus Patient webcam' }));
		rerenderTiles([{ streamId: 'bed-1', number: 1 }]);
		expect(container.querySelector('.bed-grid')?.hasAttribute('data-focus')).toBe(false);
		expect(Object.keys(app.store.getState().streams)).toEqual(['bed-1']);
	});
});
