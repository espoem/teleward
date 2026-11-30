import * as z from 'zod/mini';

const ConsumerEnv = z.object({
	DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
});

export type ConsumerConfig = z.infer<typeof ConsumerEnv>;

let cached: ConsumerConfig | undefined;

/** Parses the environment once. A missing or malformed DATABASE_URL fails the invocation, never silently. */
export function getConfig(env: NodeJS.ProcessEnv = process.env): ConsumerConfig {
	cached ??= z.parse(ConsumerEnv, env);
	return cached;
}
