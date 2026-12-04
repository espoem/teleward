// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '~/store';
import { consultationsWatchRequested, consultationsWatchStopped } from './consultations-slice';

const ENCOUNTER = '0b1f6a52-8f4c-4d4b-9a57-2c5d1f0e7a11';
const APPOINTMENT = '5d1f0e7a-0b1f-4a52-8f4c-4d4b9a572c5d';
let app: ReturnType<typeof createAppStore>;
let answer: () => Response;
let urls: string[];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean) {
	const deadline = Date.now() + 3000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error('timed out');
		await sleep(5);
	}
}

beforeEach(() => {
	urls = [];
	answer = () =>
		Response.json({
			stationId: 'icu-1',
			consultations: [{ encounterId: ENCOUNTER, appointmentId: APPOINTMENT, startedAt: '2026-01-01T10:00:00Z' }],
		});
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		urls.push(`${url} ${(init.headers as Record<string, string>).authorization}`);
		return answer();
	});
	app = createAppStore(undefined, undefined, undefined, undefined, {
		apiBase: () => '',
		accessToken: () => 'tok',
		pollMs: 20,
	});
});
afterEach(() => {
	app.stop();
	vi.unstubAllGlobals();
});

describe('the consultations saga', () => {
	it('lists the Station consultations with the bearer, and keeps the last list when a poll fails', async () => {
		app.store.dispatch(consultationsWatchRequested({ stationId: 'icu-1' }));
		await until(() => app.store.getState().consultations.items.length === 1);
		expect(urls[0]).toBe('/stations/icu-1/consultations Bearer tok');
		answer = () => new Response('no', { status: 503 });
		await until(() => app.store.getState().consultations.failed);
		expect(app.store.getState().consultations.items).toHaveLength(1);
		answer = () => Response.json({ stationId: 'icu-1', consultations: [] });
		await until(() => app.store.getState().consultations.items.length === 0);
		expect(app.store.getState().consultations.failed).toBe(false);
	});

	it('refuses an answer for another Station, and stops polling when stopped', async () => {
		answer = () =>
			Response.json({
				stationId: 'other',
				consultations: [{ encounterId: ENCOUNTER, appointmentId: APPOINTMENT, startedAt: '2026-01-01T10:00:00Z' }],
			});
		app.store.dispatch(consultationsWatchRequested({ stationId: 'icu-1' }));
		await until(() => app.store.getState().consultations.failed);
		expect(app.store.getState().consultations.items).toEqual([]);
		app.store.dispatch(consultationsWatchStopped());
		const seen = urls.length;
		await sleep(80);
		expect(urls.length).toBe(seen);
	});
});
