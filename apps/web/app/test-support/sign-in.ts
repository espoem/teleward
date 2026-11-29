import { vi } from 'vitest';
import { completeSignIn, getSession, signOut } from '~/auth';

// Drives the real completeSignIn against a stubbed token endpoint (the only third party), so tests set the
// in-memory session the way the app does. Values match vitest.config.mts.
const ISSUER = 'http://localhost:4566/test-pool';
const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function idTokenWith(claims: Record<string, unknown>, nonce: string): string {
	const now = Math.floor(Date.now() / 1000);
	const payload = { iss: ISSUER, aud: 'test-client', sub: 'user-1', iat: now, exp: now + 600, nonce, ...claims };
	return `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url(payload)}.signature`;
}

/** Runs the callback with an ID token carrying `claims`. Rejects when sign-in fails; the session stays unset. */
export async function completeSignInWith(claims: Record<string, unknown>): Promise<void> {
	const pending = { verifier: 'v'.repeat(64), state: 'state-1', nonce: 'nonce-1' };
	sessionStorage.setItem('teleward.sign-in', JSON.stringify(pending));
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async () =>
			Response.json({
				access_token: 'access-token',
				token_type: 'Bearer',
				expires_in: 3600,
				id_token: idTokenWith(claims, pending.nonce),
			}),
		),
	);
	await completeSignIn(new URL(`http://localhost:5173/auth/callback?code=abc&state=${pending.state}`));
}

/** Clears whatever session a test left behind, through the real signOut. */
export function resetSession(): void {
	if (!getSession()) return;
	vi.stubGlobal('location', { origin: 'http://localhost:5173', assign: vi.fn<(url: URL) => void>() });
	signOut();
}
