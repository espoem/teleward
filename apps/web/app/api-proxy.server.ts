// Hop-by-hop headers (RFC 9110 section 7.6.1), forwarding headers (so a browser cannot spoof X-Forwarded-For),
// and the ones the upstream fetch owns. `host` stays out: the api is reached on its own host, and the load balancer
// routes by host, so the web's host would send the request back here.
const REQUEST_DROPPED = new Set([
	'connection',
	'content-length',
	'forwarded',
	'host',
	'keep-alive',
	'proxy-connection',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
	'x-forwarded-for',
	'x-forwarded-host',
	'x-forwarded-proto',
	'x-real-ip',
]);
// fetch decodes a compressed body but keeps its headers, so the browser would decode it again.
const RESPONSE_DROPPED = new Set([
	'connection',
	'content-encoding',
	'content-length',
	'keep-alive',
	'trailer',
	'transfer-encoding',
	'upgrade',
]);

/** nginx's status for a request the client closed before the answer; no browser ever sees it. */
const CLIENT_CLOSED_REQUEST = 499;

const kept = (headers: Headers, dropped: Set<string>) =>
	new Headers([...headers].filter(([name]) => !dropped.has(name.toLowerCase())));

/**
 * Sends a browser request for an api path to the api and streams the answer back unchanged: status, redirects,
 * headers and body (an SSE stream flows event by event). The browser leaving aborts the upstream request.
 */
export async function forwardToApi(request: Request, apiUrl: string): Promise<Response> {
	const incoming = new URL(request.url);
	const expectedBase = new URL(apiUrl);
	const target = new URL(`${incoming.pathname}${incoming.search}`, expectedBase);
	// Pin origin so a protocol-relative path (e.g. `//evil.example/...`) cannot turn the proxy into an SSRF pivot.
	if (target.origin !== expectedBase.origin) {
		return new Response('Invalid API proxy target.', { status: 400 });
	}
	const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
	let upstream: Response;
	try {
		upstream = await fetch(target, {
			method: request.method,
			headers: kept(request.headers, REQUEST_DROPPED),
			body: hasBody ? request.body : undefined,
			duplex: hasBody ? 'half' : undefined,
			redirect: 'manual',
			signal: request.signal,
		} as RequestInit);
	} catch (error) {
		// The browser left (a navigation, a closed stream): nobody reads the answer, so it is not a server error.
		if (request.signal.aborted) return new Response(null, { status: CLIENT_CLOSED_REQUEST });
		throw error;
	}
	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: kept(upstream.headers, RESPONSE_DROPPED),
	});
}
