import * as z from 'zod/mini';
import { directoryEnv } from './env.server';
import {
	DirectoryPageSchema,
	DirectoryProviderSchema,
	IdPageSchema,
	type DirectoryPage,
	type DirectoryProvider,
	type IdPage,
} from './types';

const TIMEOUT_MS = 5000;

export interface ListQuery {
	search?: string;
	specialty?: string;
	municipality?: string;
	after?: string;
	limit?: number;
}

async function getJson<T>(path: string, params: Record<string, string | undefined>, schema: z.ZodMiniType<T>) {
	const url = new URL(path, directoryEnv.apiUrl);
	for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
	let response: Response;
	try {
		response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' } });
	} catch {
		throw new Response(null, { status: 503, statusText: 'Directory unavailable' });
	}
	if (response.status === 404) throw new Response(null, { status: 404, statusText: 'Not Found' });
	if (response.status === 400) throw new Response(null, { status: 400, statusText: 'Bad Request' });
	if (!response.ok) throw new Response(null, { status: 503, statusText: 'Directory unavailable' });
	const parsed = z.safeParse(schema, await response.json());
	if (!parsed.success) throw new Response(null, { status: 503, statusText: 'Directory unavailable' });
	return parsed.data;
}

export const fetchProviders = (query: ListQuery): Promise<DirectoryPage> =>
	getJson(
		'/directory/providers',
		{ ...query, limit: query.limit === undefined ? undefined : String(query.limit) },
		DirectoryPageSchema,
	);

export const fetchProvider = (id: string): Promise<DirectoryProvider> =>
	getJson(`/directory/providers/${encodeURIComponent(id)}`, {}, DirectoryProviderSchema);

export const fetchSitemapIds = (after?: string): Promise<IdPage> =>
	getJson('/directory/sitemap', { after, limit: '5000' }, IdPageSchema);
