import { createDomainEvent } from './domain-event.js';

describe('createDomainEvent', () => {
	it('stamps a unique id and the clock time on an immutable event', () => {
		const at = new Date('2026-11-28T10:00:00Z');
		const first = createDomainEvent('monitoring.alert.raised', { bedId: 'B1' }, () => at);
		const second = createDomainEvent('monitoring.alert.raised', { bedId: 'B1' }, () => at);

		expect(first).toMatchObject({ type: 'monitoring.alert.raised', occurredAt: at, data: { bedId: 'B1' } });
		expect(first.id).not.toEqual(second.id);
		expect(Object.isFrozen(first)).toBe(true);
	});
});
