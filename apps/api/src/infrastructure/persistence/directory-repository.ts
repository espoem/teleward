import type pg from 'pg';
import * as z from 'zod/mini';

/** The public shape of a provider: camelCase, built from the snake_case JSON the contract stores. */
export interface DirectoryProvider {
	id: string;
	naturalKey: string;
	name: string;
	legalName: string | null;
	providerType: string;
	specialties: string[];
	careForms: string[];
	address: {
		region: string;
		district: string;
		municipality: string;
		postalCode: string;
		street: string | null;
		houseNumber: string | null;
		countryCode: string;
	};
	geo: { latitude: number; longitude: number } | null;
	contacts: { phone: string | null; email: string | null; website: string | null };
	attribution: { sourceName: string; sourceUrl: string | null; licence: string; retrievedAt: string };
}

export interface Keyset {
	name: string;
	id: string;
}

export interface ListFilters {
	search?: string | undefined;
	specialty?: string | undefined;
	municipality?: string | undefined;
	after?: Keyset | undefined;
	limit: number;
}

export interface DirectoryPage {
	items: DirectoryProvider[];
	/** Providers matching the filters, not the rows in this page. */
	total: number;
	nextCursor: string | null;
}

export interface IdPage {
	items: { id: string; updatedAt: string }[];
	nextCursor: string | null;
}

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
	attribution: { source_name: string; source_url?: string | null; licence: string; retrieved_at: string };
}

const COLUMNS =
	'id, natural_key, name, legal_name, provider_type, specialties, care_forms, address, geo, contacts, attribution';

const CursorPayload = z.tuple([z.string().check(z.maxLength(1000)), z.uuid()]);

/** Escapes LIKE wildcards so user text matches literally. Pair every use with `ESCAPE '\'`. */
export function escapeLike(value: string): string {
	return value.replace(/[\\%_]/g, '\\$&');
}

function encodeCursor(row: { name: string; id: string }): string {
	return Buffer.from(JSON.stringify([row.name, row.id])).toString('base64url');
}

function mapRow(row: ProviderRow): DirectoryProvider {
	const { address, contacts, attribution } = row;
	return {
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
		},
	};
}

/** Read side of the directory read model. Every query is parameterised; wildcards in user text are escaped. */
export class DirectoryRepository {
	constructor(private readonly pool: Pick<pg.Pool, 'query'>) {}

	/** Returns null for a cursor that this repository did not issue. */
	decodeCursor(token: string): Keyset | null {
		try {
			const parsed = z.safeParse(CursorPayload, JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
			return parsed.success ? { name: parsed.data[0], id: parsed.data[1] } : null;
		} catch {
			return null;
		}
	}

	async list(filters: ListFilters): Promise<DirectoryPage> {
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
		return {
			items: rows.map(mapRow),
			total: count.rows[0]?.total ?? 0,
			nextCursor: hasMore ? encodeCursor(rows[rows.length - 1]!) : null,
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
			nextCursor: hasMore ? encodeCursor(rows[rows.length - 1]!) : null,
		};
	}

	async get(id: string): Promise<DirectoryProvider | null> {
		const result = await this.pool.query<ProviderRow>(`SELECT ${COLUMNS} FROM directory_providers WHERE id = $1`, [id]);
		const row = result.rows[0];
		return row ? mapRow(row) : null;
	}
}
