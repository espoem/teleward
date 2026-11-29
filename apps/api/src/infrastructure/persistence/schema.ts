import { sql } from 'drizzle-orm';
import { check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
export const outbox = pgTable('outbox', {
	id: uuid('id').primaryKey(),
	aggregateType: text('aggregate_type').notNull(),
	aggregateId: text('aggregate_id').notNull(),
	eventType: text('event_type').notNull(),
	payload: jsonb('payload').notNull(),
	traceContext: jsonb('trace_context'),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	publishedAt: timestamp('published_at', { withTimezone: true }),
	attempts: integer('attempts').default(0).notNull(),
});
