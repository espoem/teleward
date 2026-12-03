/** Failures the use cases report. The interface layer turns each into an HTTP answer; none carries client data. */

export class SlotTakenError extends Error {
	override readonly name = 'SlotTakenError';
	constructor() {
		super('The Slot is already taken.');
	}
}

export class UnknownPatientError extends Error {
	override readonly name = 'UnknownPatientError';
	constructor() {
		super('No such Patient.');
	}
}

/** The Appointment does not exist, or the caller may not know that it does. The two look the same on purpose. */
export class AppointmentNotFoundError extends Error {
	override readonly name = 'AppointmentNotFoundError';
	constructor() {
		super('No such Appointment.');
	}
}

export class QueueFullError extends Error {
	override readonly name = 'QueueFullError';
	constructor() {
		super('The WaitingRoom is full.');
	}
}

/** The caller holds the scope but may not make this change (a patient cannot call a patient, for one). */
export class NotPermittedError extends Error {
	override readonly name = 'NotPermittedError';
	constructor(readonly element?: string) {
		super('Not permitted.');
	}
}

/** `If-Match` named another version than the stored one. */
export class VersionConflictError extends Error {
	override readonly name = 'VersionConflictError';
	constructor() {
		super('The Appointment changed.');
	}
}

/** The Appointment already has an Encounter of another Patient, so calling the patient cannot reuse it. */
export class EncounterConflictError extends Error {
	override readonly name = 'EncounterConflictError';
	constructor() {
		super('The Appointment already has an Encounter of another Patient.');
	}
}

/** An assistant proposal can be applied once; this one already was. */
export class ProposalAlreadyAppliedError extends Error {
	override readonly name = 'ProposalAlreadyAppliedError';
	constructor() {
		super('The proposal was already applied.');
	}
}

/** The assistant proposed against an urgency that is no longer the one in force. */
export class StaleProposalError extends Error {
	override readonly name = 'StaleProposalError';
	constructor() {
		super('The urgency changed since the proposal was made.');
	}
}

/** The clinician dismissed this proposal; it cannot be applied afterwards. */
export class ProposalRevokedError extends Error {
	override readonly name = 'ProposalRevokedError';
	constructor() {
		super('The proposal was dismissed.');
	}
}
