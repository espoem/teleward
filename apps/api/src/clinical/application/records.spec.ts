import { ALL_RECORDS, type Compartment, type VersionMatch } from '@teleward/domain';
import { describe, expect, it, vi } from 'vitest';
import type { ClinicalRepository } from './ports.js';
import { recordsOver } from './records.js';

interface Rec {
	id: string;
	version: number;
}
type Repo = ClinicalRepository<Rec, { name: string }, Record<string, never>>;

const any: VersionMatch = { kind: 'any' };

function repository(overrides: Partial<Repo> = {}): Repo {
	return {
		get: async () => undefined,
		exists: async () => false,
		page: async () => ({ items: [], nextCursor: undefined }) as never,
		count: async () => 0,
		insert: async () => ({ id: 'new', version: 1 }),
		update: async () => undefined,
		...overrides,
	};
}

describe('recordsOver', () => {
	it('updates a record the repository matched', async () => {
		const records = recordsOver(repository({ update: async () => ({ id: 'a', version: 2 }) }));
		await expect(records.update('a', { name: 'x' }, any, ALL_RECORDS)).resolves.toEqual({
			outcome: 'updated',
			record: { id: 'a', version: 2 },
		});
	});

	it('tells a stale version from a missing record when the update matched nothing', async () => {
		const held = recordsOver(repository({ exists: async () => true }));
		const gone = recordsOver(repository({ exists: async () => false }));

		await expect(held.update('a', { name: 'x' }, { kind: 'versions', versions: [1] }, ALL_RECORDS)).resolves.toEqual({
			outcome: 'version-mismatch',
		});
		await expect(gone.update('a', { name: 'x' }, any, ALL_RECORDS)).resolves.toEqual({ outcome: 'not-found' });
	});

	it('passes the compartment to every read, so a record outside it is never returned', async () => {
		const get = vi.fn<Repo['get']>(async () => undefined);
		const count = vi.fn<Repo['count']>(async () => 3);
		const records = recordsOver(repository({ get, count }));
		const mine: Compartment = { kind: 'patient', patientId: 'p-1' };

		await records.find('a', mine);
		await expect(records.count({}, mine)).resolves.toBe(3);
		expect(get).toHaveBeenCalledWith('a', mine);
		expect(count).toHaveBeenCalledWith({}, mine);
	});

	it('passes the compartment to update and exists so out-of-compartment PUT returns not-found without oracle', async () => {
		const update = vi.fn<Repo['update']>(async () => undefined);
		const exists = vi.fn<Repo['exists']>(async () => false);
		const records = recordsOver(repository({ update, exists }));
		const mine: Compartment = { kind: 'patient', patientId: 'p-1' };

		await expect(records.update('a', { name: 'x' }, { kind: 'versions', versions: [1] }, mine)).resolves.toEqual({
			outcome: 'not-found',
		});
		expect(update).toHaveBeenCalledWith('a', { name: 'x' }, { kind: 'versions', versions: [1] }, mine);
		expect(exists).toHaveBeenCalledWith('a', mine);
	});

	it('creates through the repository, or through the replacement a record kind with consequences supplies', async () => {
		const plain = recordsOver(repository());
		const replaced = recordsOver(repository(), async () => ({ id: 'replaced', version: 1 }));

		await expect(plain.create({ name: 'x' })).resolves.toEqual({ id: 'new', version: 1 });
		await expect(replaced.create({ name: 'x' })).resolves.toEqual({ id: 'replaced', version: 1 });
	});
});
