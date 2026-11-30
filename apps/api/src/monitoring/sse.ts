import type { Express, Request, RequestHandler, Response } from 'express';
import { and, asc, gt, sql } from 'drizzle-orm';
import type pg from 'pg';
import * as z from 'zod/mini';
import type { AccessTokenVerifier } from '../infrastructure/identity/access-token.js';
import { requireScope } from '../interface/http/require-scope.js';
import { READ_SCOPES } from '../interface/http/compartment.js';
import { createDatabase } from '../infrastructure/persistence/database.js';
import { monitoringWardEvents } from '../infrastructure/persistence/schema.js';
import { addClient, removeClient } from './broadcaster.js';

const REPLAY_LIMIT = 1000;
const HEARTBEAT_MS = 15_000;

const QuerySchema = z.object({
	stationId: z.optional(z.string().check(z.minLength(1), z.maxLength(128))),
	lastEventId: z.optional(z.string()),
});

function parseLastEventId(raw: string | undefined): number | null {
	if (!raw) return null;
	const n = Number(raw);
	return Number.isInteger(n) && n >= 0 ? n : null;
}

export function registerSseRoutes(
	app: Express,
	pool: pg.Pool,
	accessTokens: AccessTokenVerifier,
	preAuth: readonly RequestHandler[],
): void {
	const db = createDatabase(pool);

	const handler = async (req: Request, res: Response): Promise<void> => {
		const parsed = QuerySchema.safeParse(req.query);
		const stationId = parsed.success ? (parsed.data.stationId ?? null) : null;
		const lastEventIdQuery = parsed.success ? parsed.data.lastEventId : undefined;

		const lastId = parseLastEventId(req.get('last-event-id') ?? lastEventIdQuery);

		res.status(200);
		res.set({
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
		});
		res.flushHeaders();

		const client = addClient(stationId, res);

		// Bounded replay window.
		try {
			const conditions = [];
			if (stationId) conditions.push(sql`${monitoringWardEvents.stationId} = ${stationId}`);
			if (lastId !== null) conditions.push(gt(monitoringWardEvents.seq, lastId));
			const rows = await db
				.select()
				.from(monitoringWardEvents)
				.where(conditions.length ? and(...conditions) : undefined)
				.orderBy(asc(monitoringWardEvents.seq))
				.limit(REPLAY_LIMIT);
			for (const row of rows) {
				res.write(`id: ${row.seq}\nevent: ${row.eventType}\ndata: ${JSON.stringify(row.payload)}\n\n`);
			}
		} catch {
			// Replay failure must not kill the stream.
		}

		const heartbeat = setInterval(() => {
			try {
				res.write(`: heartbeat\n\n`);
			} catch {
				clearInterval(heartbeat);
			}
		}, HEARTBEAT_MS);

		const cleanup = () => {
			clearInterval(heartbeat);
			removeClient(client);
		};
		req.on('close', cleanup);
		res.on('close', cleanup);
	};

	app.get(
		['/sse', '/events', '/stream', '/api/sse'],
		...preAuth,
		requireScope(accessTokens, READ_SCOPES),
		handler as RequestHandler,
	);
}
