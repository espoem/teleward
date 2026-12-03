import { sql } from 'drizzle-orm';
import { APPOINTMENT_STATUSES, TRIAGE_URGENCIES } from '@teleward/domain';
import { REASON_PATTERN_SOURCE } from '@teleward/scheduling-protocol';
import {
	bigint,
	check,
	date,
	foreignKey,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	primaryKey,
	smallint,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core';

// FHIR R4 value sets for the clinical tables. The api validates the same values at its boundary; the CHECK
// constraints keep a row that bypasses the api honest too.
export const ENCOUNTER_STATUSES = [
	'planned',
	'arrived',
	'triaged',
	'in-progress',
	'onleave',
	'finished',
	'cancelled',
	'entered-in-error',
	'unknown',
] as const;
export const ENCOUNTER_CLASS_CODES = [
	'AMB',
	'EMER',
	'FLD',
	'HH',
	'IMP',
	'ACUTE',
	'NONAC',
	'OBSENC',
	'PRENC',
	'SS',
	'VR',
] as const;
export const OBSERVATION_STATUSES = [
	'registered',
	'preliminary',
	'final',
	'amended',
	'corrected',
	'cancelled',
	'entered-in-error',
	'unknown',
] as const;

const inList = (column: string, values: readonly string[]) =>
	sql.raw(`${column} IN (${values.map((value) => `'${value}'`).join(', ')})`);

// Station ids are short slugs: they key the Ward events and travel in SSE query strings.
export const STATION_ID_PATTERN = '^[a-z0-9][a-z0-9-]{0,63}$';

export const userRole = pgEnum('user_role', ['doctor', 'nurse', 'patient']);

// 1. Identity bounded context: minimal table to prove migrations
export const users = pgTable('identity_users', {
	id: uuid('id').primaryKey().defaultRandom(),
	email: text('email').notNull().unique(),
	role: userRole('role').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// Identity: which Patient a login may act as. The api owns this link, and only the api and the bootstrap write it:
// the access token's `sub` (assigned by the identity provider, not editable by the user) maps to one Patient. No
// token claim or user attribute is trusted for it. A login without a row acts for no Patient (fail closed).
export const patientLinks = pgTable(
	'identity_patient_links',
	{
		subject: text('subject').primaryKey(),
		patientId: uuid('patient_id')
			.notNull()
			.unique()
			.references(() => clinicalPatients.id, { onDelete: 'cascade' }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [check('identity_patient_links_subject_text', sql`${table.subject} ~ '^[\\x21-\\x7e]{1,128}$'`)],
);

// 2. Scheduling bounded context: Appointments. A Slot is the 30-minute window starting at `scheduled_at` (UTC, on
// the hour or half hour) at one Station. Status is the FHIR R4 AppointmentStatus subset of the domain model.
export const APPOINTMENT_STATUS_LIST = APPOINTMENT_STATUSES;
/** The statuses whose Slot is free again. A partial unique index keeps every other status to one per Slot. */
const SLOT_RELEASED_STATUSES = ['cancelled', 'noshow'] as const;
const SLOT_MS = 30 * 60_000;

export const appointments = pgTable(
	'scheduling_appointments',
	{
		id: uuid('id')
			.primaryKey()
			.default(sql`uuidv7()`),
		patientId: uuid('patient_id')
			.notNull()
			.references(() => clinicalPatients.id),
		// The clinician who called the patient; absent until then.
		clinicianId: uuid('clinician_id'),
		stationId: text('station_id').notNull(),
		scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
		reason: text('reason').notNull(),
		status: text('status').notNull().default('booked'),
		// Triage urgency, 1 (most urgent) to 5. Every Appointment carries the default (3) until the AI triage (ticket 22).
		triageUrgency: smallint('triage_urgency').notNull().default(3),
		arrivedAt: timestamp('arrived_at', { withTimezone: true }),
		calledBy: text('called_by'),
		calledAt: timestamp('called_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		// One Appointment per Slot of a Station: the database refuses a second booking, whatever the api does.
		uniqueIndex('scheduling_appointments_slot_uq')
			.on(table.stationId, table.scheduledAt)
			.where(
				sql`${table.status} NOT IN (${sql.raw(SLOT_RELEASED_STATUSES.map((status) => `'${status}'`).join(', '))})`,
			),
		// The WaitingRoom of a Station in calling order: the arrived rows only.
		index('scheduling_appointments_queue_idx')
			.on(table.stationId, table.triageUrgency, table.arrivedAt, table.id)
			.where(sql`${table.status} = 'arrived'`),
		index('scheduling_appointments_patient_idx').on(table.patientId, table.id),
		index('scheduling_appointments_station_idx').on(table.stationId, table.id),
		check('scheduling_appointments_status_value_set', inList('status', APPOINTMENT_STATUSES)),
		check('scheduling_appointments_station_slug', sql`${table.stationId} ~ ${STATION_ID_PATTERN}`),
		// The same text the booking schema validates (`REASON_PATTERN_SOURCE`) and the same 3 to 500 characters.
		check(
			'scheduling_appointments_reason_text',
			sql`char_length(${table.reason}) BETWEEN 3 AND 500 AND ${table.reason} ~ ${sql.raw(`'${REASON_PATTERN_SOURCE}'`)}`,
		),
		check(
			'scheduling_appointments_triage_urgency_range',
			sql`${table.triageUrgency} BETWEEN ${sql.raw(String(TRIAGE_URGENCIES[0]))} AND ${sql.raw(String(TRIAGE_URGENCIES.at(-1)))}`,
		),
		// A Slot starts on the hour or the half hour (UTC), with no fraction of a second: the grid that makes equal
		// starts the only overlap. `extract(epoch ...)` is numeric, so the modulo sees milliseconds.
		check(
			'scheduling_appointments_slot_aligned',
			sql`extract(epoch FROM ${table.scheduledAt}) % ${sql.raw(String(SLOT_MS / 1000))} = 0`,
		),
		// An arrived Appointment has an arrival time; a called one says who called and when.
		check('scheduling_appointments_arrived_at', sql`${table.status} <> 'arrived' OR ${table.arrivedAt} IS NOT NULL`),
		check('scheduling_appointments_called_pair', sql`(${table.calledBy} IS NULL) = (${table.calledAt} IS NULL)`),
		check(
			'scheduling_appointments_called_by_length',
			sql`${table.calledBy} IS NULL OR char_length(${table.calledBy}) BETWEEN 1 AND 128`,
		),
	],
);

// 2. Scheduling bounded context: the per-Station sequence counter of the WaitingRoom log, incremented inside the
// writer's transaction like the Ward counters, so sequence numbers follow commit order.
export const schedulingWaitingRoomCounters = pgTable(
	'scheduling_waiting_room_counters',
	{
		stationId: text('station_id').primaryKey(),
		lastSeq: bigint('last_seq', { mode: 'number' }).notNull(),
	},
	(table) => [check('scheduling_waiting_room_counters_station_slug', sql`${table.stationId} ~ ${STATION_ID_PATTERN}`)],
);

export const WAITING_ROOM_EVENT_TYPES = ['queue', 'called', 'left'] as const;

// 2. Scheduling bounded context: the durable per-Station WaitingRoom event log that SSE replays after `Last-Event-ID`.
export const schedulingWaitingRoomEvents = pgTable(
	'scheduling_waiting_room_events',
	{
		stationId: text('station_id').notNull(),
		seq: bigint('seq', { mode: 'number' }).notNull(),
		eventType: text('event_type').notNull(),
		payload: jsonb('payload').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.stationId, table.seq] }),
		index('scheduling_waiting_room_events_created_idx').on(table.createdAt),
		check('scheduling_waiting_room_events_station_slug', sql`${table.stationId} ~ ${STATION_ID_PATTERN}`),
		check('scheduling_waiting_room_events_seq_positive', sql`${table.seq} > 0`),
		check('scheduling_waiting_room_events_type_value_set', inList('event_type', WAITING_ROOM_EVENT_TYPES)),
	],
);

// 3. Clinical bounded context: clinical patients (entity for mapper round-trip)
// Ids come from uuidv7() (PostgreSQL 18), so ordering by id is ordering by creation time and keyset paging needs
// no second column.
export const clinicalPatients = pgTable(
	'clinical_patients',
	{
		id: uuid('id')
			.primaryKey()
			.default(sql`uuidv7()`),
		name: text('name').notNull(),
		birthDate: date('birth_date', { mode: 'string' }).notNull(),
		version: integer('version').notNull().default(1),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [check('clinical_patients_name_length', sql`char_length(${table.name}) BETWEEN 1 AND 200`)],
);

// Clinical bounded context: encounters (consultations/visits)
export const clinicalEncounters = pgTable(
	'clinical_encounters',
	{
		id: uuid('id')
			.primaryKey()
			.default(sql`uuidv7()`),
		patientId: uuid('patient_id')
			.notNull()
			.references(() => clinicalPatients.id),
		status: text('status').notNull().default('planned'),
		classCode: text('class_code').notNull().default('AMB'),
		startedAt: timestamp('started_at', { withTimezone: true }),
		endedAt: timestamp('ended_at', { withTimezone: true }),
		reason: text('reason'),
		// The Appointment this Encounter fulfils (FHIR `Encounter.appointment`). At most one Encounter per Appointment.
		appointmentId: uuid('appointment_id'),
		version: integer('version').notNull().default(1),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('clinical_encounters_patient_idx').on(table.patientId, table.id),
		uniqueIndex('clinical_encounters_appointment_uq').on(table.appointmentId),
		foreignKey({
			name: 'clinical_encounters_appointment_id_fkey',
			columns: [table.appointmentId],
			foreignColumns: [appointments.id],
		}),
		check('clinical_encounters_status_value_set', inList('status', ENCOUNTER_STATUSES)),
		check('clinical_encounters_class_value_set', inList('class_code', ENCOUNTER_CLASS_CODES)),
		check(
			'clinical_encounters_reason_length',
			sql`${table.reason} IS NULL OR char_length(${table.reason}) BETWEEN 1 AND 500`,
		),
	],
);

// Clinical bounded context: observations (vital signs and manual measurements)
export const clinicalObservations = pgTable(
	'clinical_observations',
	{
		id: uuid('id')
			.primaryKey()
			.default(sql`uuidv7()`),
		patientId: uuid('patient_id')
			.notNull()
			.references(() => clinicalPatients.id),
		encounterId: uuid('encounter_id').references(() => clinicalEncounters.id),
		code: text('code').notNull(),
		value: text('value').notNull(),
		unit: text('unit'),
		status: text('status').notNull().default('final'),
		effectiveAt: timestamp('effective_at', { withTimezone: true }).defaultNow().notNull(),
		version: integer('version').notNull().default(1),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('clinical_observations_patient_idx').on(table.patientId, table.id),
		index('clinical_observations_encounter_idx').on(table.encounterId),
		check('clinical_observations_status_value_set', inList('status', OBSERVATION_STATUSES)),
		check('clinical_observations_code_length', sql`char_length(${table.code}) BETWEEN 1 AND 200`),
		check('clinical_observations_value_length', sql`char_length(${table.value}) BETWEEN 1 AND 500`),
		check(
			'clinical_observations_unit_length',
			sql`${table.unit} IS NULL OR char_length(${table.unit}) BETWEEN 1 AND 50`,
		),
	],
);

// 4. Monitoring bounded context: minimal table to prove migrations
export const monitoringBeds = pgTable('monitoring_beds', {
	id: uuid('id').primaryKey().defaultRandom(),
	stationId: text('station_id').notNull(),
	label: text('label').notNull(),
	status: text('status').notNull().default('idle'),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const ALERT_SEVERITIES = ['normal', 'warning', 'critical'] as const;
export const WARD_EVENT_TYPES = ['observation', 'alert.raised', 'alert.acknowledged'] as const;

// 4. Monitoring bounded context: threshold Alerts raised from an Observation
export const monitoringAlerts = pgTable(
	'monitoring_alerts',
	{
		id: uuid('id')
			.primaryKey()
			.default(sql`uuidv7()`),
		stationId: text('station_id').notNull(),
		bedId: uuid('bed_id').references(() => monitoringBeds.id),
		observationId: uuid('observation_id')
			.notNull()
			.references(() => clinicalObservations.id),
		severity: text('severity').notNull(),
		code: text('code').notNull(),
		value: text('value').notNull(),
		unit: text('unit'),
		acknowledgedBy: text('acknowledged_by'),
		acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('monitoring_alerts_station_idx').on(table.stationId, table.id),
		check('monitoring_alerts_station_slug', sql`${table.stationId} ~ ${STATION_ID_PATTERN}`),
		// The bounds of the protocol schema (`AlertRaisedPayload`), so a row that bypasses the api cannot produce an
		// event the notifier rejects.
		check('monitoring_alerts_code_length', sql`char_length(${table.code}) BETWEEN 1 AND 200`),
		check('monitoring_alerts_value_length', sql`char_length(${table.value}) BETWEEN 1 AND 32`),
		check('monitoring_alerts_unit_length', sql`${table.unit} IS NULL OR char_length(${table.unit}) BETWEEN 1 AND 50`),
		check('monitoring_alerts_severity_value_set', inList('severity', ALERT_SEVERITIES)),
		// An Alert is acknowledged by someone at some time, or by no one at no time.
		check(
			'monitoring_alerts_acknowledged_pair',
			sql`(${table.acknowledgedBy} IS NULL) = (${table.acknowledgedAt} IS NULL)`,
		),
	],
);

// 4. Monitoring bounded context: the per-station sequence counter. Every Ward event takes its number by
// incrementing this row inside its own transaction, so the row lock orders sequence numbers like commits and a
// reconnecting client never skips a number that commits late.
export const monitoringWardCounters = pgTable(
	'monitoring_ward_counters',
	{
		stationId: text('station_id').primaryKey(),
		lastSeq: bigint('last_seq', { mode: 'number' }).notNull(),
	},
	(table) => [check('monitoring_ward_counters_station_slug', sql`${table.stationId} ~ ${STATION_ID_PATTERN}`)],
);

// 4. Monitoring bounded context: the durable per-station event log that SSE replays after `Last-Event-ID`
export const monitoringWardEvents = pgTable(
	'monitoring_ward_events',
	{
		stationId: text('station_id').notNull(),
		seq: bigint('seq', { mode: 'number' }).notNull(),
		eventType: text('event_type').notNull(),
		payload: jsonb('payload').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.stationId, table.seq] }),
		index('monitoring_ward_events_created_idx').on(table.createdAt),
		check('monitoring_ward_events_station_slug', sql`${table.stationId} ~ ${STATION_ID_PATTERN}`),
		check('monitoring_ward_events_seq_positive', sql`${table.seq} > 0`),
		check('monitoring_ward_events_type_value_set', inList('event_type', WARD_EVENT_TYPES)),
	],
);

// 4. Monitoring bounded context: one row per notification the alert-notifier Lambda sent. The CloudEvent id is the
// primary key, so a duplicate delivery inserts nothing: the row is both the notification and the idempotency record.
export const monitoringAlertNotifications = pgTable(
	'monitoring_alert_notifications',
	{
		eventId: uuid('event_id').primaryKey(),
		eventType: text('event_type').notNull(),
		alertId: uuid('alert_id').notNull(),
		stationId: text('station_id').notNull(),
		severity: text('severity'),
		summary: text('summary').notNull(),
		occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
		notifiedAt: timestamp('notified_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('monitoring_alert_notifications_alert_idx').on(table.alertId),
		check(
			'monitoring_alert_notifications_type_value_set',
			inList('event_type', ['monitoring.alert.raised', 'monitoring.alert.acknowledged']),
		),
		check('monitoring_alert_notifications_summary_length', sql`char_length(${table.summary}) BETWEEN 1 AND 500`),
	],
);

// 4. Monitoring bounded context: the newest outbox version of each Alert the notifier applied. An event is applied
// only when its version is newer than the stored one, so a late or duplicate delivery never undoes a newer state.
export const monitoringAlertVersions = pgTable(
	'monitoring_alert_versions',
	{
		alertId: uuid('alert_id').primaryKey(),
		version: integer('version').notNull(),
	},
	(table) => [check('monitoring_alert_versions_positive', sql`${table.version} >= 1`)],
);

// 5. Directory bounded context: read model built by the directory consumer Lambda.
// A projection of provider.upserted events; the content_hash column makes redelivery a no-op and
// (version, event_time) orders events so an older one never overwrites a newer one.
export const directoryProviders = pgTable(
	'directory_providers',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		naturalKey: text('natural_key').notNull().unique(),
		version: integer('version').notNull(),
		eventId: text('event_id').notNull(),
		eventTime: timestamp('event_time', { withTimezone: true }).notNull(),
		contentHash: text('content_hash').notNull(),
		ico: text('ico').notNull(),
		placeOfCareId: text('place_of_care_id').notNull(),
		name: text('name').notNull(),
		legalName: text('legal_name'),
		providerType: text('provider_type').notNull(),
		specialties: text('specialties').array().notNull(),
		careForms: text('care_forms').array().notNull().default([]),
		address: jsonb('address').notNull(),
		geo: jsonb('geo'),
		contacts: jsonb('contacts').notNull(),
		attribution: jsonb('attribution').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		check('directory_providers_version_positive', sql`${table.version} >= 1`),
		check('directory_providers_ico_format', sql`${table.ico} ~ '^[0-9]{8}$'`),
		check('directory_providers_content_hash_format', sql`${table.contentHash} ~ '^sha256:[0-9a-f]{64}$'`),
		check('directory_providers_name_not_blank', sql`btrim(${table.name}) <> ''`),
		// Keyset pagination and the sitemap walk order by (name, id).
		index('directory_providers_name_id_idx').on(table.name, table.id),
		// Substring search (ILIKE '%q%') needs trigram indexes; the extension is created in the migration.
		index('directory_providers_name_trgm_idx').using('gin', sql`${table.name} gin_trgm_ops`),
		index('directory_providers_municipality_trgm_idx').using(
			'gin',
			sql`(${table.address}->>'municipality') gin_trgm_ops`,
		),
		index('directory_providers_specialties_idx').using('gin', table.specialties),
	],
);

// 6. Outbox table
export const outbox = pgTable(
	'outbox',
	{
		id: uuid('id').primaryKey(),
		aggregateType: text('aggregate_type').notNull(),
		aggregateId: text('aggregate_id').notNull(),
		// 1, 2, 3 ... per aggregate, allocated in the writing transaction (see `outbox_aggregate_versions`).
		aggregateVersion: integer('aggregate_version').notNull(),
		eventType: text('event_type').notNull(),
		payload: jsonb('payload').notNull(),
		traceContext: jsonb('trace_context'),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		publishedAt: timestamp('published_at', { withTimezone: true }),
		attempts: integer('attempts').default(0).notNull(),
	},
	// The relay scans only the rows nobody published yet, oldest first.
	(table) => [
		index('outbox_unpublished_idx')
			.on(table.createdAt)
			.where(sql`${table.publishedAt} IS NULL`),
		// One row per version of an aggregate: the relay publishes them in this order, a consumer applies the newest.
		uniqueIndex('outbox_aggregate_version_uq').on(table.aggregateType, table.aggregateId, table.aggregateVersion),
		check('outbox_aggregate_version_positive', sql`${table.aggregateVersion} >= 1`),
	],
);

// 6. Outbox: the last version given to each aggregate. Writers increment their aggregate's row inside their own
// transaction, so the row lock queues concurrent writers and version order is commit order.
export const outboxAggregateVersions = pgTable(
	'outbox_aggregate_versions',
	{
		aggregateType: text('aggregate_type').notNull(),
		aggregateId: text('aggregate_id').notNull(),
		lastVersion: integer('last_version').notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.aggregateType, table.aggregateId] }),
		check('outbox_aggregate_versions_positive', sql`${table.lastVersion} >= 1`),
	],
);

