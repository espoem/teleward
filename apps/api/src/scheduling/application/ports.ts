import type { AppointmentStatus } from '@teleward/domain';
import type { CalledPayload, QueueEntry } from '@teleward/scheduling-protocol';

// The application layer states what it needs from storage; the infrastructure layer implements it with Drizzle. The
// types here carry no framework: dates are `Date`, ids are strings.

export interface AppointmentRecord {
	id: string;
	patientId: string;
	stationId: string;
	start: Date;
	reason: string;
	status: AppointmentStatus;
	triageUrgency: number;
	arrivedAt: Date | null;
	calledBy: string | null;
	calledAt: Date | null;
	version: number;
	createdAt: Date;
	updatedAt: Date;
}

export interface NewAppointment {
	patientId: string;
	stationId: string;
	start: Date;
	reason: string;
	status: 'proposed' | 'booked';
}

/** The fields a status change may write. Everything else about an Appointment is fixed once it is booked. */
export interface AppointmentPatch {
	status: AppointmentStatus;
	triageUrgency?: number;
	arrivedAt?: Date | null;
	calledBy?: string;
	calledAt?: Date;
}

/** One urgency applied from an assistant proposal: who, when (the database clock), from what to what, and why. */
export interface UrgencyAudit {
	proposalId: string;
	appointmentId: string;
	actor: string;
	oldUrgency: number;
	newUrgency: number;
	rationale: string;
	model: string;
}

export interface OpenedEncounter {
	id: string;
}

/** What one transaction may do. Every method runs inside that transaction. */
export interface SchedulingTx {
	/** Inserts a booked or proposed Appointment. Rejects with `SlotTakenError` or `UnknownPatientError`. */
	insertAppointment(input: NewAppointment): Promise<AppointmentRecord>;
	/** Reads and locks one Appointment (`FOR UPDATE`), so two writers of one Appointment queue up. */
	lockAppointment(id: string): Promise<AppointmentRecord | undefined>;
	/**
	 * Locks and returns the head of a Station's WaitingRoom: the arrived Appointment with the lowest urgency number,
	 * then the longest wait. Rows another transaction holds are skipped (`FOR UPDATE SKIP LOCKED`), so two callers
	 * never receive the same patient.
	 */
	claimHeadOfQueue(stationId: string): Promise<AppointmentRecord | undefined>;
	/** Writes the patch and moves the version up by one. The caller holds the row lock. */
	patchAppointment(id: string, patch: AppointmentPatch): Promise<AppointmentRecord>;
	openEncounter(input: {
		patientId: string;
		appointmentId: string;
		reason: string;
		startedAt: Date;
	}): Promise<OpenedEncounter>;
	/** Records an applied assistant proposal. Rejects with `ProposalAlreadyAppliedError` when its id is already there. */
	recordUrgencyAudit(audit: UrgencyAudit): Promise<void>;
	/** Records that the clinician dismissed an assistant proposal, so it can no longer be applied. Idempotent. */
	revokeProposal(proposalId: string): Promise<void>;
	/** Whether the proposal was dismissed. */
	isProposalRevoked(proposalId: string): Promise<boolean>;
	/**
	 * Takes the Station's WaitingRoom sequence lock, reads the queue as it stands, and appends `queue` to the log. The
	 * lock orders concurrent writers of one Station like their commits. Returns the queue and its sequence number.
	 */
	publishQueue(stationId: string): Promise<{ seq: number; queue: QueueEntry[] }>;
	publishCalled(payload: CalledPayload): Promise<number>;
	publishLeft(stationId: string, appointmentId: string): Promise<number>;
	/** Appends a domain event to the outbox in this transaction. */
	raise(event: SchedulingDomainEvent): Promise<void>;
}

/** The facts Scheduling announces. They leave through the outbox, in the transaction that made them true. */
export interface SchedulingDomainEvent {
	type: 'scheduling.appointment.booked' | 'scheduling.patient.called';
	aggregateId: string;
	data: Record<string, string | number>;
}

export interface SchedulingStore {
	transaction<T>(work: (tx: SchedulingTx) => Promise<T>): Promise<T>;
}

/** Reads that need no transaction. */
export interface SchedulingReads {
	findAppointment(id: string): Promise<AppointmentRecord | undefined>;
	/** A Station's WaitingRoom in calling order, and the position of its log. The position is read first. */
	stationQueue(stationId: string): Promise<{ seq: number; queue: QueueEntry[] }>;
	/** The Encounter opened for an Appointment, if any. */
	encounterOf(appointmentId: string): Promise<string | undefined>;
	/** One Encounter that fulfils an Appointment, with who and where it belongs to; undefined for any other Encounter. */
	findConsultation(encounterId: string): Promise<ConsultationRecord | undefined>;
	/** The in-progress Encounters of a Station, oldest first, at most `MAX_QUEUE`. */
	stationConsultations(stationId: string): Promise<ConsultationRecord[]>;
	searchAppointments(query: AppointmentSearch): Promise<{ rows: AppointmentRecord[]; total: number; hasNext: boolean }>;
}

/** An Encounter that fulfils an Appointment: the consultation. */
export interface ConsultationRecord {
	encounterId: string;
	appointmentId: string;
	patientId: string;
	stationId: string;
	status: string;
	startedAt: Date;
}

/** Whose Appointments a caller may see. */
export type Compartment = { kind: 'patient'; patientId: string } | { kind: 'stations'; stations: readonly string[] };

export interface AppointmentSearch {
	compartment: Compartment;
	patientId?: string;
	statuses?: readonly AppointmentStatus[];
	/** Half-open bounds on the Slot start; either may be absent. */
	startFrom?: Date;
	startBefore?: Date;
	size: number;
	after?: string;
}
