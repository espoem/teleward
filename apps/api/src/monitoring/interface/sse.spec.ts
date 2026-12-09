import type pg from 'pg';
import { createExpressApp } from '../../server.js';

// The heartbeat bound is configuration, so it is checked where the server is built, without a database.
const build = (sse: object) =>
	createExpressApp({
		pool: {} as pg.Pool,
		accessTokens: async () => ({ scopes: new Set(), stations: new Set() }),
		sse,
	});

describe('SSE options', () => {
	it('accepts the default and a faster heartbeat', () => {
		expect(() => build({})).not.toThrow();
		expect(() => build({ heartbeatMs: 10 })).not.toThrow();
		expect(() => build({ heartbeatMs: 15_000 })).not.toThrow();
	});

	// The ALB closes a connection idle for 60 s; a heartbeat above 15 s leaves too little margin.
	it.each([[15_001], [60_000], [0], [-1], [9], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])(
		'refuses a heartbeat of %d ms',
		(heartbeatMs) => {
			expect(() => build({ heartbeatMs })).toThrow(/./);
		},
	);
});
