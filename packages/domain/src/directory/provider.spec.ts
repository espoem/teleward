import {
	createProvider,
	keysetOf,
	pageSizeOf,
	PROVIDER_PAGE_SIZE,
	SITEMAP_PAGE_SIZE,
	type Provider,
} from './provider.js';

const fields = (): Provider => ({
	id: '0198a0f0-0000-7000-8000-000000000010',
	naturalKey: 'nrpzs-1',
	name: 'Poliklinika Praha',
	legalName: null,
	providerType: 'Poliklinika',
	specialties: ['cardiology'],
	careForms: ['outpatient'],
	address: {
		region: 'Praha',
		district: 'Praha',
		municipality: 'Praha',
		postalCode: '11000',
		street: null,
		houseNumber: null,
		countryCode: 'CZ',
	},
	geo: { latitude: 50.08, longitude: 14.42 },
	contacts: { phone: null, email: null, website: null },
	attribution: {
		sourceName: 'NRPZS',
		sourceUrl: null,
		licence: 'CC BY 4.0',
		retrievedAt: '2026-12-01T00:00:00Z',
		acknowledgement: null,
	},
});

describe('createProvider', () => {
	it('is deeply frozen', () => {
		const provider = createProvider(fields());
		expect(Object.isFrozen(provider)).toBe(true);
		expect(Object.isFrozen(provider.specialties)).toBe(true);
		expect(Object.isFrozen(provider.address)).toBe(true);
		expect(Object.isFrozen(provider.geo)).toBe(true);
		expect(() => {
			(provider.address as { municipality: string }).municipality = 'Brno';
		}).toThrow(TypeError);
	});

	it('does not follow a later change to the caller’s input', () => {
		const input = fields() as { -readonly [K in keyof Provider]: Provider[K] };
		const provider = createProvider(input);
		input.name = 'Changed';
		(input.specialties as string[]).push('oncology');
		(input.address as { street: string | null }).street = 'Nowhere 1';
		expect(provider.name).toBe('Poliklinika Praha');
		expect(provider.specialties).toEqual(['cardiology']);
		expect(provider.address.street).toBeNull();
	});

	it('rejects empty identifiers, out-of-range geo coordinates, and invalid retrievedAt', () => {
		expect(() => createProvider({ ...fields(), name: '   ' })).toThrow('non-empty');
		expect(() => createProvider({ ...fields(), geo: { latitude: 95, longitude: 14 } })).toThrow(RangeError);
		expect(() => createProvider({ ...fields(), geo: { latitude: 50, longitude: -181 } })).toThrow(RangeError);
		expect(() =>
			createProvider({ ...fields(), attribution: { ...fields().attribution, retrievedAt: 'not-a-date' } }),
		).toThrow('ISO timestamp');
	});
});

describe('keysetOf', () => {
	it('is the (name, id) position of a Provider', () => {
		expect(keysetOf(fields())).toEqual({ name: 'Poliklinika Praha', id: '0198a0f0-0000-7000-8000-000000000010' });
	});
});

describe('pageSizeOf', () => {
	it.each([
		[undefined, PROVIDER_PAGE_SIZE, 20],
		[10, PROVIDER_PAGE_SIZE, 10],
		[0, PROVIDER_PAGE_SIZE, 1],
		[-5, PROVIDER_PAGE_SIZE, 1],
		[51, PROVIDER_PAGE_SIZE, 50],
		[undefined, SITEMAP_PAGE_SIZE, 1000],
		[999_999, SITEMAP_PAGE_SIZE, 5000],
	] as const)('%s under %o is %d', (requested, policy, expected) => {
		expect(pageSizeOf(requested, policy)).toBe(expected);
	});
});
