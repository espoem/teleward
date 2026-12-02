import { cpSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import * as z from 'zod/mini';
import { APPOINTMENT_STATUSES } from '@teleward/domain';
import { StationId } from '@teleward/monitoring-protocol';
import { Reason, SlotStart } from '@teleward/scheduling-protocol';
import { getMigrationsFolder, runMigrations } from '../src/infrastructure/persistence/database.js';

// The scheduling migration over rows the stub table could hold, and the parity of the model (zod/mini) and the
// database (CHECK constraints) over one hostile table per bounded field (review checklist C and G).
const NEW_MIGRATION = 'scheduling_appointments_and_waiting_room';

function legacyMigrations(): string {
	const source = getMigrationsFolder();
	const target = mkdtempSync(join(tmpdir(), 'legacy-scheduling-'));
	for (const name of readdirSync(source).toSorted()) {
		if (!name.endsWith(NEW_MIGRATION)) cpSync(join(source, name), join(target, name), { recursive: true });
	}
	return target;
}

async function withClient<T>(uri: string, run: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ connectionString: uri });
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

const modelAccepts = (schema: z.ZodMiniType, value: unknown) => z.safeParse(schema, value).success;

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
	container = await new PostgreSqlContainer('docker.io/library/postgres:18.7-alpine').start();
}, 60_000);

afterAll(async () => {
	await container?.stop();
});

async function freshDatabase(name: string): Promise<string> {
	await withClient(container.getConnectionUri(), (admin) => admin.query(`CREATE DATABASE ${name}`));
	const url = new URL(container.getConnectionUri());
	url.pathname = `/${name}`;
	return url.toString();
}

describe('the scheduling migration over legacy rows', () => {
	it('keeps every legacy row, repairs what the new rules refuse, then binds new rows', async () => {
		const uri = await freshDatabase('legacy_scheduling');
		await runMigrations(uri, legacyMigrations());
		const ids = await withClient(uri, async (client) => {
			const patient = (
				await client.query(
					"INSERT INTO clinical_patients (name, birth_date) VALUES ('Legacy', '1990-01-01') RETURNING id",
				)
			).rows[0].id as string;
			const clinician = crypto.randomUUID();
			const insert = async (scheduledAt: string, status?: string) =>
				(
					await client.query(
						`INSERT INTO scheduling_appointments (patient_id, clinician_id, scheduled_at ${status ? ', status' : ''})
						 VALUES ($1, $2, $3 ${status ? ', $4' : ''}) RETURNING id`,
						status ? [patient, clinician, scheduledAt, status] : [patient, clinician, scheduledAt],
					)
				).rows[0].id as string;
			return {
				// The stub's default status, `scheduled`, is not a FHIR status.
				stub: await insert('2026-12-10T09:00:00Z'),
				bogus: await insert('2026-12-10T09:30:00Z', 'whatever'),
				// Two active rows hold one Slot: the first keeps it.
				first: await insert('2026-12-10T10:00:00Z'),
				second: await insert('2026-12-10T10:00:00Z', 'booked'),
				// A cancelled row at the same Slot is not a duplicate.
				released: await insert('2026-12-10T10:00:00Z', 'cancelled'),
				// Not on the half hour: it survives, but nothing new may be.
				offGrid: await insert('2026-12-10T11:07:00Z'),
			};
		});

		await runMigrations(uri);

		await withClient(uri, async (client) => {
			const row = async (id: string) =>
				(
					await client.query(
						'SELECT status, station_id, reason, triage_urgency, version, clinician_id FROM scheduling_appointments WHERE id = $1',
						[id],
					)
				).rows[0];
			expect((await client.query('SELECT count(*)::int AS n FROM scheduling_appointments')).rows[0].n).toBe(6);
			expect(await row(ids.stub)).toMatchObject({
				status: 'booked',
				station_id: 'icu-1',
				reason: 'Legacy appointment',
				triage_urgency: 3,
				version: 1,
			});
			expect((await row(ids.bogus)).status).toBe('booked');
			expect((await row(ids.first)).status).toBe('booked');
			expect((await row(ids.second)).status).toBe('cancelled');
			expect((await row(ids.released)).status).toBe('cancelled');
			expect((await row(ids.offGrid)).status).toBe('booked');
			expect((await row(ids.stub)).clinician_id).not.toBeNull();

			const patient = (await client.query("SELECT id FROM clinical_patients WHERE name = 'Legacy'")).rows[0].id;
			const insertNew = (scheduledAt: string, extra = '') =>
				client.query(
					`INSERT INTO scheduling_appointments (patient_id, station_id, scheduled_at, reason ${extra ? ', status' : ''})
					 VALUES ($1, 'icu-1', $2, 'Follow-up' ${extra ? ', $3' : ''})`,
					extra ? [patient, scheduledAt, extra] : [patient, scheduledAt],
				);
			// New rows: no clinician needed, the grid binds, and a held Slot is refused.
			await insertNew('2026-12-11T09:00:00Z');
			await expect(insertNew('2026-12-11T09:07:00Z')).rejects.toMatchObject({ code: '23514' });
			await expect(insertNew('2026-12-11T09:00:00Z')).rejects.toMatchObject({
				code: '23505',
				constraint: 'scheduling_appointments_slot_uq',
			});
			// A released Slot can be booked again.
			await insertNew('2026-12-10T10:00:00Z', 'cancelled');
			await insertNew('2026-12-10T10:30:00Z');
			// An orphan Patient is refused by the foreign key.
			await expect(
				client.query(
					"INSERT INTO scheduling_appointments (patient_id, station_id, scheduled_at, reason) VALUES ($1, 'icu-1', '2026-12-12T09:00:00Z', 'Follow-up')",
					[crypto.randomUUID()],
				),
			).rejects.toMatchObject({ code: '23503' });
		});
	});

	it('applies on an empty table and keeps the migration additive', async () => {
		const uri = await freshDatabase('empty_scheduling');
		await runMigrations(uri);
		await withClient(uri, async (client) => {
			const { rows } = await client.query(
				"SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'scheduling_appointments' ORDER BY ordinal_position",
			);
			const names = rows.map((row) => row.column_name);
			// Every column of the stub is still there.
			expect(names).toEqual(
				expect.arrayContaining(['id', 'patient_id', 'clinician_id', 'scheduled_at', 'status', 'created_at']),
			);
			expect(rows.find((row) => row.column_name === 'clinician_id')?.is_nullable).toBe('YES');
		});
	});
});

