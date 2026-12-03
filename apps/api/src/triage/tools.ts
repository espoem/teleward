import { toolDefinition, type JSONSchema } from '@tanstack/ai';
import * as z from 'zod/mini';
import type { TriageUrgency } from '@teleward/domain';
import {
	ASSIGN_URGENCY_TOOL,
	AssignUrgencyInput,
	RECENT_OBSERVATIONS_TOOL,
	RecentObservationsInput,
	toolJsonSchema,
} from '@teleward/scheduling-protocol';
import { mayWorkStation, type Actor } from '../scheduling/application/actor.js';
import { assignUrgency } from '../scheduling/application/assign-urgency.js';
import {
	AppointmentNotFoundError,
	NotPermittedError,
	ProposalAlreadyAppliedError,
	ProposalRevokedError,
	StaleProposalError,
} from '../scheduling/application/errors.js';
import type { AppointmentRecord, SchedulingStore } from '../scheduling/application/ports.js';
import type { ObservationRow } from '../infrastructure/persistence/clinical-store.js';
import type { ProposalSigner } from './proposal.js';

const DEFAULT_OBSERVATIONS = 5;
/** Longest value or code text handed to the model: Observations carry clinician and device text. */
const MAX_TEXT = 200;

/** The refusal texts are fixed codes: a tool result goes back to the model, and nothing of the request is echoed. */
export type ToolRefusal = 'invalid-input' | 'not-in-focus' | 'not-available' | 'not-proposed' | 'stale';

export type AssignUrgencyResult =
	| { status: 'applied'; appointmentId: string; urgency: TriageUrgency }
	| { status: 'refused'; reason: ToolRefusal };

export type RecentObservationsResult =
	| {
			status: 'ok';
			observations: { code: string; value: string; unit: string | null; effectiveAt: string }[];
	  }
	| { status: 'refused'; reason: ToolRefusal };

/**
 * The one case a conversation is about. The server loads it from the route's Appointment id after checking the
 * caller's Station; no tool argument can move a call to another Appointment or Patient, however the model was
 * persuaded to try (an Appointment reason that tells it to is only data).
 */
export interface TriageFocus {
	actor: Actor;
	/** The clinician's `sub`, the one the proposals are made for. */
	subject: string;
	appointment: AppointmentRecord;
	/** The proposal token the client sent with Apply (`X-Triage-Proposal`); absent when it sent none. */
	proposalToken: string | undefined;
}

export interface TriageToolPorts {
	scheduling: SchedulingStore;
	proposals: ProposalSigner;
	now(): Date;
	recentObservations(patientId: string, limit: number): Promise<ObservationRow[]>;
}

const clip = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text);

const assignUrgencyDefinition = toolDefinition({
	name: ASSIGN_URGENCY_TOOL,
	description:
		'Propose the triage urgency of the Appointment in focus, from 1 (most urgent) to 5 (least urgent), with a short rationale. ' +
		'The clinician confirms before it is written. Use the appointmentId from the case data.',
	inputSchema: toolJsonSchema(AssignUrgencyInput) as JSONSchema,
	needsApproval: true,
});

const recentObservationsDefinition = toolDefinition({
	name: RECENT_OBSERVATIONS_TOOL,
	description:
		'Read the most recent Observations (vital signs and measurements) of the Patient in focus, newest first. Use the patientId from the case data.',
	inputSchema: toolJsonSchema(RecentObservationsInput) as JSONSchema,
});

/**
 * The assistant's two server tools, bound to one case. `assignUrgency` waits for the clinician's approval (the
 * TanStack AI approval interrupt) and, once approved, writes only what the server itself proposed: the call must match
 * the signed proposal token the client sends back, and the token works once. The write goes through the Scheduling
 * use case, which records the audit row and republishes the WaitingRoom. `recentObservations` reads only the Patient of the case.
 */
export function createTriageTools(focus: TriageFocus, ports: TriageToolPorts) {
	const inFocus = (appointmentId: string, patientId?: string): boolean =>
		mayWorkStation(focus.actor, focus.appointment.stationId) &&
		appointmentId === focus.appointment.id &&
		(patientId === undefined || patientId === focus.appointment.patientId);

	const assign = assignUrgencyDefinition.server(async (raw: unknown): Promise<AssignUrgencyResult> => {
		const input = z.safeParse(AssignUrgencyInput, raw);
		if (!input.success) return { status: 'refused', reason: 'invalid-input' };
		const appointmentId = input.data.appointmentId.toLowerCase();
		if (!inFocus(appointmentId)) return { status: 'refused', reason: 'not-in-focus' };
		// The client resumes with a history it can edit: only a call the server signed is written.
		const proposal = await ports.proposals.verify(
			focus.proposalToken,
			{
				appointmentId,
				urgency: input.data.urgency,
				rationale: input.data.rationale,
				subject: focus.subject,
			},
			ports.now(),
		);
		if (!proposal) return { status: 'refused', reason: 'not-proposed' };
		try {
			const updated = await assignUrgency(ports.scheduling, {
				actor: focus.actor,
				appointmentId,
				urgency: input.data.urgency as TriageUrgency,
				proposal: {
					id: proposal.id,
					rationale: input.data.rationale,
					model: proposal.model,
					approvedBy: focus.subject,
					urgencyWhenProposed: proposal.current,
				},
			});
			return { status: 'applied', appointmentId: updated.id, urgency: updated.triageUrgency as TriageUrgency };
		} catch (error) {
			if (error instanceof StaleProposalError) return { status: 'refused', reason: 'stale' };
			if (error instanceof ProposalAlreadyAppliedError || error instanceof ProposalRevokedError)
				return { status: 'refused', reason: 'not-proposed' };
			if (error instanceof AppointmentNotFoundError || error instanceof NotPermittedError) {
				return { status: 'refused', reason: 'not-available' };
			}
			throw error;
		}
	});

	const observations = recentObservationsDefinition.server(async (raw: unknown): Promise<RecentObservationsResult> => {
		const input = z.safeParse(RecentObservationsInput, raw);
		if (!input.success) return { status: 'refused', reason: 'invalid-input' };
		if (!inFocus(focus.appointment.id, input.data.patientId.toLowerCase())) {
			return { status: 'refused', reason: 'not-in-focus' };
		}
		const rows = await ports.recentObservations(focus.appointment.patientId, input.data.limit ?? DEFAULT_OBSERVATIONS);
		return {
			status: 'ok',
			observations: rows.map((row) => ({
				code: clip(row.code),
				value: clip(row.value),
				unit: row.unit === null ? null : clip(row.unit),
				effectiveAt: row.effectiveAt.toISOString(),
			})),
		};
	});

	return [assign, observations] as const;
}
