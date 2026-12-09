import { describe, expect, it } from 'vitest';
import { listProviderIds, listProviders } from './browse.js';
import type { DirectoryReads } from './ports.js';

function reads() {
	const asked: { list: number[]; listIds: number[] } = { list: [], listIds: [] };
	const port: DirectoryReads = {
		async list(filters) {
			asked.list.push(filters.limit);
			return { items: [], total: 0, next: null };
		},
		async listIds(options) {
			asked.listIds.push(options.limit);
			return { items: [], next: null };
		},
		async get() {
			return null;
		},
	};
	return { port, asked };
}

describe('listProviders', () => {
	it('applies the search page size policy: default 20, between 1 and 50', async () => {
		const { port, asked } = reads();
		await listProviders(port, {});
		await listProviders(port, { limit: 5 });
		await listProviders(port, { limit: 500 });
		await listProviders(port, { limit: 0 });

		expect(asked.list).toEqual([20, 5, 50, 1]);
	});

	it('passes the filters and the position on', async () => {
		let seen: unknown;
		const port: DirectoryReads = {
			...reads().port,
			list: async (filters) => ((seen = filters), { items: [], total: 0, next: null }),
		};
		await listProviders(port, { search: 'novak', specialty: 'cardiology', after: { name: 'A', id: '1' } });

		expect(seen).toMatchObject({ search: 'novak', specialty: 'cardiology', after: { name: 'A', id: '1' }, limit: 20 });
	});
});

describe('listProviderIds', () => {
	it('uses the large sitemap pages: default 1000, at most 5000', async () => {
		const { port, asked } = reads();
		await listProviderIds(port, {});
		await listProviderIds(port, { limit: 9000 });

		expect(asked.listIds).toEqual([1000, 5000]);
	});
});
