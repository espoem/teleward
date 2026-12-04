import * as z from 'zod/mini';

const ConsumerEnv = z
	.object({
		/** A full connection string, as locally and in the integration tests. */
		DATABASE_URL: z.optional(z.url({ protocol: /^postgres(ql)?$/ })),
		/** The deployed form: the standard PG* variables (read by node-postgres) with the password in SSM. */
		PGHOST: z.optional(z.string().check(z.regex(/^[A-Za-z0-9.-]{1,253}$/))),
		/** SSM SecureString holding PGPASSWORD. A Lambda environment cannot carry an `ssm-secure` value, so it is read at start. */
		DB_PASSWORD_PARAMETER: z.optional(z.string().check(z.regex(/^\/[A-Za-z0-9_./-]{1,1011}$/))),
	})
	.check(
		z.refine(
			(env) => env.DATABASE_URL !== undefined || env.PGHOST !== undefined,
			'Set DATABASE_URL, or PGHOST (with PGUSER, PGDATABASE and PGPASSWORD or DB_PASSWORD_PARAMETER).',
		),
	);

export type ConsumerConfig = z.infer<typeof ConsumerEnv>;

export const parseConfig = (env: NodeJS.ProcessEnv): ConsumerConfig => z.parse(ConsumerEnv, env);

let cached: ConsumerConfig | undefined;

/** Parses the environment once. A missing or malformed database setting fails the invocation, never silently. */
export function getConfig(env: NodeJS.ProcessEnv = process.env): ConsumerConfig {
	cached ??= parseConfig(env);
	return cached;
}
