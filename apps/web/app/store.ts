import { configureStore } from '@reduxjs/toolkit';
import createSagaMiddleware from 'redux-saga';
import { all } from 'redux-saga/effects';
import { createMonitoringSaga, defaultMonitoringDeps, type MonitoringDeps } from './monitoring/monitoring-saga';
import { monitoringReducer } from './monitoring/monitoring-slice';
import { createStreamSaga, defaultStreamDeps, type StreamDeps } from './stream/stream-saga';
import { streamsReducer } from './stream/stream-slice';

/** The store as production wires it: Redux Toolkit reducers, and redux-saga owning every WebSocket, SSE stream and call. */
export function createAppStore(
	streamDeps: StreamDeps = defaultStreamDeps,
	monitoringDeps: MonitoringDeps = defaultMonitoringDeps,
) {
	const sagaMiddleware = createSagaMiddleware();
	const store = configureStore({
		reducer: { streams: streamsReducer, monitoring: monitoringReducer },
		middleware: (getDefault) => getDefault().concat(sagaMiddleware),
	});
	const task = sagaMiddleware.run(function* rootSaga() {
		yield all([createStreamSaga(streamDeps)(), createMonitoringSaga(monitoringDeps)()]);
	});
	return { store, stop: () => task.cancel() };
}

export type AppStore = ReturnType<typeof createAppStore>['store'];
export type RootState = ReturnType<AppStore['getState']>;
