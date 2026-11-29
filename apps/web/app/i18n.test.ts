import { describe, expect, it } from 'vitest';
import { detectLocale, messages } from './i18n';

describe('detectLocale', () => {
	it.each([
		[['cs-CZ', 'en-US'], 'cs'],
		[['en-GB'], 'en'],
		[['de-DE', 'cs'], 'cs'],
		[['CS'], 'cs'],
		[[], 'en'],
		[['de-DE', 'fr'], 'en'],
		[['cs\n'], 'en'],
		[['c s'], 'en'],
		[['\u0000cs'], 'en'],
		[['cs\u0001'], 'en'],
		[['\u0085cs'], 'en'],
		[['cs\u007f'], 'en'],
		[['   '], 'en'],
		[[''], 'en'],
	] as const)('%j gives %s', (languages, expected) => {
		expect(detectLocale(languages)).toBe(expected);
	});
});

describe('messages', () => {
	it('gives Czech and English the same keys', () => {
		expect(Object.keys(messages.cs).toSorted()).toEqual(Object.keys(messages.en).toSorted());
	});

	it('pluralises the Alert count per language', () => {
		expect([0, 1, 2, 5].map(messages.en.alertCount)).toEqual([
			'0 active alerts',
			'1 active alert',
			'2 active alerts',
			'5 active alerts',
		]);
		expect([0, 1, 2, 5].map(messages.cs.alertCount)).toEqual([
			'0 aktivních upozornění',
			'1 aktivní upozornění',
			'2 aktivní upozornění',
			'5 aktivních upozornění',
		]);
	});
});
