import { sql } from 'drizzle-orm';
import { check, date, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
export const clinicalPatients = pgTable('clinical_patients', {
	id: uuid('id').primaryKey().defaultRandom(),
	name: text('name').notNull(),
	birthDate: date('birth_date', { mode: 'string' }).notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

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
