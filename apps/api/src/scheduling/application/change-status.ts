import { assertTransition, type AppointmentStatus } from '@teleward/domain';
import type { Actor } from './actor.js';
import { mayRead, mayWorkStation } from './actor.js';
import { AppointmentNotFoundError, NotPermittedError, VersionConflictError } from './errors.js';
import type { AppointmentRecord, SchedulingStore } from './ports.js';

/** The versions an `If-Match` named, or any version for `*`. */
export type VersionMatch =
	| { readonly kind: 'any' }
	| { readonly kind: 'versions'; readonly versions: readonly number[] };

export interface ChangeStatusInput {
	actor: Actor;
	appointmentId: string;
	to: AppointmentStatus;
	match: VersionMatch;
	/** A clinician may set the triage urgency in the same update. */
	triageUrgency?: number;
	now: Date;
}

/**
 * Who may make which move, on top of the transition table of the domain:
 * - a patient cancels their own Appointment, nothing else;
 * - a clinician of the Station confirms (booked), checks in (arrived), cancels or marks a no-show;
 * - nobody moves an Appointment to `fulfilled` here: that is "call next", which also opens the Encounter.
 */
function assertMayMove(actor: Actor, to: AppointmentStatus): void {
	if (to === 'fulfilled') throw new NotPermittedError('status');
	if (actor.kind === 'patient' && to !== 'cancelled') throw new NotPermittedError('status');
}

/**
 * Changes the status of an Appointment (the FHIR update). The row is locked, so `If-Match` is compared with the
 * stored version without a race. A move into or out of the WaitingRoom appends the events its clients wait for, in
 * the same transaction.
 */
export function changeStatus(store: SchedulingStore, input: ChangeStatusInput): Promise<AppointmentRecord> {
	return store.transaction(async (tx) => {
		const found = await tx.lockAppointment(input.appointmentId);
		// A caller outside the compartment learns nothing: the answer is the one for an Appointment that is not there.
		if (!found || !mayRead(input.actor, found)) throw new AppointmentNotFoundError();
		if (input.actor.kind === 'clinician' && !mayWorkStation(input.actor, found.stationId)) {
			throw new AppointmentNotFoundError();
		}
		if (input.match.kind === 'versions' && !input.match.versions.includes(found.version)) {
			throw new VersionConflictError();
		}
		const statusChanges = input.to !== found.status;
		const urgencyChanges = input.triageUrgency !== undefined && input.triageUrgency !== found.triageUrgency;
		// Nothing changes: the stored resource is the answer and the version stays.
		if (!statusChanges && !urgencyChanges) return found;
		if (statusChanges) {
			assertMayMove(input.actor, input.to);
			assertTransition(found.status, input.to);
		}
		if (urgencyChanges && input.actor.kind !== 'clinician') throw new NotPermittedError('priority');
		const updated = await tx.patchAppointment(found.id, {
			status: input.to,
			...(urgencyChanges ? { triageUrgency: input.triageUrgency! } : {}),
			...(input.to === 'arrived' && statusChanges ? { arrivedAt: input.now } : {}),
		});
		// The WaitingRoom is the Station's arrived Appointments: a move into it, out of it, or a change of urgency inside
		// it changes the queue its clients watch.
		const waitedBefore = found.status === 'arrived';
		const waitsAfter = updated.status === 'arrived';
		if (waitedBefore && !waitsAfter) await tx.publishLeft(found.stationId, found.id);
		if (waitedBefore || waitsAfter) await tx.publishQueue(found.stationId);
		return updated;
	});
}
