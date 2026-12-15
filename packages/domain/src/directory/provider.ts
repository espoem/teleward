// Directory: a healthcare provider as the public search shows it. The Directory read model is built from the
// `provider.upserted` events proxyloom publishes (ADR 0008), so this context raises no events of its own: it reads.
import { deepFreeze } from '../shared/deep-freeze.js';
import type { JsonValue } from '../shared/domain-event.js';

export interface Address {
	readonly region: string;
	readonly district: string;
	readonly municipality: string;
	readonly postalCode: string;
	readonly street: string | null;
	readonly houseNumber: string | null;
	readonly countryCode: string;
}

export interface GeoPoint {
	readonly latitude: number;
	readonly longitude: number;
}

export interface Contacts {
	readonly phone: string | null;
	readonly email: string | null;
	readonly website: string | null;
}

/** The licence notice a record must be shown with: who is credited, under which licence, and where its text is. */
export interface SourceNotice {
	readonly creditedTo: string;
	readonly licence: string;
	readonly noticeUrl: string;
}

/** Where the record came from and under which licence it may be shown (NRPZS is CC BY 4.0). */
export interface Attribution {
	readonly sourceName: string;
	readonly sourceUrl: string | null;
	readonly licence: string;
	readonly retrievedAt: string;
	/** Present on records from contracts 0.2.0 on; null on older ones. */
	readonly acknowledgement: SourceNotice | null;
}

export interface Provider {
	readonly id: string;
	/** The id the upstream register gives it; the read model keys on it. */
	readonly naturalKey: string;
	readonly name: string;
	readonly legalName: string | null;
	readonly providerType: string;
	readonly specialties: readonly string[];
	readonly careForms: readonly string[];
	readonly address: Address;
	readonly geo: GeoPoint | null;
	readonly contacts: Contacts;
	readonly attribution: Attribution;
}

/**
 * The one way a Provider is made: a deep copy, deeply frozen, so a caller that keeps its input cannot change what the
 * Directory shows. Every part is a plain JSON value (strings, numbers, null, arrays, objects).
 */
export function createProvider(fields: Provider): Provider {
	if (!fields.id.trim() || !fields.naturalKey.trim() || !fields.name.trim()) {
		throw new Error('Provider id, naturalKey, and name must be non-empty.');
	}
	if (fields.geo) {
		const { latitude, longitude } = fields.geo;
		if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
			throw new RangeError('Provider geo.latitude must be between -90 and 90.');
		}
		if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
			throw new RangeError('Provider geo.longitude must be between -180 and 180.');
		}
	}
	if (Number.isNaN(Date.parse(fields.attribution.retrievedAt))) {
		throw new Error('Provider attribution.retrievedAt must be a valid ISO timestamp.');
	}
	return deepFreeze(structuredClone(fields) as unknown as JsonValue) as unknown as Provider;
}

/** The position after one Provider in the (name, id) order the Directory lists in. */
export interface Keyset {
	readonly name: string;
	readonly id: string;
}

export const keysetOf = (provider: Pick<Provider, 'name' | 'id'>): Keyset => ({ name: provider.name, id: provider.id });

/** A page size policy: what a request gets when it names none, and the most it may ask for. */
export interface PageSizePolicy {
	readonly default: number;
	readonly max: number;
}

export const PROVIDER_PAGE_SIZE: PageSizePolicy = Object.freeze({ default: 20, max: 50 });
/** The sitemap walks every provider by id, so its pages are large. */
export const SITEMAP_PAGE_SIZE: PageSizePolicy = Object.freeze({ default: 1000, max: 5000 });

/** The size a request gets: its own, kept between 1 and the policy's maximum, or the policy's default. */
export function pageSizeOf(requested: number | undefined, policy: PageSizePolicy): number {
	return requested === undefined ? policy.default : Math.max(1, Math.min(requested, policy.max));
}
