// The wire contract of the WaitingRoom. Two audiences read the same durable per-Station event log over SSE:
// a clinician of the Station receives the whole queue; a patient receives only their own position, projected from
// the same events on the server, so another patient's data never reaches a patient's browser.
import { parseEventId, RESET_EVENT, StationId } from '@teleward/monitoring-protocol';
import * as z from 'zod/mini';

export { RESET_EVENT };

/** A Station's queue is bounded: at most this many patients wait at once. A later arrival is refused (409). */
export const MAX_QUEUE = 200;

const Id = z.uuid();
const Instant = z.iso.datetime();
const NoControls = z.regex(/^[^\p{Cc}]+$/u);
const Urgency = z.int().check(z.gte(1), z.lte(5));

/** One waiting patient as a clinician sees them. */
export const QueueEntry = z.object({
	appointmentId: Id,
	patientId: Id,
	patientName: z.string().check(z.minLength(1), z.maxLength(200), NoControls),
	/** 1 is the most urgent. Triage urgency is the default (3) until the AI triage of ticket 22 assigns one. */
	urgency: Urgency,
	arrivedAt: Instant,
});
export type QueueEntry = z.infer<typeof QueueEntry>;

// Station events (clinician stream). The stored event type is the SSE event name.
export const STATION_EVENT_TYPES = ['queue', 'called', 'left'] as const;
export type StationEventType = (typeof STATION_EVENT_TYPES)[number];

export const QueuePayload = z.object({
	stationId: StationId,
	/** The whole queue in calling order. A client replaces what it holds. */
	queue: z.array(QueueEntry).check(z.maxLength(MAX_QUEUE)),
});
export type QueuePayload = z.infer<typeof QueuePayload>;

export const CalledPayload = z.object({
	stationId: StationId,
	appointmentId: Id,
	patientId: Id,
	encounterId: Id,
	calledAt: Instant,
});
export type CalledPayload = z.infer<typeof CalledPayload>;

export const LeftPayload = z.object({ stationId: StationId, appointmentId: Id });
export type LeftPayload = z.infer<typeof LeftPayload>;

export const StationEvent = z.discriminatedUnion('type', [
	z.object({ type: z.literal('queue'), seq: z.number(), data: QueuePayload }),
	z.object({ type: z.literal('called'), seq: z.number(), data: CalledPayload }),
	z.object({ type: z.literal('left'), seq: z.number(), data: LeftPayload }),
]);
export type StationEvent = z.infer<typeof StationEvent>;

// Patient events (the patient's own stream): a projection that holds nothing about anyone else.
export const PATIENT_EVENT_TYPES = ['position', 'called', 'left'] as const;
export type PatientEventType = (typeof PATIENT_EVENT_TYPES)[number];

export const PositionPayload = z.object({ appointmentId: Id, position: z.int().check(z.gte(1), z.lte(MAX_QUEUE)) });
export type PositionPayload = z.infer<typeof PositionPayload>;
export const PatientCalledPayload = z.object({ appointmentId: Id, encounterId: Id });
export type PatientCalledPayload = z.infer<typeof PatientCalledPayload>;
export const PatientLeftPayload = z.object({ appointmentId: Id });
export type PatientLeftPayload = z.infer<typeof PatientLeftPayload>;

export const PatientEvent = z.discriminatedUnion('type', [
	z.object({ type: z.literal('position'), seq: z.number(), data: PositionPayload }),
	z.object({ type: z.literal('called'), seq: z.number(), data: PatientCalledPayload }),
	z.object({ type: z.literal('left'), seq: z.number(), data: PatientLeftPayload }),
]);
export type PatientEvent = z.infer<typeof PatientEvent>;

interface SseMessage {
	id?: string;
	event?: string;
	data: string;
}

function decode<S extends z.ZodMiniType>(
	schema: S,
	types: readonly string[],
	message: SseMessage,
): z.output<S> | undefined {
	const type = types.find((candidate) => candidate === message.event);
	const seq = message.id === undefined ? undefined : parseEventId(message.id);
	if (type === undefined || seq === undefined) return undefined;
	let json: unknown;
	try {
		json = JSON.parse(message.data);
	} catch {
		return undefined;
	}
	const parsed = z.safeParse(schema, { type, seq, data: json });
	return parsed.success ? parsed.data : undefined;
}

/** An SSE message of the clinician stream as a StationEvent, or `undefined` when any part is not valid. */
export const decodeStationEvent = (message: SseMessage): StationEvent | undefined =>
	decode(StationEvent, STATION_EVENT_TYPES, message);

/** An SSE message of the patient stream as a PatientEvent, or `undefined` when any part is not valid. */
export const decodePatientEvent = (message: SseMessage): PatientEvent | undefined =>
	decode(PatientEvent, PATIENT_EVENT_TYPES, message);

// Snapshots: the state a client loads before it follows the stream. `seq` is the log position at the time of the
// read, so a client that resumes from it (`Last-Event-ID`) misses nothing and sees at most one repeat.
export const StationQueueSnapshot = z.object({
	seq: z.int().check(z.gte(0)),
	stationId: StationId,
	queue: QueuePayload.shape.queue,
});
export type StationQueueSnapshot = z.infer<typeof StationQueueSnapshot>;

export const PATIENT_WAITING_STATUSES = ['not-arrived', 'waiting', 'called', 'left'] as const;
export const PatientWaitingSnapshot = z.object({
	seq: z.int().check(z.gte(0)),
	appointmentId: Id,
	status: z.enum(PATIENT_WAITING_STATUSES),
	/** Only while `waiting`. */
	position: z.optional(z.int().check(z.gte(1), z.lte(MAX_QUEUE))),
	/** Only once `called`. */
	encounterId: z.optional(Id),
});
export type PatientWaitingSnapshot = z.infer<typeof PatientWaitingSnapshot>;

/** The answer of `call-next`: who was called, and the Encounter that was opened for them. */
export const CalledPatient = z.object({ appointmentId: Id, patientId: Id, encounterId: Id });
export type CalledPatient = z.infer<typeof CalledPatient>;

export const stationWaitingRoomPath = (stationId: StationId): string => `/stations/${stationId}/waiting-room`;
export const stationWaitingRoomEventsPath = (stationId: StationId): string =>
	`${stationWaitingRoomPath(stationId)}/events`;
export const callNextPath = (stationId: StationId): string => `${stationWaitingRoomPath(stationId)}/call-next`;
export const appointmentWaitingRoomPath = (appointmentId: string): string =>
	`/appointments/${appointmentId}/waiting-room`;
export const appointmentWaitingRoomEventsPath = (appointmentId: string): string =>
	`${appointmentWaitingRoomPath(appointmentId)}/events`;
