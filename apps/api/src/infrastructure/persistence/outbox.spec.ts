import { createDomainEvent } from '@teleward/domain';
import { appendToOutbox, type MinimalTransaction } from './outbox.js';
import { outbox, outboxAggregateVersions } from './schema.js';

/** Stands in for a transaction: remembers the outbox rows and numbers each aggregate like the counter row does. */
function fakeTransaction() {
	const rows: Array<typeof outbox.$inferInsert> = [];
	const last = new Map<string, number>();
	const tx = {
		insert: (table: unknown) => {
			if (table === outboxAggregateVersions) {
				return {
					values: (values: typeof outboxAggregateVersions.$inferInsert) => ({
						onConflictDoUpdate: () => ({
							returning: async () => {
								const key = `${values.aggregateType}/${values.aggregateId}`;
								const version = (last.get(key) ?? 0) + 1;
								last.set(key, version);
								return [{ version }];
							},
						}),
					}),
				};
			}
			return {
				values: async (values: typeof outbox.$inferInsert) => {
					rows.push(values);
				},
			};
		},
	} as unknown as MinimalTransaction;
	return { tx, rows };
}

describe('appendToOutbox', () => {
	it('requires aggregateType and aggregateId and derives source from aggregateType', async () => {
		const { tx, rows } = fakeTransaction();
		const event = createDomainEvent('clinical.patient_admitted', { name: 'Alice' });

		await appendToOutbox(tx, event, { aggregateType: 'patient', aggregateId: 'patient-123' });

		expect(rows).toHaveLength(1);
		const inserted = rows[0]!;
		expect(inserted.aggregateType).toBe('patient');
		expect(inserted.aggregateId).toBe('patient-123');
		expect(inserted.payload).toMatchObject({ source: '/teleward/patient' });
	});

	it('numbers the events of one aggregate 1, 2, 3 and carries the number in the CloudEvent', async () => {
		const { tx, rows } = fakeTransaction();
		const aggregateId = 'shared-patient-id';
		for (const event of [
			createDomainEvent('clinical.patient_admitted', { name: 'Alice' }),
			createDomainEvent('clinical.patient_transferred', { toBed: 'bed-2' }),
			createDomainEvent('clinical.patient_transferred', { toBed: 'bed-3' }),
		]) {
			await appendToOutbox(tx, event, { aggregateType: 'patient', aggregateId });
		}
		await appendToOutbox(tx, createDomainEvent('clinical.patient_admitted', { name: 'Bob' }), {
			aggregateType: 'patient',
			aggregateId: 'another-patient',
		});

		expect(rows.map((row) => row.aggregateVersion)).toEqual([1, 2, 3, 1]);
		expect(rows.map((row) => (row.payload as { aggregateversion: number }).aggregateversion)).toEqual([1, 2, 3, 1]);
		expect(new Set(rows.map((row) => row.id)).size).toBe(4);
	});
});
