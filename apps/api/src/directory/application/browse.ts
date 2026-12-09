import { pageSizeOf, PROVIDER_PAGE_SIZE, SITEMAP_PAGE_SIZE, type Keyset, type Provider } from '@teleward/domain';
import type { DirectoryReads, IdPage, ProviderPage } from './ports.js';

export interface ProviderQuery {
	search?: string | undefined;
	specialty?: string | undefined;
	municipality?: string | undefined;
	after?: Keyset | undefined;
	/** The page size asked for; the policy's default and maximum apply. */
	limit?: number | undefined;
}

/** One page of the public search. */
export function listProviders(reads: DirectoryReads, query: ProviderQuery): Promise<ProviderPage> {
	return reads.list({ ...query, limit: pageSizeOf(query.limit, PROVIDER_PAGE_SIZE) });
}

/** One page of ids and change times, in large pages: the sitemap walks every provider without paging full records. */
export function listProviderIds(
	reads: DirectoryReads,
	query: { after?: Keyset | undefined; limit?: number | undefined },
): Promise<IdPage> {
	return reads.listIds({ after: query.after, limit: pageSizeOf(query.limit, SITEMAP_PAGE_SIZE) });
}

export const getProvider = (reads: DirectoryReads, id: string): Promise<Provider | null> => reads.get(id);
