import express, { type Request, type Response, type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as z from 'zod/mini';
import type { Keyset } from '@teleward/domain';
import { sendProblem } from '../../interface/http/problem.js';
import { getProvider, listProviderIds, listProviders } from '../application/browse.js';
import type { DirectoryReads } from '../application/ports.js';
import { decodeCursor, encodeCursor } from './cursor.js';

// Filter text: at most 100 characters, no C0, DEL or C1 control characters, and not blank. Empty means "no filter".
const CONTROL_CHARACTER = /\p{Cc}/u; // Unicode control category: C0, DEL and C1
const text = z.string().check(
	z.maxLength(100),
	z.refine((value) => !CONTROL_CHARACTER.test(value)),
	z.refine((value) => value === '' || value.trim() !== ''),
);
// Digits only; the page size policy (default and maximum) is the use case's, not the route's.
const pageSize = z.pipe(z.string().check(z.regex(/^[0-9]{1,4}$/)), z.transform(Number));
const cursor = z.string().check(z.maxLength(1000), z.regex(/^[A-Za-z0-9_-]+$/));

const ListQuery = z.object({
	search: z.optional(text),
	specialty: z.optional(text),
	municipality: z.optional(text),
	limit: z.optional(pageSize),
	after: z.optional(cursor),
});
const SitemapQuery = z.object({
	limit: z.optional(pageSize),
	after: z.optional(cursor),
});
const ProviderId = z.uuid();

const cursorOf = (next: Keyset | null): string | null => (next ? encodeCursor(next) : null);

export interface DirectoryRoutesOptions {
	reads: DirectoryReads;
	/** Requests per client per minute on every /directory route. */
	rateLimitPerMinute: number;
}

/**
 * Public Directory read API. Every route sits behind one in-memory limiter (the edge limit is added at
 * deploy, ticket 17) and validates its input before it touches the database.
 */
export function createDirectoryRouter({ reads, rateLimitPerMinute }: DirectoryRoutesOptions): Router {
	const router = express.Router();
	router.use(
		rateLimit({
			windowMs: 60_000,
			limit: rateLimitPerMinute,
			standardHeaders: 'draft-8',
			legacyHeaders: false,
			handler: (_req, res) => sendProblem(res, 429, 'Too many requests. Retry after the RateLimit reset time.'),
		}),
	);

	router.get('/providers', async (req: Request, res: Response) => {
		const query = z.safeParse(ListQuery, req.query);
		if (!query.success) return sendProblem(res, 400, 'Invalid query parameters.');
		const after = query.data.after === undefined ? undefined : decodeCursor(query.data.after);
		if (after === null) return sendProblem(res, 400, 'Invalid cursor.');
		try {
			const { items, total, next } = await listProviders(reads, { ...query.data, after });
			res.status(200).json({ items, total, nextCursor: cursorOf(next) });
		} catch {
			sendProblem(res, 500, 'Failed to load the directory.');
		}
	});

	// Ids and change times only, in large pages: the sitemap walks every provider without paging full records.
	router.get('/sitemap', async (req: Request, res: Response) => {
		const query = z.safeParse(SitemapQuery, req.query);
		if (!query.success) return sendProblem(res, 400, 'Invalid query parameters.');
		const after = query.data.after === undefined ? undefined : decodeCursor(query.data.after);
		if (after === null) return sendProblem(res, 400, 'Invalid cursor.');
		try {
			const { items, next } = await listProviderIds(reads, { after, limit: query.data.limit });
			res.status(200).json({ items, nextCursor: cursorOf(next) });
		} catch {
			sendProblem(res, 500, 'Failed to load the directory.');
		}
	});

	router.get('/providers/:id', async (req: Request, res: Response) => {
		const id = z.safeParse(ProviderId, req.params.id);
		if (!id.success) return sendProblem(res, 404, 'Provider not found.');
		try {
			const provider = await getProvider(reads, id.data);
			if (!provider) return sendProblem(res, 404, 'Provider not found.');
			res.status(200).json(provider);
		} catch {
			sendProblem(res, 500, 'Failed to load the provider.');
		}
	});

	return router;
}
