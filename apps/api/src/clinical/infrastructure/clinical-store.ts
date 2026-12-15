import { and, count, desc, eq, ilike, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Compartment, VersionMatch } from '@teleward/domain';
import { toPage, type Page, type PageRequest } from '../../shared/paging.js';
import type { Database } from '../../infrastructure/persistence/database.js';
import { escapeLike } from '../../infrastructure/persistence/like.js';
import { clinicalEncounters, clinicalObservations, clinicalPatients } from '../../infrastructure/persistence/schema.js';
import type {
	ClinicalRepositories,
	ClinicalRepository,
	EncounterFilter,
	ObservationFilter,
	PatientFilter,
} from '../application/ports.js';
import { encounterToDomain, observationToDomain, patientToDomain } from './record-mappers.js';

interface ClinicalTable extends PgTable {
	id: PgColumn;
	version: PgColumn;
	updatedAt: PgColumn;
}

interface StoreSpec<Row, Rec extends { id: string }, Filter> {
	table: ClinicalTable;
	/** The column a Patient's compartment narrows on: the Patient's own id, or the `patient_id` of its records. */
	compartmentColumn: PgColumn;
	toDomain(row: Row): Rec;
	/** The WHERE conditions a filter adds. */
	where(filter: Filter): SQL | undefined;
}

function createRepository<Row, Rec extends { id: string }, New, Filter>(
	db: Database,
	{ table, compartmentColumn, toDomain, where }: StoreSpec<Row, Rec, Filter>,
): ClinicalRepository<Rec, New, Filter> {
	const inCompartment = (compartment: Compartment): SQL | undefined =>
		compartment.kind === 'patient' ? eq(compartmentColumn, compartment.patientId) : undefined;
	// The one cast: drizzle types rows per concrete table, and this repository is generic over the three.
	const select = () =>
		db.select().from(table) as unknown as {
			where(condition: SQL | undefined): {
				orderBy(order: SQL): { limit(size: number): Promise<Row[]> };
			} & Promise<Row[]>;
		};

	return {
		async get(id, compartment) {
			const [row] = await select().where(and(eq(table.id, id), inCompartment(compartment)));
			return row ? toDomain(row) : undefined;
		},
		async exists(id, compartment) {
			const rows = await db
				.select({ id: table.id })
				.from(table)
				.where(and(eq(table.id, id), inCompartment(compartment)))
				.limit(1);
			return rows.length > 0;
		},
		async page(filter, compartment, { size, after }: PageRequest): Promise<Page<Rec>> {
			const condition = and(where(filter), inCompartment(compartment), after ? lt(table.id, after) : undefined);
			const fetched = await select()
				.where(condition)
				.orderBy(desc(table.id))
				.limit(size + 1);
			const page = toPage(fetched as unknown as { id: string }[], size);
			return { ...page, rows: (page.rows as unknown as Row[]).map(toDomain) };
		},
		async count(filter, compartment) {
			const [row] = await db
				.select({ total: count() })
				.from(table)
				.where(and(where(filter), inCompartment(compartment)));
			return row?.total ?? 0;
		},
		async insert(values) {
			const [row] = await db
				.insert(table)
				.values(values as Record<string, unknown>)
				.returning();
			return toDomain(row as unknown as Row);
		},
		async update(id, values, match: VersionMatch, compartment) {
			// `If-Match` held no strong tag this api issues, so no version can match.
			if (match.kind === 'versions' && match.versions.length === 0) return undefined;
			const rows = await db
				.update(table)
				.set({ ...(values as Record<string, unknown>), version: sql`${table.version} + 1`, updatedAt: new Date() })
				.where(
					and(
						eq(table.id, id),
						inCompartment(compartment),
						match.kind === 'versions' ? inArray(table.version, [...match.versions]) : undefined,
					),
				)
				.returning();
			const row = rows[0] as unknown as Row | undefined;
			return row ? toDomain(row) : undefined;
		},
	};
}

/** A Patient's compartment is the Patient itself; Encounters and Observations belong to it by `patient_id`. */
export const createClinicalRepositories = (db: Database): ClinicalRepositories => ({
	patients: createRepository(db, {
		table: clinicalPatients,
		compartmentColumn: clinicalPatients.id,
		toDomain: patientToDomain,
		where: (filter: PatientFilter) =>
			filter.nameContains ? ilike(clinicalPatients.name, `%${escapeLike(filter.nameContains)}%`) : undefined,
	}),
	encounters: createRepository(db, {
		table: clinicalEncounters,
		compartmentColumn: clinicalEncounters.patientId,
		toDomain: encounterToDomain,
		where: (filter: EncounterFilter) =>
			and(
				filter.patientId ? eq(clinicalEncounters.patientId, filter.patientId) : undefined,
				filter.status ? eq(clinicalEncounters.status, filter.status) : undefined,
			),
	}),
	observations: createRepository(db, {
		table: clinicalObservations,
		compartmentColumn: clinicalObservations.patientId,
		toDomain: observationToDomain,
		where: (filter: ObservationFilter) =>
			and(
				filter.patientId ? eq(clinicalObservations.patientId, filter.patientId) : undefined,
				filter.code ? eq(clinicalObservations.code, filter.code) : undefined,
			),
	}),
});