// 7. Triage assistant: how many assistant requests each login has used on each UTC day. The daily cap reads and moves
// this row in one conditional statement, so concurrent requests cannot pass it together and a restart forgets nothing.
export const triageDailyUsage = pgTable(
	'triage_daily_usage',
	{
		subject: text('subject').notNull(),
		day: date('day', { mode: 'string' }).notNull(),
		used: integer('used').notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.subject, table.day] }),
		// The sweep of old days deletes by `day` alone; the key starts with `subject` and cannot serve it.
		index('triage_daily_usage_day_idx').on(table.day),
		check('triage_daily_usage_subject_text', sql`${table.subject} ~ '^[\\x21-\\x7e]{1,128}$'`),
		check('triage_daily_usage_used_positive', sql`${table.used} >= 1`),
	],
);

// 8. Triage assistant: one row for each urgency a clinician applied from an assistant proposal (ADR 0014). It is
// written in the transaction that changes the Appointment, so the row and the change stand or fall together. The
// proposal id is the key: a proposal can be applied once, and a replay finds its row.
export const triageUrgencyAudit = pgTable(
	'triage_urgency_audit',
	{
		proposalId: uuid('proposal_id').primaryKey(),
		appointmentId: uuid('appointment_id')
			.notNull()
			.references(() => appointments.id),
		// The `sub` of the clinician who applied it.
		actor: text('actor').notNull(),
		oldUrgency: smallint('old_urgency').notNull(),
		newUrgency: smallint('new_urgency').notNull(),
		rationale: text('rationale').notNull(),
		model: text('model').notNull(),
		appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('triage_urgency_audit_appointment_idx').on(table.appointmentId, table.appliedAt),
		check('triage_urgency_audit_actor_text', sql`${table.actor} ~ '^[\\x21-\\x7e]{1,128}$'`),
		check(
			'triage_urgency_audit_urgency_range',
			sql`${table.oldUrgency} BETWEEN ${sql.raw(String(TRIAGE_URGENCIES[0]))} AND ${sql.raw(String(TRIAGE_URGENCIES.at(-1)))} AND ${table.newUrgency} BETWEEN ${sql.raw(String(TRIAGE_URGENCIES[0]))} AND ${sql.raw(String(TRIAGE_URGENCIES.at(-1)))}`,
		),
		check('triage_urgency_audit_rationale_len', sql`char_length(${table.rationale}) BETWEEN 3 AND 500`),
	],
);

// 9. Triage assistant: a proposal the clinician dismissed. Dismiss tells the server, which records the proposal id here,
// so a token that was shown and dismissed cannot be applied later (ADR 0014). Apply finds the id and refuses.
export const triageProposalRevocations = pgTable('triage_proposal_revocations', {
	proposalId: uuid('proposal_id').primaryKey(),
	revokedAt: timestamp('revoked_at', { withTimezone: true }).defaultNow().notNull(),
});
