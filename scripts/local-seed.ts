// Idempotent local-only rich seed for Teleward: `pnpm local:seed`.
// Populates monitoring beds, realistic patients, encounters, vitals observations, threshold alerts,
// scheduled/arrived appointments, waiting room queue events, and Czech healthcare directory providers.
// Refuses any non-local DATABASE_URL via `localDatabaseConfig`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { localDatabaseConfig } from './local-database.ts';
import { DEMO_PATIENT_ID, seedDemoPatient } from './seed-demo-patient.ts';

export const DEMO_STATION_ID = 'icu-1';

export interface SeedBed {
	id: string;
	stationId: string;
	label: string;
	status: 'idle' | 'occupied';
}

export interface SeedPatient {
	id: string;
	name: string;
	birthDate: string;
}

export interface SeedEncounter {
	id: string;
	patientId: string;
	status: 'planned' | 'in-progress' | 'finished';
	classCode: 'IMP' | 'AMB' | 'VR';
	reason: string;
	startedAt: string;
	endedAt: string | null;
}

export interface SeedObservation {
	id: string;
	patientId: string;
	encounterId: string | null;
	code: string;
	value: string;
	unit: string;
	status: 'final';
	effectiveAt: string;
}

export interface SeedAlert {
	id: string;
	stationId: string;
	bedId: string;
	observationId: string;
	severity: 'normal' | 'warning' | 'critical';
	code: string;
	value: string;
	unit: string;
	acknowledgedBy: string | null;
	acknowledgedAt: string | null;
}

export interface SeedAppointment {
	id: string;
	patientId: string;
	stationId: string;
	scheduledAt: string;
	status: 'booked' | 'arrived';
	reason: string;
	triageUrgency: number;
	arrivedAt: string | null;
}

export interface SeedWaitingRoomEvent {
	stationId: string;
	seq: number;
	eventType: 'queue';
	payload: {
		appointmentId: string;
		patientId: string;
		triageUrgency: number;
		arrivedAt: string;
	};
}

export interface SeedProvider {
	id: string;
	naturalKey: string;
	version: number;
	eventId: string;
	eventTime: string;
	contentHash: string;
	ico: string;
	placeOfCareId: string;
	name: string;
	legalName: string | null;
	providerType: string;
	specialties: string[];
	careForms: string[];
	address: Record<string, unknown>;
	geo: Record<string, unknown> | null;
	contacts: Record<string, unknown>;
	attribution: Record<string, unknown>;
}

export interface LocalSeedDataset {
	beds: SeedBed[];
	patients: SeedPatient[];
	encounters: SeedEncounter[];
	observations: SeedObservation[];
	alerts: SeedAlert[];
	appointments: SeedAppointment[];
	waitingRoomEvents: SeedWaitingRoomEvent[];
	providers: SeedProvider[];
}

interface ProviderUpsertedFixture {
	id: string;
	time: string;
	data: {
		natural_key: string;
		version: number;
		content_hash: string;
		provider: {
			ico: string;
			place_of_care_id: string;
			name: string;
			legal_name?: string;
			provider_type: string;
			specialties: string[];
			care_forms?: string[];
			address: Record<string, unknown>;
			geo?: Record<string, unknown>;
			contacts?: Record<string, unknown>;
		};
		attribution: Record<string, unknown>;
	};
}

const BED_IDS = [
	'10000000-0000-4000-8000-000000000001',
	'10000000-0000-4000-8000-000000000002',
	'10000000-0000-4000-8000-000000000003',
	'10000000-0000-4000-8000-000000000004',
] as const;

const PATIENT_IDS = {
	demo: DEMO_PATIENT_ID,
	novak: '20000000-0000-4000-8000-000000000002',
	kralova: '20000000-0000-4000-8000-000000000003',
	svoboda: '20000000-0000-4000-8000-000000000004',
} as const;

const ENCOUNTER_IDS = {
	novakActive: '30000000-0000-4000-8000-000000000001',
	kralovaFinished: '30000000-0000-4000-8000-000000000002',
} as const;

