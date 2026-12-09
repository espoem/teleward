/** The OTLP/HTTP traces URL of a collector endpoint: the endpoint itself when it already ends in `/v1/traces`. */
export const otlpTracesUrl = (endpoint: string): string =>
	endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/$/, '')}/v1/traces`;
