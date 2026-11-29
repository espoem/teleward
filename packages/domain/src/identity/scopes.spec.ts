import { normalizeScope, scopesOfClaim } from './scopes.js';

describe('normalizeScope', () => {
	it('strips the resource server prefix', () => {
		expect(normalizeScope('teleward/user/*.read', 'teleward')).toBe('user/*.read');
		expect(normalizeScope('teleward/launch', 'teleward')).toBe('launch');
	});

	it('keeps bare SMART and OpenID Connect names', () => {
		expect(normalizeScope('patient/*.read', 'teleward')).toBe('patient/*.read');
		expect(normalizeScope('openid', 'teleward')).toBe('openid');
		expect(normalizeScope('email', 'teleward')).toBe('email');
		expect(normalizeScope('profile', 'teleward')).toBe('profile');
	});

	it('rejects a foreign prefix and unknown scopes', () => {
		expect(normalizeScope('other/user/*.read', 'teleward')).toBeUndefined();
		expect(normalizeScope('teleward/teleward/user/*.read', 'teleward')).toBeUndefined();
		expect(normalizeScope('aws.cognito.signin.user.admin', 'teleward')).toBeUndefined();
		expect(normalizeScope('teleward/admin', 'teleward')).toBeUndefined();
	});

	it('rejects whitespace and case variants instead of normalising them', () => {
		for (const variant of [
			' user/*.read',
			'user/*.read ',
			'user/*.read\t',
			'user/*.read\n',
			'user/*.read ',
			'User/*.read',
			'teleward/ user/*.read',
			'',
		]) {
			expect(normalizeScope(variant, 'teleward')).toBeUndefined();
		}
	});

	it('uses the configured resource server identifier', () => {
		expect(normalizeScope('clinic/user/*.read', 'clinic')).toBe('user/*.read');
		expect(normalizeScope('teleward/user/*.read', 'clinic')).toBeUndefined();
	});
});

describe('scopesOfClaim', () => {
	it('mixes prefixed and bare names', () => {
		expect([...scopesOfClaim('openid teleward/user/*.read launch', 'teleward')]).toEqual([
			'openid',
			'user/*.read',
			'launch',
		]);
	});

	it('drops variants that only normalise by trimming or splitting', () => {
		expect(scopesOfClaim('user/*.read\t patient/*.read ', 'teleward')).toEqual(new Set(['patient/*.read']));
		expect(scopesOfClaim('openid  email', 'teleward')).toEqual(new Set(['openid', 'email']));
	});
});
