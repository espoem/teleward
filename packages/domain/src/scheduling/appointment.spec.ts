import {
	APPOINTMENT_STATUSES,
	APPOINTMENT_TRANSITIONS,
	assertTransition,
	canTransition,
	holdsSlot,
	IllegalTransitionError,
	type AppointmentStatus,
} from './appointment.js';

// Every one of the 6 x 6 moves, so a status added later without a row here fails loudly. The legal ones are the
// FHIR R4 life cycle of this product; everything else, including a move to the same status, is refused.
const LEGAL: ReadonlyArray<readonly [AppointmentStatus, AppointmentStatus]> = [
	['proposed', 'booked'],
	['proposed', 'cancelled'],
	['booked', 'arrived'],
	['booked', 'cancelled'],
	['booked', 'noshow'],
	['arrived', 'fulfilled'],
	['arrived', 'cancelled'],
];
const isLegal = (from: AppointmentStatus, to: AppointmentStatus) =>
	LEGAL.some(([legalFrom, legalTo]) => legalFrom === from && legalTo === to);

const ALL_MOVES = APPOINTMENT_STATUSES.flatMap((from) =>
	APPOINTMENT_STATUSES.map((to) => [from, to, isLegal(from, to)] as const),
);

describe('the Appointment transition table', () => {
	it('covers all 36 moves', () => {
		expect(ALL_MOVES).toHaveLength(36);
		expect(ALL_MOVES.filter(([, , legal]) => legal)).toHaveLength(LEGAL.length);
	});

	it.each(ALL_MOVES)('%s -> %s is legal: %s', (from, to, legal) => {
		expect(canTransition(from, to)).toBe(legal);
		const attempt = () => assertTransition(from, to);
		expect(attempt).toSatisfy((run: () => void) => {
			try {
				run();
				return legal;
			} catch (error) {
				return !legal && error instanceof IllegalTransitionError && error.from === from && error.to === to;
			}
		});
	});

	it('has no way out of the three final statuses', () => {
		for (const status of ['fulfilled', 'cancelled', 'noshow'] as const) {
			expect(APPOINTMENT_TRANSITIONS[status]).toEqual([]);
		}
	});

	it('cannot be changed by a caller', () => {
		expect(Object.isFrozen(APPOINTMENT_TRANSITIONS)).toBe(true);
		expect(Object.isFrozen(APPOINTMENT_TRANSITIONS.booked)).toBe(true);
		expect(() => (APPOINTMENT_TRANSITIONS.booked as AppointmentStatus[]).push('fulfilled')).toThrow(TypeError);
	});

	it('names statuses only in the refusal', () => {
		expect(() => assertTransition('cancelled', 'booked')).toThrow(
			'An Appointment cannot move from cancelled to booked.',
		);
	});
});

describe('which statuses hold a Slot', () => {
	it.each([
		['proposed', true],
		['booked', true],
		['arrived', true],
		['fulfilled', true],
		['cancelled', false],
		['noshow', false],
	] as const)('%s holds the Slot: %s', (status, holds) => {
		expect(holdsSlot(status)).toBe(holds);
	});
});
