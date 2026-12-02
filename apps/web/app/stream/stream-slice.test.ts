import { describe, expect, it } from 'vitest';
import { feedKey, selectStream, statusChanged, streamsReducer, watchRequested, watchStopped } from './stream-slice';

const reduce = (...actions: Parameters<typeof streamsReducer>[1][]) =>
	actions.reduce((state, action) => streamsReducer(state, action), streamsReducer(undefined, { type: 'init' }));

describe('the streams slice', () => {
	it('gives every watched Stream its own state object, so changing one cannot change another', () => {
		// Compared before any status change: a shared initial object would still be the same one here.
		const requested = reduce(watchRequested({ streamId: 'bed-1' }), watchRequested({ streamId: 'bed-2' }));
		expect(requested['bed-1']).toEqual({ status: 'buffering', attempt: 0 });
		expect(requested['bed-1']).not.toBe(requested['bed-2']);
		const state = streamsReducer(requested, statusChanged({ streamId: 'bed-1', status: 'live', attempt: 0 }));
		expect(state['bed-1']).toEqual({ status: 'live', attempt: 0 });
		expect(state['bed-2']).toEqual({ status: 'buffering', attempt: 0 });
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

	it('keeps the 360p and the 720p feed of one Bed apart', () => {
		const state = reduce(
			watchRequested({ streamId: 'bed-1' }),
			watchRequested({ streamId: 'bed-1', rendition: '720p' }),
			statusChanged({ streamId: 'bed-1', rendition: '720p', status: 'live', attempt: 0 }),
		);
		expect(selectStream({ streams: state }, 'bed-1').status).toBe('buffering');
		expect(selectStream({ streams: state }, 'bed-1', '720p').status).toBe('live');
		const stopped = streamsReducer(state, watchStopped({ streamId: 'bed-1', rendition: '720p' }));
		expect(Object.keys(stopped)).toEqual(['bed-1']);
	});

	it('names a feed by its Stream id for 360p and with the Rendition for the others', () => {
		expect(feedKey({ streamId: 'bed-1', rendition: '360p' })).toBe('bed-1');
		expect(feedKey({ streamId: 'bed-1', rendition: '720p' })).toBe('bed-1/720p');
	});
});
