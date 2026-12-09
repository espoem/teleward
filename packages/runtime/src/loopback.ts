// The one definition of "this machine" for every service and script that refuses a remote endpoint.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/** Whether a host name is loopback. IPv6 may come bare (`::1`, as pg reports it) or bracketed (`[::1]`, as `URL` does). */
export const isLoopbackHost = (hostname: string): boolean =>
	LOOPBACK.has(hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname);
