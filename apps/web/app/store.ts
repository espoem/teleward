import { configureStore } from '@reduxjs/toolkit';
import createSagaMiddleware from 'redux-saga';
import { all } from 'redux-saga/effects';
import {
	createConsultationsSaga,
	defaultConsultationsDeps,
	type ConsultationsDeps,
} from './consultation/consultations-saga';
import { consultationsReducer } from './consultation/consultations-slice';
import { createWebcamSaga, defaultWebcamDeps, type WebcamDeps } from './consultation/webcam-saga';
import { webcamReducer } from './consultation/webcam-slice';
import { createMonitoringSaga, defaultMonitoringDeps, type MonitoringDeps } from './monitoring/monitoring-saga';
import { monitoringReducer } from './monitoring/monitoring-slice';
import { createSchedulingSaga, defaultSchedulingDeps, type SchedulingDeps } from './scheduling/scheduling-saga';
import { schedulingReducer } from './scheduling/scheduling-slice';
import { createStreamSaga, defaultStreamDeps, type StreamDeps } from './stream/stream-saga';
import { streamsReducer } from './stream/stream-slice';

/** The store as production wires it: Redux Toolkit reducers, and redux-saga owning every WebSocket, SSE stream and call. */
export function createAppStore(
	streamDeps: StreamDeps = defaultStreamDeps,
	monitoringDeps: MonitoringDeps = defaultMonitoringDeps,
	schedulingDeps: SchedulingDeps = defaultSchedulingDeps,
	webcamDeps: WebcamDeps = defaultWebcamDeps,
	consultationsDeps: ConsultationsDeps = defaultConsultationsDeps,
) {
	const sagaMiddleware = createSagaMiddleware();
	const store = configureStore({
		reducer: {
			streams: streamsReducer,
			monitoring: monitoringReducer,
			scheduling: schedulingReducer,
			webcam: webcamReducer,
			consultations: consultationsReducer,
		},
		middleware: (getDefault) => getDefault().concat(sagaMiddleware),
	});
	const task = sagaMiddleware.run(function* rootSaga() {
		yield all([
			createStreamSaga(streamDeps)(),
			createMonitoringSaga(monitoringDeps)(),
			createSchedulingSaga(schedulingDeps)(),
			createWebcamSaga(webcamDeps)(),
			createConsultationsSaga(consultationsDeps)(),
		]);
	});
	return { store, stop: () => task.cancel() };
}

export type AppStore = ReturnType<typeof createAppStore>['store'];
export type RootState = ReturnType<AppStore['getState']>;
