import type { TriageUrgency } from '@teleward/domain';
import { mayWorkStation, type Actor } from './actor.js';
import { AppointmentNotFoundError, NotPermittedError, ProposalRevokedError, StaleProposalError } from './errors.js';
import type { AppointmentRecord, SchedulingStore } from './ports.js';

export interface AssignUrgencyInput {
	actor: Actor;
	appointmentId: string;
	urgency: TriageUrgency;
	/** The assistant proposal being applied. It is recorded with the change and can be applied once. */
	proposal: { id: string; rationale: string; model: string; approvedBy: string; urgencyWhenProposed: number };
}

/** An Appointment that is still to be seen: booked, or waiting in the WaitingRoom. */
const OPEN_STATUSES: readonly AppointmentRecord['status'][] = ['booked', 'arrived'];

/**
 * A clinician sets the triage urgency of an Appointment of their Station (the AI triage assistant's write, ADR 0014).
 * The row is locked, only the urgency changes, and when the Appointment waits in the WaitingRoom the queue is
 * republished in the same transaction, so every open WaitingRoom stream shows the new order at once. An Appointment
 * of another Station looks like one that does not exist. An audit row (who, from what to what, why, which model) is
 * written in the same transaction; its key is the proposal id, so a proposal is applied once and a replay is refused
 * with `ProposalAlreadyAppliedError`; one the clinician dismissed gets `ProposalRevokedError`, and one made against an
 * urgency that has since changed gets `StaleProposalError`.
 */
export function assignUrgency(store: SchedulingStore, input: AssignUrgencyInput): Promise<AppointmentRecord> {
	return store.transaction(async (tx) => {
		const found = await tx.lockAppointment(input.appointmentId);
		if (!found || !mayWorkStation(input.actor, found.stationId)) throw new AppointmentNotFoundError();
		if (!OPEN_STATUSES.includes(found.status)) throw new NotPermittedError('triageUrgency');
		// The proposal was made against an urgency; if somebody changed it since, the clinician decides again.
		if (found.triageUrgency !== input.proposal.urgencyWhenProposed) throw new StaleProposalError();
		if (await tx.isProposalRevoked(input.proposal.id)) throw new ProposalRevokedError();
		await tx.recordUrgencyAudit({
			proposalId: input.proposal.id,
			appointmentId: found.id,
			actor: input.proposal.approvedBy,
			oldUrgency: found.triageUrgency,
			newUrgency: input.urgency,
			rationale: input.proposal.rationale,
			model: input.proposal.model,
		});
		if (found.triageUrgency === input.urgency) return found;
		const updated = await tx.patchAppointment(found.id, { status: found.status, triageUrgency: input.urgency });
		if (updated.status === 'arrived') await tx.publishQueue(updated.stationId);
		return updated;
	});
}
