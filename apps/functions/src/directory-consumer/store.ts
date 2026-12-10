import type { Pool } from 'pg';
import type { ProviderUpsertedEvent } from './contract.js';

export type Queryable = Pick<Pool, 'query'>;

/**
 * Upserts one provider into the read model. The row is replaced only by a strictly newer event,
 * ordered by (version, event time, content hash). The hash is the final tie-break so two events with
 * the same version and time converge on one winner whatever the arrival order. An exact redelivery
 * and an older event both leave the row untouched and report `stale`.
 */
export async function upsertProvider(db: Queryable, event: ProviderUpsertedEvent): Promise<'applied' | 'stale'> {
	const { data } = event;
	const provider = data.provider;
	const { attribution, acknowledgement } = data;
	// The CC BY 4.0 notice (contracts 0.2.0) is kept beside the provenance it belongs to. Events from 0.1.0 have none.
	const storedAttribution = {
		source_name: attribution.source_name,
		source_url: attribution.source_url ?? null,
		licence: attribution.licence,
		retrieved_at: attribution.retrieved_at,
		acknowledgement: acknowledgement
			? {
					source: acknowledgement.source,
					licence: acknowledgement.licence,
					notice_url: acknowledgement.notice_url,
					credited_to: acknowledgement.credited_to,
				}
			: null,
	};
	const result = await db.query(
		`INSERT INTO directory_providers
		 (natural_key, version, event_id, event_time, content_hash, ico, place_of_care_id, name, legal_name,
		  provider_type, specialties, care_forms, address, geo, contacts, attribution, updated_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,now())
		 ON CONFLICT (natural_key) DO UPDATE SET
		   version = EXCLUDED.version,
		   event_id = EXCLUDED.event_id,
		   event_time = EXCLUDED.event_time,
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
		 WHERE (directory_providers.version, directory_providers.event_time, directory_providers.content_hash)
		     < (EXCLUDED.version, EXCLUDED.event_time, EXCLUDED.content_hash)
		 RETURNING id`,
		[
			data.natural_key,
			data.version,
			event.id,
			event.time,
			data.content_hash,
			provider.ico,
			provider.place_of_care_id,
			provider.name,
			provider.legal_name ?? null,
			provider.provider_type,
			provider.specialties,
			provider.care_forms ?? [],
			JSON.stringify(provider.address),
			provider.geo ? JSON.stringify(provider.geo) : null,
			// contacts is optional in the contract but NOT NULL in the read model; no contacts is an empty object.
			JSON.stringify(provider.contacts ?? {}),
			JSON.stringify(storedAttribution),
		],
	);
	return (result.rowCount ?? 0) > 0 ? 'applied' : 'stale';
}
