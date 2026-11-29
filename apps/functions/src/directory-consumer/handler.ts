import { Pool } from 'pg';
import { Ajv2020 } from 'ajv/dist/2020.js';
import * as z from 'zod/mini';
import { providerUpsertedV1Schema } from '@espoem/proxyloom-contracts';
import type { ProviderUpsertedEvent } from '@espoem/proxyloom-contracts';

const urlSchema = z.url();

export interface SqsRecord {
	body: string;
}

export interface SqsEvent {
	Records?: SqsRecord[];
}

export interface HandlerResult {
	processed: number;
	skipped: number;
}

let pool: Pool | undefined;

function getPool(): Pool {
	if (!pool) {
		const connectionString = process.env.DATABASE_URL;
		if (!connectionString) throw new Error('DATABASE_URL is not set');
		pool = new Pool({ connectionString });
		pool.on('error', (error) => console.error('directory consumer pool error:', error.message));
	}
	return pool;
}

export function createValidator() {
	const ajv = new Ajv2020({ allErrors: true, strict: false });
	ajv.addFormat('uri', (value) => z.safeParse(urlSchema, value).success);
	ajv.addFormat('date-time', (value) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value));
	const validate = ajv.compile(providerUpsertedV1Schema);
	return (candidate: unknown): candidate is ProviderUpsertedEvent => {
		return validate(candidate) === true;
	};
}

const validateEvent = createValidator();

export async function upsertProvider(event: ProviderUpsertedEvent): Promise<boolean> {
	const data = event.data;
	const p = data.provider;
	const client = getPool();
	const result = await client.query(
		`INSERT INTO directory_providers
		 (natural_key, version, content_hash, ico, place_of_care_id, name, legal_name, provider_type, specialties, care_forms, address, geo, contacts, attribution, updated_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now())
		 ON CONFLICT (natural_key) DO UPDATE SET
		   version = EXCLUDED.version,
		   content_hash = EXCLUDED.content_hash,
		   ico = EXCLUDED.ico,
		   place_of_care_id = EXCLUDED.place_of_care_id,
		   name = EXCLUDED.name,
		   legal_name = EXCLUDED.legal_name,
		   provider_type = EXCLUDED.provider_type,
		   specialties = EXCLUDED.specialties,
		   care_forms = EXCLUDED.care_forms,
		   address = EXCLUDED.address,
		   geo = EXCLUDED.geo,
		   contacts = EXCLUDED.contacts,
		   attribution = EXCLUDED.attribution,
		   updated_at = now()
		 WHERE directory_providers.content_hash <> EXCLUDED.content_hash
		 RETURNING id`,
		[
			data.natural_key,
			data.version,
			data.content_hash,
			p.ico,
			p.place_of_care_id,
			p.name,
			p.legal_name ?? null,
			p.provider_type,
			p.specialties,
			p.care_forms ?? [],
			JSON.stringify(p.address),
			p.geo ? JSON.stringify(p.geo) : null,
			JSON.stringify(p.contacts),
			JSON.stringify(data.attribution),
		],
	);
	return (result.rowCount ?? 0) > 0;
}

export async function handleEvent(event: unknown): Promise<boolean> {
	if (!validateEvent(event)) {
		throw new Error('provider.upserted event failed contract validation');
	}
	return upsertProvider(event);
}

export async function handler(event: SqsEvent): Promise<HandlerResult> {
	const records = event.Records ?? [];
	let processed = 0;
	let skipped = 0;
	for (const record of records) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(record.body);
		} catch {
			throw new Error('invalid JSON in SQS record body');
		}
		const changed = await handleEvent(parsed);
		if (changed) processed += 1;
		else skipped += 1;
	}
	return { processed, skipped };
}

export default handler;
