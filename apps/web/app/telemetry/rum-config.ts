import * as z from 'zod/mini';

const RumEnv = z.object({
	/** Share of page loads that report Web Vitals and traces, from 0 (off) to 1 (all). Tests and Lighthouse set 0. */
	VITE_RUM_SAMPLE_RATE: z.prefault(z.coerce.number().check(z.minimum(0), z.maximum(1)), 1),
	/** Same-origin path of the api's RUM endpoint, which forwards to the collector. */
	VITE_RUM_PATH: z.prefault(z.string().check(z.regex(/^\/[a-z][a-z0-9/-]{0,63}$/)), '/rum'),
});

export interface RumConfig {
	sampleRate: number;
	path: string;
}

/** Reads the RUM settings from Vite's `import.meta.env`; a malformed value throws at start-up, never silently samples. */
export function loadRumConfig(env: Record<string, unknown> = import.meta.env): RumConfig {
	const parsed = z.parse(RumEnv, env);
	return { sampleRate: parsed.VITE_RUM_SAMPLE_RATE, path: parsed.VITE_RUM_PATH };
}
