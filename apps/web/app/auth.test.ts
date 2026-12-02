import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSession } from '~/auth';
import { completeSignInWith, resetSession } from '~/test-support/sign-in';

afterEach(() => {
	resetSession();
	vi.unstubAllGlobals();
	sessionStorage.clear();
});

describe('sign-in claims', () => {
	it('accepts exactly one known role group', async () => {
		await completeSignInWith({ 'cognito:groups': ['nurse'], email: 'n@teleward.local' });
		expect(getSession()).toMatchObject({ role: 'nurse', email: 'n@teleward.local' });
	});

	it('takes the role group and ignores Station groups beside it', async () => {
		await completeSignInWith({ 'cognito:groups': ['station-icu-1', 'doctor', 'station-ward-b'] });
		expect(getSession()).toMatchObject({ role: 'doctor' });
	});

	it.each([
		['no groups', []],
		['only a Station group', ['station-icu-1']],
		['two role groups beside a Station group', ['doctor', 'station-icu-1', 'nurse']],
		['a group over 128 characters', ['doctor', 'a'.repeat(129)]],
		['more than 100 groups', ['doctor', ...Array.from({ length: 100 }, (_, i) => `g${i}`)]],
		['several groups', ['doctor', 'nurse']],
		['the same group twice', ['doctor', 'doctor']],
		['an unknown role', ['admin']],
		['an upper-case variant', ['Doctor']],
		['a trailing space', ['doctor ']],
		['a leading space', [' doctor']],
		['a trailing newline', ['doctor\n']],
		['a NUL inside', ['doc\u0000tor']],
		['a C0 control', ['doctor\u0001']],
		['a C1 control', ['\u0085doctor']],
		['a DEL', ['doctor\u007f']],
		['an empty string', ['']],
		['whitespace only', [' ']],
		['a prototype key', ['constructor']],
		['a string instead of an array', 'doctor'],
		['null', null],
		['a number', 1],
		['an object', { 0: 'doctor' }],
	])('fails closed for %s', async (_name, groups) => {
		await expect(completeSignInWith({ 'cognito:groups': groups })).rejects.toBeInstanceOf(Error);
		expect(getSession()).toBeUndefined();
	});

	it('fails closed when the claim is missing', async () => {
		await expect(completeSignInWith({})).rejects.toBeInstanceOf(Error);
		expect(getSession()).toBeUndefined();
	});

	it('removes the pending sign-in on every outcome', async () => {
		await expect(completeSignInWith({ 'cognito:groups': [] })).rejects.toBeInstanceOf(Error);
		expect(sessionStorage.getItem('teleward.sign-in')).toBeNull();
	});
});
