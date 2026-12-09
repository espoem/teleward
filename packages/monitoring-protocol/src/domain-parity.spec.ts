import { SEVERITIES as DOMAIN_SEVERITIES, WARD_EVENT_TYPES as DOMAIN_WARD_EVENT_TYPES } from '@teleward/domain';
import { SEVERITIES, WARD_EVENT_TYPES } from './protocol.js';

// The protocol package is bundled for the Lambdas without the domain package, so it keeps its own copy of the two
// lists. This test fails when the wire contract and the domain disagree.
describe('the wire contract and the domain agree', () => {
	it('on the Severity scale', () => {
		expect([...SEVERITIES]).toEqual([...DOMAIN_SEVERITIES]);
	});

	it('on the Ward event types', () => {
		expect([...WARD_EVENT_TYPES]).toEqual([...DOMAIN_WARD_EVENT_TYPES]);
	});
});
