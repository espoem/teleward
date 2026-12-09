import * as z from 'zod/mini';

// zod/mini shapes the services share, so a port or a bounded integer setting has one definition.

/** A TCP port, 1 to 65535, read from the text of an environment variable. */
export const portFrom = (fallback: number) =>
	z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(65_535)), fallback);

/** An integer setting read from the text of an environment variable, at least `min` and at most `max` (when given). */
export const intFrom = (fallback: number, min: number, max?: number) =>
	z.prefault(
		z.coerce.number().check(z.int(), z.minimum(min), ...(max === undefined ? [] : [z.maximum(max)])),
		fallback,
	);
