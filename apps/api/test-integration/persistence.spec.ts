import type { AddressInfo } from 'node:net';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { eq } from 'drizzle-orm';
import { createDomainEvent } from '@teleward/domain';
import {
	createDatabase,
	createDatabasePool,
	runMigrations,
	TELEWARD_MIGRATIONS_ADVISORY_LOCK_KEY,
} from '../src/infrastructure/persistence/database.js';
import { appendToOutbox } from '../src/infrastructure/persistence/outbox.js';
import { PatientMapper, type PatientEntity } from '../src/infrastructure/persistence/patient-mapper.js';
import {
	appointments,
	clinicalPatients,
	directoryProviders,
	users,
	monitoringBeds,
	outbox,
} from '../src/infrastructure/persistence/schema.js';
import { createApiServer } from '../src/server.js';
import { createTestDatabase, type TestDatabase } from './support/database.js';

describe('PostgreSQL 18.7 Persistence Integration', () => {
	let database: TestDatabase;
	let connectionUri: string;

	beforeAll(async () => {
		database = await createTestDatabase('persistence');
		connectionUri = database.connectionUri;
	});

	afterAll(async () => {
		await database?.drop();
	});

	it('runs Drizzle 1.0.0-rc.6 migrations against PostgreSQL 18.7 and verifies bounded context tables exist', async () => {
		const pool = createDatabasePool(connectionUri);
		const db = createDatabase(pool);

		try {
			await runMigrations(connectionUri);

			// Verify one table per bounded context can be queried / written to
			// 1. Identity
			const [user] = await db.insert(users).values({ email: 'doctor@teleward.local', role: 'doctor' }).returning();
			expect(user).toBeDefined();
			expect(user!.id).toBeDefined();
			expect(user!.email).toBe('doctor@teleward.local');

			// 2. Clinical
			const [patient] = await db
				.insert(clinicalPatients)
				.values({ name: 'John Doe', birthDate: '1980-01-01' })
				.returning();
			expect(patient).toBeDefined();
			expect(patient!.id).toBeDefined();

			// 3. Scheduling (an Appointment belongs to a Patient on file)
			const [appointment] = await db
				.insert(appointments)
				.values({
					patientId: patient!.id,
					clinicianId: user!.id,
					stationId: 'icu-1',
					scheduledAt: new Date('2027-01-04T09:00:00Z'),
					reason: 'Follow-up consultation',
				})
				.returning();
			expect(appointment).toBeDefined();
			expect(appointment!.id).toBeDefined();

			// 4. Monitoring
			const [bed] = await db.insert(monitoringBeds).values({ stationId: 'station-1', label: 'Bed 101' }).returning();
			expect(bed).toBeDefined();
			expect(bed!.id).toBeDefined();

			// 5. Directory
			const [provider] = await db
				.insert(directoryProviders)
				.values({
					naturalKey: 'nrpzs:12345678:ABC',
					version: 1,
					eventId: 'evt-1',
					eventTime: new Date('2026-01-01T00:00:00Z'),
					contentHash: 'sha256:' + '0'.repeat(64),
					ico: '12345678',
					placeOfCareId: 'ABC',
					name: 'Dr. Jane Smith',
					providerType: 'ambulance',
					specialties: ['Cardiology'],
					address: { region: 'R', district: 'D', municipality: 'M', postal_code: '12345', country_code: 'CZ' },
					contacts: { phone: null, email: null, website: null },
					attribution: { source_name: 'NRPZS', licence: 'CC BY 4.0', retrieved_at: '2026-01-01T00:00:00Z' },
				})
				.returning();
			expect(provider).toBeDefined();
			expect(provider!.id).toBeDefined();

			// 6. Outbox exists
			const outboxRows = await db.select().from(outbox);
			expect(Array.isArray(outboxRows)).toBe(true);
		} finally {
			await pool.end();
		}
	});

	it('round-trips an entity through its mapper', async () => {
		const pool = createDatabasePool(connectionUri);
		const db = createDatabase(pool);

		try {
			const entity: PatientEntity = {
				id: crypto.randomUUID(),
				name: 'Alice Springs',
				birthDate: '1992-05-14',
				createdAt: new Date(),
			};

			const rowData = PatientMapper.toPersistence(entity);
			await db.insert(clinicalPatients).values(rowData);

			const [selected] = await db.select().from(clinicalPatients).where(eq(clinicalPatients.id, entity.id));

			expect(selected).toBeDefined();
			const mappedDomain = PatientMapper.toDomain(selected!);
			expect(mappedDomain.id).toBe(entity.id);
			expect(mappedDomain.name).toBe(entity.name);
			expect(mappedDomain.birthDate).toBe(entity.birthDate);
			expect(mappedDomain.createdAt.toISOString()).toBe(entity.createdAt.toISOString());
		} finally {
			await pool.end();
		}
	});

	it('rejects an invalid birth_date at the PostgreSQL level', async () => {
		const pool = createDatabasePool(connectionUri);
		const db = createDatabase(pool);

		try {
			await runMigrations(connectionUri);
			await expect(db.insert(clinicalPatients).values({ name: 'Bad Date', birthDate: 'not-a-date' })).rejects.toThrow(
				/.+/,
			);
		} finally {
			await pool.end();
		}
	});

	it('rejects an unknown user role at the PostgreSQL level', async () => {
		const pool = createDatabasePool(connectionUri);
		const db = createDatabase(pool);

		try {
			await runMigrations(connectionUri);
			await expect(db.insert(users).values({ email: 'x@teleward.local', role: 'admin' as never })).rejects.toThrow(
				/.+/,
			);
		} finally {
			await pool.end();
		}
	});

	it('serializes concurrent runMigrations calls on a fresh database', async () => {
		// A database of its own, so no state of other tests is there.
		const fresh = await createTestDatabase('conc');
		const baseUri = fresh.connectionUri;
		const poolA = createDatabasePool(baseUri);
		const dbA = createDatabase(poolA);

		try {
			await Promise.all([runMigrations(baseUri), runMigrations(baseUri)]);
			const rows = await dbA.select().from(clinicalPatients);
			expect(Array.isArray(rows)).toBe(true);
		} finally {
			await poolA.end();
			await fresh.drop();
		}
	});

	it('stops a startup migration that waits for the advisory lock when its signal aborts (SIGTERM during start)', async () => {
		const fresh = await createTestDatabase('abort');
		const holder = new Client({ connectionString: fresh.connectionUri });
		await holder.connect();
		await holder.query('SELECT pg_advisory_lock($1::bigint)', [TELEWARD_MIGRATIONS_ADVISORY_LOCK_KEY.toString()]);
		try {
			const abort = new AbortController();
			const waiting = runMigrations(fresh.connectionUri, undefined, abort.signal);
			const outcome = waiting.then(
				() => 'finished',
				(error: unknown) => (error === abort.signal.reason ? 'aborted' : String(error)),
			);
			await new Promise((resolve) => setTimeout(resolve, 500));
			const started = Date.now();
			abort.abort(new Error('shutting down'));
			expect(await outcome).toBe('aborted');
			expect(Date.now() - started).toBeLessThan(2000);
			// Another run still works once the holder lets go: the aborted one left no lock or session behind.
			await holder.query('SELECT pg_advisory_unlock($1::bigint)', [TELEWARD_MIGRATIONS_ADVISORY_LOCK_KEY.toString()]);
			await runMigrations(fresh.connectionUri);
		} finally {
			await holder.end();
			await fresh.drop();
		}
	});

	it('refuses to start a migration whose signal is already aborted', async () => {
		await expect(runMigrations(connectionUri, undefined, AbortSignal.abort(new Error('gone')))).rejects.toThrow('gone');
	});

	it('inserts outbox row together with state change in a transaction (both persist)', async () => {
		const pool = createDatabasePool(connectionUri);
		const db = createDatabase(pool);

		try {
			const patientId = crypto.randomUUID();
			const event = createDomainEvent('clinical.patient_admitted', {
				patientId,
				name: 'Bob Ross',
			});

			await db.transaction(async (tx) => {
				await tx.insert(clinicalPatients).values({
					id: patientId,
					name: 'Bob Ross',
					birthDate: '1970-10-29',
				});

				await appendToOutbox(tx, event, {
					aggregateType: 'clinical_patient',
					aggregateId: patientId,
					traceContext: { traceId: 'test-trace-123' },
				});
			});

			// Verify state change persisted
			const [patientRow] = await db.select().from(clinicalPatients).where(eq(clinicalPatients.id, patientId));
			expect(patientRow).toBeDefined();
			expect(patientRow!.name).toBe('Bob Ross');

			// Verify outbox row persisted
			const [outboxRow] = await db.select().from(outbox).where(eq(outbox.id, event.id));
			expect(outboxRow).toBeDefined();
			expect(outboxRow!.aggregateType).toBe('clinical_patient');
			expect(outboxRow!.aggregateId).toBe(patientId);
			expect(outboxRow!.eventType).toBe('clinical.patient_admitted');
			expect(outboxRow!.traceContext).toEqual({ traceId: 'test-trace-123' });
			expect(outboxRow!.payload).toMatchObject({
				specversion: '1.0',
				type: 'clinical.patient_admitted',
				data: { patientId, name: 'Bob Ross' },
			});
		} finally {
			await pool.end();
		}
	});

	it('rolls back both state change and outbox row on transaction failure', async () => {
		const pool = createDatabasePool(connectionUri);
		const db = createDatabase(pool);

		try {
			const patientId = crypto.randomUUID();
			const event = createDomainEvent('clinical.patient_admitted', {
				patientId,
				name: 'Fail Ross',
			});

			await expect(
				db.transaction(async (tx) => {
					await tx.insert(clinicalPatients).values({
						id: patientId,
						name: 'Fail Ross',
						birthDate: '1975-01-01',
					});

					await appendToOutbox(tx, event, {
						aggregateType: 'clinical_patient',
						aggregateId: patientId,
					});

					throw new Error('Simulated failure during business transaction');
				}),
			).rejects.toThrow('Simulated failure during business transaction');

			// Assert neither persisted
			const [patientRow] = await db.select().from(clinicalPatients).where(eq(clinicalPatients.id, patientId));
			expect(patientRow).toBeUndefined();

			const [outboxRow] = await db.select().from(outbox).where(eq(outbox.id, event.id));
			expect(outboxRow).toBeUndefined();
		} finally {
			await pool.end();
		}
	});

	it('reports the database down on /health, and keeps serving, when PostgreSQL stops', async () => {
		// Its own container, so stopping it leaves the shared one alone.
		const own = await new PostgreSqlContainer('docker.io/library/postgres:18.7-alpine').start();
		const pool = createDatabasePool(own.getConnectionUri());
		const server = createApiServer({ pool });
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

		try {
			const upResponse = await fetch(`${base}/health`);
			expect(upResponse.status).toBe(200);
			expect(await upResponse.json()).toEqual({ status: 'ok', database: 'up' });

			// Stopping the server terminates the pool's idle client, which emits 'error' on the pool.
			await own.stop();

			const downResponse = await fetch(`${base}/health`);
			expect(downResponse.status).toBe(503);
			expect(await downResponse.json()).toEqual({ status: 'degraded', database: 'down' });
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
			await pool.end().catch(() => undefined);
		}
	}, 60000);
});
