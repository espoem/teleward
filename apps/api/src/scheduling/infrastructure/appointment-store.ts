import { and, asc, count, desc, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { createDomainEvent, orderWaitingRoom, type AppointmentStatus, type TriageUrgency } from '@teleward/domain';
import { MAX_QUEUE, type QueueEntry } from '@teleward/scheduling-protocol';
import { appendToOutbox } from '../../infrastructure/persistence/outbox.js';
import type { Database } from '../../infrastructure/persistence/database.js';
import {
	appointments,
	clinicalEncounters,
	clinicalPatients,
	triageProposalRevocations,
	triageUrgencyAudit,
} from '../../infrastructure/persistence/schema.js';
import { pgError } from '../../interface/http/pg-error.js';
import {
	EncounterConflictError,
	ProposalAlreadyAppliedError,
	QueueFullError,
	SlotTakenError,
	UnknownPatientError,
} from '../application/errors.js';
import type {
	AppointmentRecord,
	AppointmentSearch,
	SchedulingReads,
	SchedulingStore,
	SchedulingTx,
} from '../application/ports.js';
import { insertWaitingRoomEvent, latestWaitingRoomSeq, nextWaitingRoomSeq, type Executor } from './waiting-room-log.js';

type AppointmentRow = typeof appointments.$inferSelect;

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

function toRecord(row: AppointmentRow): AppointmentRecord {
	return {
		id: row.id,
		patientId: row.patientId,
		stationId: row.stationId,
		start: row.scheduledAt,
		reason: row.reason,
		// The CHECK constraint on `status` keeps the column inside the domain's statuses.
		status: row.status as AppointmentStatus,
		triageUrgency: row.triageUrgency,
		arrivedAt: row.arrivedAt,
		calledBy: row.calledBy,
		calledAt: row.calledAt,
		version: row.version,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

/** Encounters that fulfil an Appointment, with the Appointment's Station: the consultation read model. */
const consultationRows = (db: Pick<Database, 'select'>) =>
	db
		.select({
			encounterId: clinicalEncounters.id,
			appointmentId: appointments.id,
			patientId: clinicalEncounters.patientId,
			stationId: appointments.stationId,
			status: clinicalEncounters.status,
			startedAt: sql<Date>`coalesce(${clinicalEncounters.startedAt}, ${clinicalEncounters.createdAt})`.mapWith(
				clinicalEncounters.createdAt,
			),
		})
		.from(clinicalEncounters)
		.innerJoin(appointments, eq(appointments.id, clinicalEncounters.appointmentId));

/** The arrived Appointments of a Station with their Patient's name, in calling order. At most one past the bound. */
async function readQueue(db: Executor & Pick<Database, 'select'>, stationId: string): Promise<QueueEntry[]> {
	const rows = await db
		.select({
			appointmentId: appointments.id,
			patientId: appointments.patientId,
			patientName: clinicalPatients.name,
			urgency: appointments.triageUrgency,
			arrivedAt: appointments.arrivedAt,
		})
		.from(appointments)
		.innerJoin(clinicalPatients, eq(clinicalPatients.id, appointments.patientId))
		.where(and(eq(appointments.stationId, stationId), eq(appointments.status, 'arrived')))
		.orderBy(asc(appointments.triageUrgency), asc(appointments.arrivedAt), asc(appointments.id))
		.limit(MAX_QUEUE + 1);
	// The SQL order is the domain order (urgency, wait, id); the domain function is the single definition, so the two
	// are checked against each other by the ordering test.
	return orderWaitingRoom(
		rows.map((row) => ({ ...row, urgency: row.urgency as TriageUrgency, arrivedAt: row.arrivedAt! })),
	).map((row) => ({
		...row,
		arrivedAt: row.arrivedAt.toISOString(),
	}));
}

function transactionOf(tx: Pick<Database, 'select' | 'insert' | 'update' | 'execute'>): SchedulingTx {
	const publish = async (stationId: string, eventType: string, payload: (seq: number) => unknown) => {
		const seq = await nextWaitingRoomSeq(tx, stationId);
		await insertWaitingRoomEvent(tx, stationId, seq, eventType, payload(seq));
		return seq;
	};
	return {
		async insertAppointment(input) {
			try {
				const [row] = await tx
					.insert(appointments)
					.values({
						patientId: input.patientId,
						stationId: input.stationId,
						scheduledAt: input.start,
						reason: input.reason,
						status: input.status,
					})
					.returning();
				return toRecord(row!);
			} catch (error) {
				const failure = pgError(error);
				if (failure?.code === UNIQUE_VIOLATION && failure.constraint === 'scheduling_appointments_slot_uq') {
					throw new SlotTakenError();
				}
				if (failure?.code === FOREIGN_KEY_VIOLATION) throw new UnknownPatientError();
				throw error;
			}
		},
		async lockAppointment(id) {
			const [row] = await tx.select().from(appointments).where(eq(appointments.id, id)).for('update');
			return row ? toRecord(row) : undefined;
		},
		async claimHeadOfQueue(stationId) {
			const [row] = await tx
				.select()
				.from(appointments)
				.where(and(eq(appointments.stationId, stationId), eq(appointments.status, 'arrived')))
				.orderBy(asc(appointments.triageUrgency), asc(appointments.arrivedAt), asc(appointments.id))
				.limit(1)
				.for('update', { skipLocked: true });
			return row ? toRecord(row) : undefined;
		},
		async patchAppointment(id, patch) {
			const [row] = await tx
				.update(appointments)
				.set({
					status: patch.status,
					...(patch.triageUrgency === undefined ? {} : { triageUrgency: patch.triageUrgency }),
					...(patch.arrivedAt === undefined ? {} : { arrivedAt: patch.arrivedAt }),
					...(patch.calledBy === undefined ? {} : { calledBy: patch.calledBy }),
					...(patch.calledAt === undefined ? {} : { calledAt: patch.calledAt }),
					version: sql`${appointments.version} + 1`,
					updatedAt: new Date(),
				})
				.where(eq(appointments.id, id))
				.returning();
			return toRecord(row!);
		},
		async openEncounter(input) {
			const [row] = await tx
				.insert(clinicalEncounters)
				.values({
					patientId: input.patientId,
					appointmentId: input.appointmentId,
					status: 'in-progress',
					// FHIR ActCode VR: a virtual encounter, which a telemedicine consultation is.
					classCode: 'VR',
					startedAt: input.startedAt,
					reason: input.reason,
				})
				// A clinician may have created the Encounter through FHIR first: that one is reused and moves to
				// in-progress. One that belongs to another Patient is never taken over.
				.onConflictDoUpdate({
					target: clinicalEncounters.appointmentId,
					set: { status: 'in-progress' },
					setWhere: eq(clinicalEncounters.patientId, input.patientId),
				})
				.returning({ id: clinicalEncounters.id });
			if (!row) throw new EncounterConflictError();
			return { id: row.id };
		},
		async recordUrgencyAudit(audit) {
			// The proposal id is the key: a second apply of one proposal inserts nothing, and the use case refuses it.
			const inserted = await tx
				.insert(triageUrgencyAudit)
				.values(audit)
				.onConflictDoNothing()
				.returning({ proposalId: triageUrgencyAudit.proposalId });
			if (inserted.length === 0) throw new ProposalAlreadyAppliedError();
		},
		async revokeProposal(proposalId) {
			await tx.insert(triageProposalRevocations).values({ proposalId }).onConflictDoNothing();
		},
		async isProposalRevoked(proposalId) {
			const rows = await tx
				.select({ id: triageProposalRevocations.proposalId })
				.from(triageProposalRevocations)
				.where(eq(triageProposalRevocations.proposalId, proposalId));
			return rows.length > 0;
		},
		async publishQueue(stationId) {
			// Lock first, then read: the queue seen here includes every transaction that took the lock before this one.
			const seq = await nextWaitingRoomSeq(tx, stationId);
			const queue = await readQueue(tx, stationId);
			if (queue.length > MAX_QUEUE) throw new QueueFullError();
			await insertWaitingRoomEvent(tx, stationId, seq, 'queue', { stationId, queue });
			return { seq, queue };
		},
		publishCalled: (payload) => publish(payload.stationId, 'called', () => payload),
		publishLeft: (stationId, appointmentId) => publish(stationId, 'left', () => ({ stationId, appointmentId })),
		async raise(event) {
			await appendToOutbox(tx, createDomainEvent(event.type, event.data), {
				aggregateType: 'scheduling',
				aggregateId: event.aggregateId,
			});
		},
	};
}

export function createSchedulingStore(db: Database): { store: SchedulingStore; reads: SchedulingReads } {
	const store: SchedulingStore = {
		transaction: (work) => db.transaction((tx) => work(transactionOf(tx))),
	};
	const reads: SchedulingReads = {
		async findAppointment(id) {
			const [row] = await db.select().from(appointments).where(eq(appointments.id, id));
			return row ? toRecord(row) : undefined;
		},
		async stationQueue(stationId) {
			const seq = await latestWaitingRoomSeq(db, stationId);
			const queue = await readQueue(db, stationId);
			return { seq, queue: queue.slice(0, MAX_QUEUE) };
		},
		async encounterOf(appointmentId) {
			const [row] = await db
				.select({ id: clinicalEncounters.id })
				.from(clinicalEncounters)
				.where(eq(clinicalEncounters.appointmentId, appointmentId));
			return row?.id;
		},
		async findConsultation(encounterId) {
			const [row] = await consultationRows(db).where(eq(clinicalEncounters.id, encounterId));
			return row;
		},
		async stationConsultations(stationId) {
			return consultationRows(db)
				.where(and(eq(appointments.stationId, stationId), eq(clinicalEncounters.status, 'in-progress')))
				.orderBy(asc(clinicalEncounters.startedAt), asc(clinicalEncounters.id))
				.limit(MAX_QUEUE);
		},
		async searchAppointments(query) {
			const where = and(...filtersOf(query));
			const countWhere = and(...filtersOf({ ...query, after: undefined }));
			const [rows, [total]] = await Promise.all([
				db
					.select()
					.from(appointments)
					.where(where)
					.orderBy(desc(appointments.id))
					.limit(query.size + 1),
				db.select({ total: count() }).from(appointments).where(countWhere),
			]);
			return {
				rows: rows.slice(0, query.size).map(toRecord),
				total: total?.total ?? 0,
				hasNext: rows.length > query.size,
			};
		},
	};
	return { store, reads };
}

function filtersOf(query: AppointmentSearch): Array<SQL | undefined> {
	const { compartment } = query;
	return [
		compartment.kind === 'patient'
			? eq(appointments.patientId, compartment.patientId)
			: inArray(appointments.stationId, [...compartment.stations]),
		query.patientId ? eq(appointments.patientId, query.patientId) : undefined,
		query.statuses ? inArray(appointments.status, [...query.statuses]) : undefined,
		query.startFrom ? gte(appointments.scheduledAt, query.startFrom) : undefined,
		query.startBefore ? lt(appointments.scheduledAt, query.startBefore) : undefined,
		query.after ? lt(appointments.id, query.after) : undefined,
	];
}