const OBSERVATION_IDS = {
	novakSpo2Low: '40000000-0000-4000-8000-000000000001',
	novakHrHigh: '40000000-0000-4000-8000-000000000002',
	kralovaBpHigh: '40000000-0000-4000-8000-000000000003',
	kralovaTempNormal: '40000000-0000-4000-8000-000000000004',
	svobodaHrNormal: '40000000-0000-4000-8000-000000000005',
	demoSpo2Normal: '40000000-0000-4000-8000-000000000006',
} as const;

const ALERT_IDS = {
	criticalSpo2: '50000000-0000-4000-8000-000000000001',
	warningHr: '50000000-0000-4000-8000-000000000002',
	ackedBp: '50000000-0000-4000-8000-000000000003',
} as const;

const APPOINTMENT_IDS = {
	demoBooked: '60000000-0000-4000-8000-000000000001',
	novakArrived: '60000000-0000-4000-8000-000000000002',
	svobodaArrived: '60000000-0000-4000-8000-000000000003',
} as const;

const PROVIDER_IDS = ['70000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000002'] as const;

function alignTo30MinSlot(date: Date): string {
	const ms = Math.ceil(date.getTime() / 1_800_000) * 1_800_000;
	return new Date(ms).toISOString();
}

export function loadDirectoryProviderFixtures(): SeedProvider[] {
	const base = new URL('../apps/functions/directory-consumer/examples/provider.upserted/', import.meta.url);
	const files = ['vfn-praha.json', 'fn-motol-minimal.json'] as const;
	return files.map((file, idx) => {
		const raw = JSON.parse(readFileSync(new URL(file, base), 'utf8')) as ProviderUpsertedFixture;
		const p = raw.data.provider;
		return {
			id: PROVIDER_IDS[idx]!,
			naturalKey: raw.data.natural_key,
			version: raw.data.version,
			eventId: raw.id,
			eventTime: raw.time,
			contentHash: raw.data.content_hash,
			ico: p.ico,
			placeOfCareId: p.place_of_care_id,
			name: p.name,
			legalName: p.legal_name ?? null,
			providerType: p.provider_type,
			specialties: p.specialties,
			careForms: p.care_forms ?? [],
			address: p.address,
			geo: p.geo ?? null,
			contacts: p.contacts ?? {},
			attribution: raw.data.attribution,
		};
	});
}

