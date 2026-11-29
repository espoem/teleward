import { describe, expect, it } from 'vitest';
import { selectStream, statusChanged, streamsReducer, watchRequested, watchStopped } from './stream-slice';

const reduce = (...actions: Parameters<typeof streamsReducer>[1][]) =>
	actions.reduce((state, action) => streamsReducer(state, action), streamsReducer(undefined, { type: 'init' }));

describe('the streams slice', () => {
	it('gives every watched Stream its own state object, so changing one cannot change another', () => {
		const state = reduce(
			watchRequested({ streamId: 'bed-1' }),
			watchRequested({ streamId: 'bed-2' }),
			statusChanged({ streamId: 'bed-1', status: 'live', attempt: 0 }),
		);
		expect(state['bed-1']).toEqual({ status: 'live', attempt: 0 });
		expect(state['bed-2']).toEqual({ status: 'buffering', attempt: 0 });
		expect(state['bed-1']).not.toBe(state['bed-2']);
	});

	it('keeps a live Stream live when it is requested again', () => {
		const state = reduce(
			watchRequested({ streamId: 'bed-1' }),
			statusChanged({ streamId: 'bed-1', status: 'live', attempt: 0 }),
			watchRequested({ streamId: 'bed-1' }),
		);
		expect(state['bed-1']?.status).toBe('live');
	});

	it('ignores a late report for a Stream that is no longer watched', () => {
		const state = reduce(
			watchRequested({ streamId: 'bed-1' }),
			watchStopped({ streamId: 'bed-1' }),
			statusChanged({ streamId: 'bed-1', status: 'live', attempt: 0 }),
		);
		expect(state).toEqual({});
	});

	it('selects a frozen buffering state for a Stream nobody watches, and never stores it', () => {
		const unwatched = selectStream({ streams: {} }, 'bed-9');
		expect(unwatched).toEqual({ status: 'buffering', attempt: 0 });
		expect(Object.isFrozen(unwatched)).toBe(true);
	});
});