describe('the model and the database agree (hostile table)', () => {
	let uri: string;
	let patientId: string;

	beforeAll(async () => {
		uri = await freshDatabase('parity_scheduling');
		await runMigrations(uri);
		patientId = await withClient(
			uri,
			async (client) =>
				(
					await client.query(
						"INSERT INTO clinical_patients (name, birth_date) VALUES ('Parity', '1990-01-01') RETURNING id",
					)
				).rows[0].id,
		);
	});

	const base = {
		station_id: 'icu-1',
		scheduled_at: '2026-12-10T09:00:00.000Z',
		reason: 'Follow-up',
		status: 'booked',
		triage_urgency: 3,
	};

	/** True when PostgreSQL accepts a row that differs from a valid one in one column. Rolled back either way. */
	async function databaseAccepts(column: keyof typeof base, value: unknown): Promise<boolean> {
		return withClient(uri, async (client) => {
			const row = { ...base, [column]: value };
			await client.query('BEGIN');
			try {
				await client.query(
					`INSERT INTO scheduling_appointments (patient_id, station_id, scheduled_at, reason, status, triage_urgency, arrived_at)
					 VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5 = 'arrived' THEN now() END)`,
					[patientId, row.station_id, row.scheduled_at, row.reason, row.status, row.triage_urgency],
				);
				return true;
			} catch {
				return false;
			} finally {
				await client.query('ROLLBACK');
			}
		});
	}

	const reasons: Array<[string, string]> = [
		['the shortest', 'abc'],
		['500 characters', 'x'.repeat(500)],
		['500 emoji', '🤒'.repeat(500)],
		['Czech text', 'Bolest hlavy a závratě'],
		['a zero-width space inside', 'ab​c'],
		['two characters', 'ab'],
		['501 characters', 'x'.repeat(501)],
		['501 emoji', '🤒'.repeat(501)],
		['spaces only', '     '],
		['no-break spaces only', '   '],
		['ideographic spaces only', '　　　'],
		['a leading space', ' abc'],
		['a trailing space', 'abc '],
		['a leading no-break space', ' abc'],
		['a trailing em space', 'abc '],
		['a trailing newline', 'abc\n'],
		['a newline inside', 'ab\nc'],
		['a tab inside', 'ab\tc'],
		['C0 control', 'ab\u0001c'],
		['unit separator', 'ab\u001fc'],
		['DEL', 'ab\u007fc'],
		['C1 control NEL', 'ab\u0085c'],
		['C1 control 0x9f', 'ab\u009fc'],
		['a byte order mark at the end', 'abc﻿'],
	];
	it.each(reasons)('reason: %s', async (_name, value) => {
		expect(await databaseAccepts('reason', value)).toBe(modelAccepts(Reason, value));
	});

	it('reason: NUL is refused by both (PostgreSQL cannot store it)', async () => {
		expect(modelAccepts(Reason, 'ab\u0000c')).toBe(false);
		expect(await databaseAccepts('reason', 'ab\u0000c')).toBe(false);
	});

	const stations: string[] = [
		'icu-1',
		'a',
		'0',
		'a-b',
		'a'.repeat(64),
		'a'.repeat(65),
		'',
		'-a',
		'A',
		'icu 1',
		'icu_1',
		'icu-1\n',
		'ícu',
		'icu-1 ',
	];
	it.each(stations)('station: %j', async (value) => {
		expect(await databaseAccepts('station_id', value)).toBe(modelAccepts(StationId, value));
	});

	const starts: string[] = [
		'2026-12-10T09:00:00.000Z',
		'2026-12-10T09:30:00.000Z',
		'2026-12-10T09:15:00.000Z',
		'2026-12-10T09:00:01.000Z',
		'2026-12-10T09:00:00.001Z',
		'2026-12-10T09:29:59.999Z',
		'2026-12-10T09:00:00.500Z',
	];
	it.each(starts)('slot start: %s', async (value) => {
		expect(await databaseAccepts('scheduled_at', value)).toBe(modelAccepts(SlotStart, value));
	});

	const statuses = [
		...APPOINTMENT_STATUSES,
		'scheduled',
		'Booked',
		'booked ',
		'booked\n',
		'',
		'in-progress',
		'checked-in',
	];
	it.each(statuses)('status: %j', async (value) => {
		expect(await databaseAccepts('status', value)).toBe((APPOINTMENT_STATUSES as readonly string[]).includes(value));
	});

	it.each([
		[1, true],
		[3, true],
		[5, true],
		[0, false],
		[6, false],
		[-1, false],
		[32768, false],
	])('triage urgency: %s is accepted: %s', async (value, accepted) => {
		expect(await databaseAccepts('triage_urgency', value)).toBe(accepted);
	});
});
