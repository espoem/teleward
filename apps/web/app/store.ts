import { configureStore } from '@reduxjs/toolkit';
import createSagaMiddleware from 'redux-saga';
import { createStreamSaga, defaultStreamDeps, type StreamDeps } from './stream/stream-saga';
import { streamsReducer } from './stream/stream-slice';

/** The store as production wires it: Redux Toolkit reducers, and redux-saga owning every WebSocket. */
export function createAppStore(streamDeps: StreamDeps = defaultStreamDeps) {
	const sagaMiddleware = createSagaMiddleware();
	const store = configureStore({
		reducer: { streams: streamsReducer },
		middleware: (getDefault) => getDefault().concat(sagaMiddleware),
	});
	const task = sagaMiddleware.run(createStreamSaga(streamDeps));
	return { store, stop: () => task.cancel() };
}

export type AppStore = ReturnType<typeof createAppStore>['store'];
export type RootState = ReturnType<AppStore['getState']>;
