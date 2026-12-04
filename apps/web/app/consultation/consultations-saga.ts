import { stationConsultationsPath, StationConsultations } from '@teleward/scheduling-protocol';
import type { Action } from '@reduxjs/toolkit';
import { call, delay, put, race, take, takeLatest } from 'redux-saga/effects';
import * as z from 'zod/mini';
import { getSession } from '~/auth';
import { REQUEST_TIMEOUT_MS } from '~/graphql/persisted';
import {
	consultationsFailed,
	consultationsLoaded,
	consultationsWatchRequested,
	consultationsWatchStopped,
} from './consultations-slice';

export interface ConsultationsDeps {
	/** Origin of the api, or '' for the page's own origin. */
	apiBase: () => string;
	accessToken: () => string | undefined;
	/** How often the Station's consultations are read. A consultation starting or ending shows within this. */
	pollMs: number;
}

export const defaultConsultationsDeps: ConsultationsDeps = {
	apiBase: () => '',
	accessToken: () => getSession()?.accessToken,
	pollMs: 3000,
};

/** The Station's in-progress consultations, or undefined when the api refused or did not answer. */
async function fetchConsultations(base: string, token: string, stationId: string) {
	try {
		const response = await fetch(`${base}${stationConsultationsPath(stationId)}`, {
			headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		if (!response.ok) return undefined;
		const parsed = z.safeParse(StationConsultations, await response.json());
		return parsed.success && parsed.data.stationId === stationId ? parsed.data.consultations : undefined;
	} catch {
		return undefined;
	}
}

export function createConsultationsSaga(deps: ConsultationsDeps = defaultConsultationsDeps) {
	function* poll(stationId: string) {
		while (true) {
			const token = deps.accessToken();
			if (!token) return;
			const rows: Awaited<ReturnType<typeof fetchConsultations>> = yield call(
				fetchConsultations,
				deps.apiBase(),
				token,
				stationId,
			);
			yield put(rows ? consultationsLoaded(rows) : consultationsFailed());
			yield delay(deps.pollMs);
		}
	}
	function* watch(action: ReturnType<typeof consultationsWatchRequested>) {
		yield race({ polling: call(poll, action.payload.stationId), stopped: take(consultationsWatchStopped.match) });
	}
	return function* consultationsSaga() {
		yield takeLatest((action: Action) => consultationsWatchRequested.match(action), watch);
	};
}
