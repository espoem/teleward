import * as z from 'zod/mini';

const HttpEnv = z.object({
	PORT: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(65535)), 3000),
	/** Requests per client per minute on the FHIR routes. */
	API_RATE_LIMIT_PER_MINUTE: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 300),
	/** Requests per client per minute on the public Directory routes. The web tier calls them for every visitor. */
	API_DIRECTORY_RATE_LIMIT_PER_MINUTE: z.prefault(z.coerce.number().check(z.int(), z.minimum(1)), 600),
	/** Proxy hops in front of the api (for example 1 behind the ALB); 0 trusts no X-Forwarded-For header. */
	API_TRUST_PROXY: z.prefault(z.coerce.number().check(z.int(), z.minimum(0)), 0),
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
		development: parsed.NODE_ENV === 'development',
	};
}
