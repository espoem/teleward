import { StationId } from '@teleward/monitoring-protocol';
import * as z from 'zod/mini';
import type { MonitoringConfig } from './monitoring/application/ports.js';
import { thresholdsFromEnv } from './monitoring/infrastructure/thresholds-config.js';

const HttpEnv = z.object({
	PORT: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(65535)), 3000),
	/** Requests per client per minute on the FHIR routes. */
	API_RATE_LIMIT_PER_MINUTE: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 300),
	/** Requests per client per minute on the public Directory routes. The web tier calls them for every visitor. */
	API_DIRECTORY_RATE_LIMIT_PER_MINUTE: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 600),
	/** Proxy hops in front of the api (for example 1 behind the ALB); 0 trusts no X-Forwarded-For header. */
	API_TRUST_PROXY: z.prefault(z.coerce.number().check(z.int(), z.minimum(0)), 0),
	/** Collector the browser's telemetry is forwarded to; the api's own exporter reads the same variable. */
	OTEL_EXPORTER_OTLP_ENDPOINT: z.optional(z.url({ protocol: /^https?$/ })),
	/** Requests per client per minute on the public RUM endpoint. */
	API_RUM_RATE_LIMIT_PER_MINUTE: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 600),
	/** `development` opens GraphQL to arbitrary operations and introspection. Anything else runs persisted operations only. */
	NODE_ENV: z.optional(z.string()),
});

export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env) {
	const parsed = z.parse(HttpEnv, env);
	return {
		port: parsed.PORT,
		rateLimitPerMinute: parsed.API_RATE_LIMIT_PER_MINUTE,
		directoryRateLimitPerMinute: parsed.API_DIRECTORY_RATE_LIMIT_PER_MINUTE,
		trustProxyHops: parsed.API_TRUST_PROXY,
		rumRatePerMinute: parsed.API_RUM_RATE_LIMIT_PER_MINUTE,
		...(parsed.OTEL_EXPORTER_OTLP_ENDPOINT ? { rumCollectorEndpoint: parsed.OTEL_EXPORTER_OTLP_ENDPOINT } : {}),
		development: parsed.NODE_ENV === 'development',
	};
}

/**
 * Warnings for a deployment that probably forgot `API_TRUST_PROXY`. Behind a load balancer every request arrives from
 * the balancer's address, so with 0 trusted proxies all clients share one rate-limit bucket (`/rum`, the FHIR and
 * Directory routes). One hop for an ALB or Envoy alone, two for an ALB in front of Envoy (docs/adr/0013).
 */
export function httpConfigWarnings(
	config: Pick<ReturnType<typeof loadHttpConfig>, 'trustProxyHops'>,
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	return env.NODE_ENV === 'production' && config.trustProxyHops === 0
		? [
				'API_TRUST_PROXY is 0 in production: behind a load balancer set it to the number of proxy hops (1 or 2), or all clients share one rate-limit bucket',
			]
		: [];
}

const RelayEnv = z.object({
	/** Name of the EventBridge bus the outbox relay publishes to. Unset means no relay runs (the stack has no AWS). */
	EVENT_BUS_NAME: z.optional(z.string().check(z.regex(/^[A-Za-z0-9._/-]{1,256}$/))),
	OUTBOX_POLL_MS: z.prefault(z.coerce.number().check(z.int(), z.minimum(50), z.maximum(60_000)), 1000),
});

export function loadRelayConfig(env: NodeJS.ProcessEnv = process.env) {
	const parsed = z.parse(RelayEnv, env);
	return parsed.EVENT_BUS_NAME ? { eventBusName: parsed.EVENT_BUS_NAME, pollMs: parsed.OUTBOX_POLL_MS } : undefined;
}

/** The Station Observations belong to (`MONITORING_STATION_ID`, default `icu-1`) and the Alert Thresholds. */
export function loadMonitoringConfig(env: NodeJS.ProcessEnv = process.env): MonitoringConfig {
	const stationId = z.parse(z.prefault(StationId, 'icu-1'), env['MONITORING_STATION_ID']);
	return { stationId, thresholds: thresholdsFromEnv(env) };
}
