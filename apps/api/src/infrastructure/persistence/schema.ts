import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	date,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	primaryKey,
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

export const userRole = pgEnum('user_role', ['doctor', 'nurse', 'patient']);

// 1. Identity bounded context: minimal table to prove migrations
export const users = pgTable('identity_users', {
	id: uuid('id').primaryKey().defaultRandom(),
	email: text('email').notNull().unique(),
	role: userRole('role').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 2. Scheduling bounded context: minimal table to prove migrations
export const appointments = pgTable('scheduling_appointments', {
	id: uuid('id').primaryKey().defaultRandom(),
	patientId: uuid('patient_id').notNull(),
	clinicianId: uuid('clinician_id').notNull(),
	scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
	status: text('status').notNull().default('scheduled'),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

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
		version: integer('version').notNull().default(1),
		createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index('clinical_encounters_patient_idx').on(table.patientId, table.id),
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

// Station ids are short slugs: they key the Ward events and travel in SSE query strings.
export const STATION_ID_PATTERN = '^[a-z0-9][a-z0-9-]{0,63}$';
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
