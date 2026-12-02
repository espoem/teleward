import type { Express, Request, RequestHandler, Response } from 'express';
import type pg from 'pg';
import type { AccessTokenVerifier } from '@teleward/identity';
import { StationId } from '@teleward/monitoring-protocol';
import { createDatabase } from '../infrastructure/persistence/database.js';
import { sendProblem } from '../interface/http/problem.js';
import { accessTokenOf } from '../interface/http/compartment.js';
import { requireScope } from '../interface/http/require-scope.js';
import { createStreamHub, type EventLog, type SseOptions, type StreamHub } from '../interface/sse/stream-hub.js';
import { latestSeq, wardEventsAfter } from './ward-events.js';

export type { SseOptions };

/**
 * Server-Sent Events for one Station's Ward events. The framing, replay, heartbeat and reset rules live in the shared
 * stream hub (`interface/sse/stream-hub.ts`); this route adds what is Monitoring's: the path, the scope and the
 * Station membership.
 *
 * - Auth: `Authorization: Bearer` with `user/*.read` and membership of the Station, never a URL token. The rate limiter runs before it (`preAuth`).
 */

export interface WardStreams {
	/** Ends every open stream; clients reconnect with `Last-Event-ID`. Part of graceful shutdown. */
	endAll(): void;
	/** The hub the other contexts serve their streams with, so one cap and one shutdown cover them all. */
	hub: StreamHub;
}

export function registerSseRoutes(
	app: Express,
	pool: pg.Pool,
	accessTokens: AccessTokenVerifier,
	preAuth: readonly RequestHandler[],
	options: SseOptions = {},
): WardStreams {
	const db = createDatabase(pool);
	const hub = createStreamHub(options);
	const log: EventLog = {
		latestSeq: (scope) => latestSeq(db, scope),
		eventsAfter: (scope, after, window) => wardEventsAfter(db, scope, after, window),
	};

	async function handler(req: Request, res: Response): Promise<void> {
		const station = StationId.safeParse(req.params['stationId']);
		if (!station.success) return sendProblem(res, 404);
		// Membership comes from the token's `station-<slug>` groups; no group, no stream.
		if (!accessTokenOf(res).stations.has(station.data)) {
			return sendProblem(res, 403, 'The access token grants no access to this Station.');
		}
		await hub.serve(req, res, { log, scope: station.data, group: 'ward' });
	}

	app.get('/stations/:stationId/events', ...preAuth, requireScope(accessTokens, 'user/*.read'), handler);
	return { endAll: () => hub.endAll(), hub };
}
