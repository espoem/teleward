import { isLoopbackHost } from '../packages/runtime/src/loopback.ts';

/**
 * Whether a URL is the exact origin of a service on this machine: one of the given protocols, `localhost` or
 * `127.0.0.1` with an explicit port, and nothing else (no userinfo, path, query, fragment, whitespace or upper case).
 * `new URL` parses it, and the text must equal the canonical form it rebuilds, so look-alike hosts and encoded tricks
 * fail. IPv6 literals stay refused: the operators of these scripts use the two names above.
 */
export function isLoopbackOrigin(value: string, protocols: readonly string[] = ['http:']): boolean {
	const url = URL.parse(value);
	if (
		url === null ||
		!protocols.includes(url.protocol) ||
		url.hostname.startsWith('[') ||
		!isLoopbackHost(url.hostname)
	) {
		return false;
	}
	const origin = `${url.protocol}//${url.hostname}:${url.port}`;
	return url.port !== '' && (value === origin || value === `${origin}/`);
}

export function assertLocalEndpoint(endpoint: string, allowRemote: boolean, remoteHint?: string): void {
	if (allowRemote || isLoopbackOrigin(endpoint)) return;
	throw new Error(
		`AWS_ENDPOINT_URL must point at a local floci (http://localhost:4566), got '${endpoint}'. ` +
			(remoteHint ?? 'Set ALLOW_REMOTE_COGNITO=1 only for a deliberate deploy.'),
	);
}
