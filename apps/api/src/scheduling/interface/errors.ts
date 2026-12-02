import { IllegalTransitionError } from '@teleward/domain';
import type { Response } from 'express';
import { sendOutcome } from '../../interface/http/fhir-outcome.js';
import { sendProblem } from '../../interface/http/problem.js';
import { pgError } from '../../interface/http/pg-error.js';
import {
	AppointmentNotFoundError,
	EncounterConflictError,
	NotPermittedError,
	QueueFullError,
	SlotTakenError,
	UnknownPatientError,
	VersionConflictError,
} from '../application/errors.js';

/** Answers a failure of a use case. `fhir` selects OperationOutcome over problem+json. Returns false for any other error. */
export function sendSchedulingError(res: Response, error: unknown, fhir: boolean): boolean {
	const send = (status: number, detail: string, element?: string, code?: string) => {
		if (fhir) sendOutcome(res, status, detail, element ? [element] : []);
		else sendProblem(res, status, detail, element && code ? [{ field: element, code }] : undefined);
		return true;
	};
	if (error instanceof SlotTakenError) return send(409, 'The Slot is already taken.', 'start', 'slot-taken');
	if (error instanceof AppointmentNotFoundError) return send(404, 'Appointment not found.');
	if (error instanceof UnknownPatientError) return send(403, 'The access token is not linked to a Patient on file.');
	// A fixed public text: the domain's own message names its states and may change with them.
	if (error instanceof IllegalTransitionError) {
		return send(409, 'The Appointment cannot change to that status now.', 'status', 'invalid');
	}
	if (error instanceof EncounterConflictError) return send(409, 'The Appointment already has an Encounter.');
	// Any other unique constraint is a conflict with stored data, never a server fault.
	if (pgError(error)?.code === '23505') return send(409, 'The request conflicts with stored data.');
	if (error instanceof QueueFullError) return send(409, 'The WaitingRoom is full.');
	if (error instanceof VersionConflictError) return send(412, 'If-Match does not match the current version.');
	if (error instanceof NotPermittedError) {
		return send(403, 'The access token may not make this change.', error.element, 'invalid');
	}
	return false;
}
