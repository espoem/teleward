import type { Keyset, Provider } from '@teleward/domain';

export interface ListFilters {
	search?: string | undefined;
	specialty?: string | undefined;
	municipality?: string | undefined;
	after?: Keyset | undefined;
	limit: number;
}

export interface ProviderPage {
	items: Provider[];
	/** Providers matching the filters, not the items in this page. */
	total: number;
	/** The position after the last item, or `null` on the last page. */
	next: Keyset | null;
}

export interface IdPage {
	items: { id: string; updatedAt: string }[];
	next: Keyset | null;
}

/** Read side of the Directory read model. */
export interface DirectoryReads {
	list(filters: ListFilters): Promise<ProviderPage>;
	/** Ids and change times in (name, id) order, for the sitemap. */
	listIds(options: { after?: Keyset | undefined; limit: number }): Promise<IdPage>;
	get(id: string): Promise<Provider | null>;
}
