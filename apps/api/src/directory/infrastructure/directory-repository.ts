import type pg from 'pg';
import { createProvider, keysetOf, type Keyset, type Provider } from '@teleward/domain';
import { escapeLike } from '../../infrastructure/persistence/like.js';
import type { DirectoryReads, IdPage, ListFilters, ProviderPage } from '../application/ports.js';

interface ProviderRow {
	id: string;
	natural_key: string;
	name: string;
	legal_name: string | null;
	provider_type: string;
	specialties: string[];
	care_forms: string[];
	address: {
		region: string;
		district: string;
		municipality: string;
		postal_code: string;
		street?: string | null;
		house_number?: string | null;
		country_code: string;
	};
	geo: { latitude: number; longitude: number } | null;
	contacts: { phone?: string | null; email?: string | null; website?: string | null };
	attribution: {
		source_name: string;
		source_url?: string | null;
		licence: string;
		retrieved_at: string;
		acknowledgement?: { licence: string; notice_url: string; credited_to: string } | null;
	};
}

const COLUMNS =
	'id, natural_key, name, legal_name, provider_type, specialties, care_forms, address, geo, contacts, attribution';

function mapRow(row: ProviderRow): Provider {
	const { address, contacts, attribution } = row;
	return createProvider({
		id: row.id,
		naturalKey: row.natural_key,
		name: row.name,
		legalName: row.legal_name ?? null,
		providerType: row.provider_type,
		specialties: row.specialties,
		careForms: row.care_forms,
		address: {
			region: address.region,
			district: address.district,
			municipality: address.municipality,
			postalCode: address.postal_code,
			street: address.street ?? null,
			houseNumber: address.house_number ?? null,
			countryCode: address.country_code,
		},
		geo: row.geo ? { latitude: row.geo.latitude, longitude: row.geo.longitude } : null,
		contacts: { phone: contacts.phone ?? null, email: contacts.email ?? null, website: contacts.website ?? null },
		attribution: {
			sourceName: attribution.source_name,
			sourceUrl: attribution.source_url ?? null,
			licence: attribution.licence,
			retrievedAt: attribution.retrieved_at,
			acknowledgement: attribution.acknowledgement
				? {
						creditedTo: attribution.acknowledgement.credited_to,
						licence: attribution.acknowledgement.licence,
						noticeUrl: attribution.acknowledgement.notice_url,
					}
				: null,
		},
	});
}

/** Read side of the directory read model. Every query is parameterised; wildcards in user text are escaped. */
export class DirectoryRepository implements DirectoryReads {
	constructor(private readonly pool: Pick<pg.Pool, 'query'>) {}

	async list(filters: ListFilters): Promise<ProviderPage> {
		const params: unknown[] = [];
		const bind = (value: unknown) => `$${params.push(value)}`;
		const where: string[] = [];
		if (filters.search) where.push(`name ILIKE ${bind(`%${escapeLike(filters.search)}%`)} ESCAPE '\\'`);
		if (filters.specialty) where.push(`specialties @> ARRAY[${bind(filters.specialty)}]::text[]`);
		if (filters.municipality) {
			where.push(`(address->>'municipality') ILIKE ${bind(`%${escapeLike(filters.municipality)}%`)} ESCAPE '\\'`);
		}
		// The total counts every match, so it uses the filters only, never the keyset position.
		const countSql = `SELECT count(*)::int AS total FROM directory_providers ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}`;
		const countParams = [...params];

		if (filters.after) where.push(`(name, id) > (${bind(filters.after.name)}, ${bind(filters.after.id)}::uuid)`);
		const pageSql = `SELECT ${COLUMNS} FROM directory_providers ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
			 ORDER BY name, id LIMIT ${bind(filters.limit + 1)}`;
		const [page, count] = await Promise.all([
			this.pool.query<ProviderRow>(pageSql, params),
			this.pool.query<{ total: number }>(countSql, countParams),
		]);
		const hasMore = page.rows.length > filters.limit;
		const rows = hasMore ? page.rows.slice(0, filters.limit) : page.rows;
		const items = rows.map(mapRow);
		return {
			items,
			total: count.rows[0]?.total ?? 0,
			next: hasMore ? keysetOf(items[items.length - 1]!) : null,
		};
	}

	/** Ids and change times in (name, id) order, for the sitemap. */
	async listIds(options: { after?: Keyset | undefined; limit: number }): Promise<IdPage> {
		const params: unknown[] = [];
		const bind = (value: unknown) => `$${params.push(value)}`;
		const where = options.after
			? `WHERE (name, id) > (${bind(options.after.name)}, ${bind(options.after.id)}::uuid)`
			: '';
		const result = await this.pool.query<{ id: string; name: string; updated_at: Date }>(
			`SELECT id, name, updated_at FROM directory_providers ${where} ORDER BY name, id LIMIT ${bind(options.limit + 1)}`,
			params,
		);
		const hasMore = result.rows.length > options.limit;
		const rows = hasMore ? result.rows.slice(0, options.limit) : result.rows;
		return {
			items: rows.map((row) => ({ id: row.id, updatedAt: row.updated_at.toISOString() })),
			next: hasMore ? { name: rows[rows.length - 1]!.name, id: rows[rows.length - 1]!.id } : null,
		};
	}

	async get(id: string): Promise<Provider | null> {
		const result = await this.pool.query<ProviderRow>(`SELECT ${COLUMNS} FROM directory_providers WHERE id = $1`, [id]);
		const row = result.rows[0];
		return row ? mapRow(row) : null;
	}
}
