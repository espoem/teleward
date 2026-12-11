// Hop-by-hop headers (RFC 9110 section 7.6.1) and the ones the upstream fetch owns. `host` stays out: the api is
// reached on its own host, and the load balancer routes by host, so the web's host would send the request back here.
const REQUEST_DROPPED = new Set([
	'connection',
	'content-length',
	'host',
	'keep-alive',
	'proxy-connection',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade',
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

const kept = (headers: Headers, dropped: Set<string>) =>
	new Headers([...headers].filter(([name]) => !dropped.has(name.toLowerCase())));

/**
 * Sends a browser request for an api path to the api and streams the answer back unchanged: status, redirects,
 * headers and body (an SSE stream flows event by event). The browser leaving aborts the upstream request.
 */
export async function forwardToApi(request: Request, apiUrl: string, send: typeof fetch = fetch): Promise<Response> {
	const incoming = new URL(request.url);
	const target = new URL(`${incoming.pathname}${incoming.search}`, apiUrl);
	const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
	const upstream = await send(target, {
		method: request.method,
		headers: kept(request.headers, REQUEST_DROPPED),
		body: hasBody ? request.body : undefined,
		duplex: hasBody ? 'half' : undefined,
		redirect: 'manual',
		signal: request.signal,
	} as RequestInit);
	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: kept(upstream.headers, RESPONSE_DROPPED),
	});
}