export function buildLocalSeedData(now = new Date('2026-12-15T12:00:00.000Z')): LocalSeedDataset {
	const slot1 = alignTo30MinSlot(new Date(now.getTime() + 60 * 60 * 1000));
	const slot2 = alignTo30MinSlot(new Date(now.getTime() + 90 * 60 * 1000));
	const slot3 = alignTo30MinSlot(new Date(now.getTime() + 24 * 60 * 60 * 1000));
	const arrived1 = new Date(now.getTime() - 12 * 60 * 1000).toISOString();
	const arrived2 = new Date(now.getTime() - 5 * 60 * 1000).toISOString();

	return {
		beds: [
			{ id: BED_IDS[0], stationId: DEMO_STATION_ID, label: 'Bed 1', status: 'occupied' },
			{ id: BED_IDS[1], stationId: DEMO_STATION_ID, label: 'Bed 2', status: 'occupied' },
			{ id: BED_IDS[2], stationId: DEMO_STATION_ID, label: 'Bed 3', status: 'occupied' },
			{ id: BED_IDS[3], stationId: DEMO_STATION_ID, label: 'Bed 4', status: 'idle' },
		],
		patients: [
			{ id: PATIENT_IDS.demo, name: 'Demo Patient', birthDate: '1990-01-01' },
			{ id: PATIENT_IDS.novak, name: 'Jan Novak', birthDate: '1968-04-19' },
			{ id: PATIENT_IDS.kralova, name: 'Eva Kralova', birthDate: '1975-11-03' },
			{ id: PATIENT_IDS.svoboda, name: 'Petr Svoboda', birthDate: '1983-07-22' },
		],
		encounters: [
			{
				id: ENCOUNTER_IDS.novakActive,
				patientId: PATIENT_IDS.novak,
				status: 'in-progress',
				classCode: 'IMP',
				reason: 'Post-operative respiratory monitoring',
				startedAt: new Date(now.getTime() - 45 * 60 * 1000).toISOString(),
				endedAt: null,
			},
			{
				id: ENCOUNTER_IDS.kralovaFinished,
				patientId: PATIENT_IDS.kralova,
				status: 'finished',
				classCode: 'AMB',
				reason: 'Hypertension follow-up',
				startedAt: new Date(now.getTime() - 180 * 60 * 1000).toISOString(),
				endedAt: new Date(now.getTime() - 150 * 60 * 1000).toISOString(),
			},
		],
		observations: [
			{
				id: OBSERVATION_IDS.novakSpo2Low,
				patientId: PATIENT_IDS.novak,
				encounterId: ENCOUNTER_IDS.novakActive,
				code: 'oxygen-saturation',
				value: '88',
				unit: '%',
				status: 'final',
				effectiveAt: new Date(now.getTime() - 4 * 60 * 1000).toISOString(),
			},
			{
				id: OBSERVATION_IDS.novakHrHigh,
				patientId: PATIENT_IDS.novak,
				encounterId: ENCOUNTER_IDS.novakActive,
				code: 'heart-rate',
				value: '118',
				unit: '/min',
				status: 'final',
				effectiveAt: new Date(now.getTime() - 3 * 60 * 1000).toISOString(),
			},
			{
				id: OBSERVATION_IDS.kralovaBpHigh,
				patientId: PATIENT_IDS.kralova,
				encounterId: ENCOUNTER_IDS.kralovaFinished,
				code: 'systolic-bp',
				value: '168',
				unit: 'mmHg',
				status: 'final',
				effectiveAt: new Date(now.getTime() - 165 * 60 * 1000).toISOString(),
			},
			{
				id: OBSERVATION_IDS.kralovaTempNormal,
				patientId: PATIENT_IDS.kralova,
				encounterId: ENCOUNTER_IDS.kralovaFinished,
				code: 'body-temperature',
				value: '36.9',
				unit: 'Cel',
				status: 'final',
				effectiveAt: new Date(now.getTime() - 160 * 60 * 1000).toISOString(),
			},
			{
				id: OBSERVATION_IDS.svobodaHrNormal,
				patientId: PATIENT_IDS.svoboda,
				encounterId: null,
				code: 'heart-rate',
				value: '74',
				unit: '/min',
				status: 'final',
				effectiveAt: new Date(now.getTime() - 10 * 60 * 1000).toISOString(),
			},
			{
				id: OBSERVATION_IDS.demoSpo2Normal,
				patientId: PATIENT_IDS.demo,
				encounterId: null,
				code: 'oxygen-saturation',
				value: '98',
				unit: '%',
				status: 'final',
				effectiveAt: new Date(now.getTime() - 20 * 60 * 1000).toISOString(),
			},
		],
		alerts: [
			{
				id: ALERT_IDS.criticalSpo2,
				stationId: DEMO_STATION_ID,
				bedId: BED_IDS[0],
				observationId: OBSERVATION_IDS.novakSpo2Low,
				severity: 'critical',
				code: 'oxygen-saturation',
				value: '88',
				unit: '%',
				acknowledgedBy: null,
				acknowledgedAt: null,
			},
			{
				id: ALERT_IDS.warningHr,
				stationId: DEMO_STATION_ID,
				bedId: BED_IDS[1],
				observationId: OBSERVATION_IDS.novakHrHigh,
				severity: 'warning',
				code: 'heart-rate',
				value: '118',
				unit: '/min',
				acknowledgedBy: null,
				acknowledgedAt: null,
			},
			{
				id: ALERT_IDS.ackedBp,
				stationId: DEMO_STATION_ID,
				bedId: BED_IDS[2],
				observationId: OBSERVATION_IDS.kralovaBpHigh,
				severity: 'warning',
				code: 'systolic-bp',
				value: '168',
				unit: 'mmHg',
				acknowledgedBy: 'doctor@teleward.local',
				acknowledgedAt: new Date(now.getTime() - 120 * 60 * 1000).toISOString(),
			},
		],
		appointments: [
			{
				id: APPOINTMENT_IDS.novakArrived,
				patientId: PATIENT_IDS.novak,
				stationId: DEMO_STATION_ID,
				scheduledAt: slot1,
				status: 'arrived',
				reason: 'Shortness of breath triage',
				triageUrgency: 2,
				arrivedAt: arrived1,
			},
			{
				id: APPOINTMENT_IDS.svobodaArrived,
				patientId: PATIENT_IDS.svoboda,
				stationId: DEMO_STATION_ID,
				scheduledAt: slot2,
				status: 'arrived',
				reason: 'Post-discharge vitals check',
				triageUrgency: 3,
				arrivedAt: arrived2,
			},
			{
				id: APPOINTMENT_IDS.demoBooked,
				patientId: PATIENT_IDS.demo,
				stationId: DEMO_STATION_ID,
				scheduledAt: slot3,
				status: 'booked',
				reason: 'Routine tele-ICU follow-up',
				triageUrgency: 4,
				arrivedAt: null,
			},
		],
		waitingRoomEvents: [
			{
				stationId: DEMO_STATION_ID,
				seq: 1,
				eventType: 'queue',
				payload: {
					appointmentId: APPOINTMENT_IDS.novakArrived,
					patientId: PATIENT_IDS.novak,
					triageUrgency: 2,
					arrivedAt: arrived1,
				},
			},
			{
				stationId: DEMO_STATION_ID,
				seq: 2,
				eventType: 'queue',
				payload: {
					appointmentId: APPOINTMENT_IDS.svobodaArrived,
					patientId: PATIENT_IDS.svoboda,
					triageUrgency: 3,
					arrivedAt: arrived2,
				},
			},
		],
		providers: loadDirectoryProviderFixtures(),
	};
}

