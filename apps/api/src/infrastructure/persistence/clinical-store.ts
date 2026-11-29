import { and, count, desc, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { toPage, type Page, type PageRequest } from './paging.js';
import type { Database } from './database.js';
import { clinicalEncounters, clinicalObservations, clinicalPatients } from './schema.js';

/** What a caller may see: every row, or only the rows of one Patient. */
export type Compartment = { readonly kind: 'all' } | { readonly kind: 'patient'; readonly patientId: string };

/** Which versions of a row an update may replace: the versions an `If-Match` named, or any version for `*`. */
export type VersionMatch =
	| { readonly kind: 'any' }
	| { readonly kind: 'versions'; readonly versions: readonly number[] };

interface ClinicalTable extends PgTable {
	id: PgColumn;
	version: PgColumn;
	updatedAt: PgColumn;
}

/** The one place that reads and writes a clinical table; Patient, Encounter and Observation share its code. */
export interface ClinicalStore<Row extends { id: string }> {
	get(id: string, compartment: Compartment): Promise<Row | undefined>;
	exists(id: string): Promise<boolean>;
	/** Newest first (id descending). `filters` narrows the search, the compartment always applies. */
	page(filters: SQL | undefined, compartment: Compartment, request: PageRequest): Promise<Page<Row>>;
	count(filters: SQL | undefined, compartment: Compartment): Promise<number>;
	insert(values: Record<string, unknown>): Promise<Row>;
	/**
	 * Compare-and-swap: the UPDATE itself carries the version predicate, so two writers holding the same
	 * version cannot both win. Resolves `undefined` when no row matched the id and versions.
	 */
	update(id: string, values: Record<string, unknown>, match: VersionMatch): Promise<Row | undefined>;
}

function createStore<Row extends { id: string }>(
	db: Database,
	table: ClinicalTable,
	compartmentColumn: PgColumn,
): ClinicalStore<Row> {
	const inCompartment = (compartment: Compartment): SQL | undefined =>
		compartment.kind === 'patient' ? eq(compartmentColumn, compartment.patientId) : undefined;
	// The one cast: drizzle types rows per concrete table, and this store is generic over the three.
	const select = () =>
		db.select().from(table) as unknown as {
			where(condition: SQL | undefined): {
				orderBy(order: SQL): { limit(size: number): Promise<Row[]> };
			} & Promise<Row[]>;
		};

	return {
		async get(id, compartment) {
			const [row] = await select().where(and(eq(table.id, id), inCompartment(compartment)));
			return row;
		},
		async exists(id) {
			const rows = await db.select({ id: table.id }).from(table).where(eq(table.id, id)).limit(1);
			return rows.length > 0;
		},
		async page(filters, compartment, { size, after }) {
			const where = and(filters, inCompartment(compartment), after ? lt(table.id, after) : undefined);
			const fetched = await select()
				.where(where)
				.orderBy(desc(table.id))
				.limit(size + 1);
			return toPage(fetched, size);
		},
		async count(filters, compartment) {
			const [row] = await db
				.select({ total: count() })
				.from(table)
				.where(and(filters, inCompartment(compartment)));
			return row?.total ?? 0;
		},
		async insert(values) {
			const [row] = await db.insert(table).values(values).returning();
			return row as unknown as Row;
		},
		async update(id, values, match) {
			// `If-Match` held no strong tag this api issues, so no version can match.
			if (match.kind === 'versions' && match.versions.length === 0) return undefined;
			const rows = await db
				.update(table)
				.set({ ...values, version: sql`${table.version} + 1`, updatedAt: new Date() })
				.where(
					and(eq(table.id, id), match.kind === 'versions' ? inArray(table.version, [...match.versions]) : undefined),
				)
				.returning();
			return rows[0] as unknown as Row | undefined;
		},
	};
}

export type PatientRow = typeof clinicalPatients.$inferSelect;
export type EncounterRow = typeof clinicalEncounters.$inferSelect;
export type ObservationRow = typeof clinicalObservations.$inferSelect;

/** A Patient's compartment is the Patient itself; Encounters and Observations belong to it by `patient_id`. */
export const clinicalStores = (db: Database) => ({
	patients: createStore<PatientRow>(db, clinicalPatients, clinicalPatients.id),
	encounters: createStore<EncounterRow>(db, clinicalEncounters, clinicalEncounters.patientId),
	observations: createStore<ObservationRow>(db, clinicalObservations, clinicalObservations.patientId),
});

export type ClinicalStores = ReturnType<typeof clinicalStores>;
