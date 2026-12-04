import * as z from 'zod/mini';

/** The longest a deployment may live (docs/adr/0016): ticket 17 caps the cost of a forgotten demo at four hours. */
export const MAX_TTL_HOURS = 4;

/** `ttl_hours` as the workflow passes it: a canonical whole number, no sign, no leading zero, 1 to MAX_TTL_HOURS. */
export const TtlHours = z.pipe(
	z.string().check(z.regex(/^[1-9][0-9]?$/)),
	z.pipe(
		z.transform((value: string) => Number(value)),
		z.number().check(z.int(), z.minimum(1), z.maximum(MAX_TTL_HOURS)),
	),
);

/** The value of the `expires-at` tag: a UTC instant in seconds precision (`2026-12-04T15:00:00Z`). */
export function expiresAt(now: Date, ttlHours: string): string {
	const hours = z.parse(TtlHours, ttlHours);
	return new Date(now.getTime() + hours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** The tag `teardown` reads. Any other format is ignored by it, so this one value is the whole contract. */
export const EXPIRES_AT_TAG = 'expires-at';
export const EXPIRES_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
