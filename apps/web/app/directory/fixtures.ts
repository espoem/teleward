import type { DirectoryProvider } from './types';

export const provider: DirectoryProvider = {
	id: '11111111-1111-4111-8111-111111111111',
	naturalKey: 'nrpzs:00064203:1000099999',
	name: 'Fakultní nemocnice v Motole',
	legalName: null,
	providerType: 'Fakultní nemocnice',
	specialties: ['pediatrie'],
	careForms: [],
	address: {
		region: 'Hlavní město Praha',
		district: 'Hlavní město Praha',
		municipality: 'Praha',
		postalCode: '15006',
		street: 'V Úvalu',
		houseNumber: '84',
		countryCode: 'CZ',
	},
	geo: { latitude: 50.0755, longitude: 14.3398 },
	contacts: { phone: '+420 224 431 111', email: null, website: 'https://www.fnmotol.cz/' },
	attribution: {
		sourceName: 'NRPZS (ÚZIS ČR)',
		sourceUrl: null,
		licence: 'CC BY 4.0',
		retrievedAt: '2026-11-28T12:10:00+01:00',
		acknowledgement: {
			creditedTo: 'ÚZIS ČR',
			licence: 'CC BY 4.0',
			noticeUrl: 'https://creativecommons.org/licenses/by/4.0/',
		},
	},
};

export const practice: DirectoryProvider = {
	...provider,
	id: '22222222-2222-4222-8222-222222222222',
	providerType: 'Samostatná ordinace praktického lékaře pro dospělé',
};

export const XSS_NAME = 'X</script><script>alert(document.cookie)</script>\u2028&';
