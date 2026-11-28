import { createDomainEvent, type JsonValue } from './domain-event.js';

describe('createDomainEvent', () => {
	const at = new Date('2026-11-28T10:00:00Z');

	it('stamps a unique id and the clock time', () => {
		const first = createDomainEvent('monitoring.alert.raised', { bedId: 'B1' }, () => at);
		const second = createDomainEvent('monitoring.alert.raised', { bedId: 'B1' }, () => at);

		expect(first).toEqual({
			id: expect.any(String),
			type: 'monitoring.alert.raised',
			occurredAt: '2026-11-28T10:00:00.000Z',
			data: { bedId: 'B1' },
		});
		expect(first.id).not.toEqual(second.id);
	});

	it('cannot be changed after it was raised, through the event or the caller’s data', () => {
		const data = { bedId: 'B1', vitals: { heartRate: 80 } };
		const event = createDomainEvent('monitoring.alert.raised', data, () => at);

		data.vitals.heartRate = 200;
		at.setFullYear(2000);
		expect(event.data.vitals.heartRate).toBe(80);
		expect(event.occurredAt).toBe('2026-11-28T10:00:00.000Z');
		expect(() => {
			(event.data.vitals as { heartRate: number }).heartRate = 1;
		}).toThrow(TypeError);
	});
});

describe('JsonValue', () => {
	it('admits plain data and keeps out values that freezing cannot make immutable', () => {
		expectTypeOf<{ bedId: string; vitals: { heartRate: number }[] }>().toExtend<JsonValue>();
		expectTypeOf<{ at: Date }>().not.toExtend<JsonValue>();
		expectTypeOf<{ raw: Uint8Array }>().not.toExtend<JsonValue>();
		expectTypeOf<{ seen: Set<string> }>().not.toExtend<JsonValue>();
	});
});