export async function seedLocalDatabase(
	databaseUrl: string,
	patientSubject: string,
	now = new Date(),
): Promise<{ inserted: Record<string, number> }> {
	const config = localDatabaseConfig(databaseUrl);
	await seedDemoPatient(databaseUrl, patientSubject);
	const data = buildLocalSeedData(now);
	const inserted: Record<string, number> = {
		beds: 0,
		patients: 0,
		encounters: 0,
		observations: 0,
		alerts: 0,
		appointments: 0,
		waitingRoomEvents: 0,
		providers: 0,
	};

	const client = new Client(config);
	await client.connect();
	try {
		await client.query('BEGIN');
		for (const bed of data.beds) {
			const res = await client.query(
				'INSERT INTO monitoring_beds (id, station_id, label, status) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
				[bed.id, bed.stationId, bed.label, bed.status],
			);
			inserted['beds']! += res.rowCount ?? 0;
		}
		for (const patient of data.patients) {
			const res = await client.query(
				'INSERT INTO clinical_patients (id, name, birth_date) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING',
				[patient.id, patient.name, patient.birthDate],
			);
			inserted['patients']! += res.rowCount ?? 0;
		}
		for (const encounter of data.encounters) {
			const res = await client.query(
				'INSERT INTO clinical_encounters (id, patient_id, status, class_code, reason, started_at, ended_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING',
				[
					encounter.id,
					encounter.patientId,
					encounter.status,
					encounter.classCode,
					encounter.reason,
					encounter.startedAt,
					encounter.endedAt,
				],
			);
			inserted['encounters']! += res.rowCount ?? 0;
		}
		for (const obs of data.observations) {
			const res = await client.query(
				'INSERT INTO clinical_observations (id, patient_id, encounter_id, code, value, unit, status, effective_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING',
				[obs.id, obs.patientId, obs.encounterId, obs.code, obs.value, obs.unit, obs.status, obs.effectiveAt],
			);
			inserted['observations']! += res.rowCount ?? 0;
		}
		for (const alert of data.alerts) {
			const res = await client.query(
				'INSERT INTO monitoring_alerts (id, station_id, bed_id, observation_id, severity, code, value, unit, acknowledged_by, acknowledged_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (id) DO NOTHING',
				[
					alert.id,
					alert.stationId,
					alert.bedId,
					alert.observationId,
					alert.severity,
					alert.code,
					alert.value,
					alert.unit,
					alert.acknowledgedBy,
					alert.acknowledgedAt,
				],
			);
			inserted['alerts']! += res.rowCount ?? 0;
		}
		for (const appt of data.appointments) {
			const res = await client.query(
				'INSERT INTO scheduling_appointments (id, patient_id, station_id, scheduled_at, status, reason, triage_urgency, arrived_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING',
				[
					appt.id,
					appt.patientId,
					appt.stationId,
					appt.scheduledAt,
					appt.status,
					appt.reason,
					appt.triageUrgency,
					appt.arrivedAt,
				],
			);
			inserted['appointments']! += res.rowCount ?? 0;
		}
		for (const evt of data.waitingRoomEvents) {
			const res = await client.query(
				'INSERT INTO scheduling_waiting_room_events (station_id, seq, event_type, payload) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (station_id, seq) DO NOTHING',
				[evt.stationId, evt.seq, evt.eventType, JSON.stringify(evt.payload)],
			);
			inserted['waitingRoomEvents']! += res.rowCount ?? 0;
		}
		await client.query(
			'INSERT INTO scheduling_waiting_room_counters (station_id, last_seq) VALUES ($1, $2) ON CONFLICT (station_id) DO UPDATE SET last_seq = GREATEST(scheduling_waiting_room_counters.last_seq, EXCLUDED.last_seq)',
			[DEMO_STATION_ID, data.waitingRoomEvents.length],
		);
		for (const provider of data.providers) {
			const res = await client.query(
				`INSERT INTO directory_providers (
					id, natural_key, version, event_id, event_time, content_hash,
					ico, place_of_care_id, name, legal_name, provider_type,
					specialties, care_forms, address, geo, contacts, attribution
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb, $16::jsonb, $17::jsonb)
				ON CONFLICT (natural_key) DO NOTHING`,
				[
					provider.id,
					provider.naturalKey,
					provider.version,
					provider.eventId,
					provider.eventTime,
					provider.contentHash,
					provider.ico,
					provider.placeOfCareId,
					provider.name,
					provider.legalName,
					provider.providerType,
					provider.specialties,
					provider.careForms,
					JSON.stringify(provider.address),
					provider.geo ? JSON.stringify(provider.geo) : null,
					JSON.stringify(provider.contacts),
					JSON.stringify(provider.attribution),
				],
			);
			inserted['providers']! += res.rowCount ?? 0;
		}
		await client.query('COMMIT');
		return { inserted };
	} catch (error) {
		await client.query('ROLLBACK');
		throw error;
	} finally {
		await client.end();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		process.loadEnvFile(new URL('../.env.local', import.meta.url));
	} catch {
		// Variables may already be present in the process environment.
	}
	const databaseUrl = process.env['DATABASE_URL'];
	if (!databaseUrl) throw new Error('Set DATABASE_URL (mise sets it for local PostgreSQL).');
	const patientSubject = process.env['E2E_PATIENT_SUB'];
	if (!patientSubject) {
		throw new Error('Set E2E_PATIENT_SUB: run `pnpm identity:bootstrap` first to write .env.local.');
	}
	const { inserted } = await seedLocalDatabase(databaseUrl, patientSubject);
	console.log('Local seed complete:', JSON.stringify(inserted));
}
