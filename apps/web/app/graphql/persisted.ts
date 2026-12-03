import { context } from '@opentelemetry/api';

// The api accepts persisted operations only: a request carries the sha256 of the document, never its text.
// scripts/persisted-operations.ts writes the same hash into the api's manifest (`pnpm graphql:persist`).

async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A request that has not answered by then is given up, so a button never waits forever. */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * POSTs a persisted operation with the user's access token and resolves with the parsed JSON body.
 * Rejects on a non-2xx answer or when `timeoutMs` passes; a GraphQL error answers 200 without `data`, which the caller's schema rejects.
 */
export async function persistedRequest(
	baseUrl: string,
	accessToken: string,
	document: string,
	variables: Record<string, unknown>,
	timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
	// The hash is computed asynchronously, and the browser keeps no active trace context across an await: take the
	// caller's context now and run `fetch` in it, so the request is a child of the click that started it.
	const caller = context.active();
	const sha256Hash = await sha256Hex(document);
	const response = await context.with(caller, () =>
		fetch(`${baseUrl}/graphql`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
			body: JSON.stringify({ extensions: { persistedQuery: { version: 1, sha256Hash } }, variables }),
			signal: AbortSignal.timeout(timeoutMs),
		}),
	);
	if (!response.ok) throw new Error(`The api answered ${response.status}.`);
	return response.json();
}
