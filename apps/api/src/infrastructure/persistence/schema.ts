import { date, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
	version: integer('version').notNull().default(1),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Clinical bounded context: encounters (consultations/visits)
export const clinicalEncounters = pgTable('clinical_encounters', {
	id: uuid('id').primaryKey().defaultRandom(),
	patientId: uuid('patient_id').notNull(),
	status: text('status').notNull().default('planned'),
	classCode: text('class_code').notNull().default('AMB'),
	startedAt: timestamp('started_at', { withTimezone: true }),
	endedAt: timestamp('ended_at', { withTimezone: true }),
	reason: text('reason'),
	version: integer('version').notNull().default(1),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Clinical bounded context: observations (vital signs and manual measurements)
export const clinicalObservations = pgTable('clinical_observations', {
	id: uuid('id').primaryKey().defaultRandom(),
	patientId: uuid('patient_id').notNull(),
	encounterId: uuid('encounter_id'),
	code: text('code').notNull(),
	value: text('value').notNull(),
	unit: text('unit'),
	status: text('status').notNull().default('final'),
	effectiveAt: timestamp('effective_at', { withTimezone: true }).defaultNow().notNull(),
	version: integer('version').notNull().default(1),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 4. Monitoring bounded context: minimal table to prove migrations
export const monitoringBeds = pgTable('monitoring_beds', {
	id: uuid('id').primaryKey().defaultRandom(),
	stationId: text('station_id').notNull(),
	label: text('label').notNull(),
	status: text('status').notNull().default('idle'),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 5. Directory bounded context: minimal table to prove migrations
export const directoryProviders = pgTable('directory_providers', {
	id: uuid('id').primaryKey().defaultRandom(),
	sourceId: text('source_id').notNull().unique(),
	name: text('name').notNull(),
	specialty: text('specialty').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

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
