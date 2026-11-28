import { createDomainEvent } from '@teleward/domain';
import { appendToOutbox, type MinimalTransaction } from './outbox.js';
import { outbox } from './schema.js';

describe('appendToOutbox', () => {
	it('requires aggregateType and aggregateId and derives source from aggregateType', async () => {
		const insertedValues: Array<typeof outbox.$inferInsert> = [];
		const fakeTx: MinimalTransaction = {
			insert: () => ({
				values: async (vals) => {
					insertedValues.push(vals);
				},
			}),
		};

		const event = createDomainEvent('clinical.patient_admitted', { name: 'Alice' });

		await appendToOutbox(fakeTx, event, {
			aggregateType: 'patient',
			aggregateId: 'patient-123',
		});

		expect(insertedValues).toHaveLength(1);
		const inserted = insertedValues[0]!;
		expect(inserted.aggregateType).toBe('patient');
		expect(inserted.aggregateId).toBe('patient-123');
		expect(inserted.payload).toMatchObject({
			source: '/teleward/patient',
		});
	});

	it('allows two events of one aggregate to share aggregate_id', async () => {
		const insertedValues: Array<typeof outbox.$inferInsert> = [];
		const fakeTx: MinimalTransaction = {
			insert: () => ({
				values: async (vals) => {
					insertedValues.push(vals);
				},
			}),
		};

		const event1 = createDomainEvent('clinical.patient_admitted', { name: 'Alice' });
		const event2 = createDomainEvent('clinical.patient_transferred', { toBed: 'bed-2' });

		const aggregateId = 'shared-patient-id';

		await appendToOutbox(fakeTx, event1, {
			aggregateType: 'patient',
			aggregateId,
		});

		await appendToOutbox(fakeTx, event2, {
			aggregateType: 'patient',
			aggregateId,
		});

		expect(insertedValues).toHaveLength(2);
		expect(insertedValues[0]!.aggregateId).toBe(aggregateId);
		expect(insertedValues[1]!.aggregateId).toBe(aggregateId);
		expect(insertedValues[0]!.id).not.toBe(insertedValues[1]!.id);
	});
});
