import * as z from 'zod/mini';

/**
 * The OpenRouter `:free` models that take tool calls, in the order the assistant tries them (ADR 0014 lists the date
 * the ids were checked against the OpenRouter models API). A model that answers 429, 5xx or "no endpoint" hands over
 * to the next one.
 */
export const DEFAULT_TRIAGE_MODELS = [
	'google/gemma-4-31b-it:free',
	'nvidia/nemotron-3.5-super-vl:free',
	'google/gemma-4-26b-a4b-it:free',
] as const;

/** OpenRouter's free tier allows 20 requests a minute; the assistant's own limit per user matches it. */
export const DEFAULT_TRIAGE_PER_MINUTE = 20;
/** OpenRouter's free tier allows 50 requests a day under 10 USD of purchased credit. */
export const DEFAULT_TRIAGE_DAILY_CAP = 50;

/** A provider that sends nothing for this long is given up on: the next model is tried, or the stream ends. */
export const DEFAULT_TRIAGE_IDLE_TIMEOUT_MS = 20_000;
/** The whole answer, tool turns included, is cut off after this long. */
export const DEFAULT_TRIAGE_TOTAL_TIMEOUT_MS = 120_000;
/** How long the clinician has to apply a proposal. */
export const DEFAULT_TRIAGE_PROPOSAL_TTL_MS = 15 * 60_000;

/** A model id of the free tier only: a paid id in the list would spend money, so it is refused at start. */
const FreeModelId = z.string().check(z.regex(/^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,127}:free$/));

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `https` anywhere, or plain `http` to this machine (the recorded stub of the tests and the e2e run). */
const BaseUrl = z.url({ protocol: /^https?$/ }).check(
	z.refine((value) => {
		const url = new URL(value);
		return url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname);
	}, 'An http base URL must point to this machine.'),
	z.refine((value) => {
		const url = new URL(value);
		return url.username === '' && url.password === '' && url.search === '' && url.hash === '';
	}, 'The base URL carries no credentials, query or fragment.'),
);

const Models = z.pipe(
	z.string(),
	z.transform((value) => value.split(',')),
);

const TriageEnv = z.object({
	/** Read from the environment only. Locally mise injects it from the macOS Keychain; it is never logged or sent on. */
	OPENROUTER_API_KEY: z.optional(z.string().check(z.regex(/^[\x21-\x7e]{8,256}$/))),
	OPENROUTER_BASE_URL: z.optional(BaseUrl),
	TRIAGE_MODELS: z.optional(z.pipe(Models, z.array(FreeModelId).check(z.minLength(1), z.maxLength(6)))),
	TRIAGE_PER_MINUTE: z.prefault(
		z.coerce.number().check(z.int(), z.minimum(1), z.maximum(1000)),
		DEFAULT_TRIAGE_PER_MINUTE,
	),
	/** Signs the proposals (ADR 0014). From the environment only; required whenever the assistant is on. */
	TRIAGE_PROPOSAL_SECRET: z.optional(z.string().check(z.regex(/^[\x21-\x7e]{32,256}$/))),
	TRIAGE_PROPOSAL_TTL_MS: z.prefault(
		z.coerce.number().check(z.int(), z.minimum(60_000), z.maximum(3_600_000)),
		DEFAULT_TRIAGE_PROPOSAL_TTL_MS,
	),
	TRIAGE_IDLE_TIMEOUT_MS: z.prefault(
		z.coerce.number().check(z.int(), z.minimum(1000), z.maximum(120_000)),
		DEFAULT_TRIAGE_IDLE_TIMEOUT_MS,
	),
	TRIAGE_TOTAL_TIMEOUT_MS: z.prefault(
		z.coerce.number().check(z.int(), z.minimum(5000), z.maximum(600_000)),
		DEFAULT_TRIAGE_TOTAL_TIMEOUT_MS,
	),
	TRIAGE_DAILY_CAP: z.prefault(
		z.coerce.number().check(z.int(), z.minimum(1), z.maximum(100_000)),
		DEFAULT_TRIAGE_DAILY_CAP,
	),
});

export interface TriageConfig {
	apiKey: string;
	/** Absent means OpenRouter itself. */
	baseUrl: string | undefined;
	models: readonly string[];
	perMinute: number;
	dailyCap: number;
	/** Signs the assistant's proposals; at least 32 characters, from the environment. */
	proposalSecret: string;
	proposalTtlMs: number;
	/** The longest silence between two chunks of the provider. */
	idleTimeoutMs: number;
	/** The longest a whole answer may take. */
	totalTimeoutMs: number;
}

/**
 * The assistant's settings, or `undefined` when no key is set (the routes then answer 503 and the UI says the
 * assistant is off). A malformed value throws at start, so a typo never runs as a default.
 */
export function loadTriageConfig(env: NodeJS.ProcessEnv = process.env): TriageConfig | undefined {
	const parsed = z.parse(TriageEnv, {
		...env,
		// An empty variable is an unset one: mise passes `OPENROUTER_API_KEY=` when the Keychain has no item.
		OPENROUTER_API_KEY: env['OPENROUTER_API_KEY'] || undefined,
		OPENROUTER_BASE_URL: env['OPENROUTER_BASE_URL'] || undefined,
		TRIAGE_MODELS: env['TRIAGE_MODELS'] || undefined,
		TRIAGE_PROPOSAL_SECRET: env['TRIAGE_PROPOSAL_SECRET'] || undefined,
	});
	if (!parsed.OPENROUTER_API_KEY) return undefined;
	// A key without a signing secret would run an assistant whose proposals cannot be attested: refuse to start.
	if (!parsed.TRIAGE_PROPOSAL_SECRET) {
		throw new Error(
			'TRIAGE_PROPOSAL_SECRET (32 to 256 printable characters) is required when OPENROUTER_API_KEY is set.',
		);
	}
	if (parsed.TRIAGE_IDLE_TIMEOUT_MS > parsed.TRIAGE_TOTAL_TIMEOUT_MS) {
		throw new Error('TRIAGE_IDLE_TIMEOUT_MS must not exceed TRIAGE_TOTAL_TIMEOUT_MS.');
	}
	return {
		apiKey: parsed.OPENROUTER_API_KEY,
		baseUrl: parsed.OPENROUTER_BASE_URL,
		models: parsed.TRIAGE_MODELS ?? DEFAULT_TRIAGE_MODELS,
		perMinute: parsed.TRIAGE_PER_MINUTE,
		dailyCap: parsed.TRIAGE_DAILY_CAP,
		proposalSecret: parsed.TRIAGE_PROPOSAL_SECRET,
		proposalTtlMs: parsed.TRIAGE_PROPOSAL_TTL_MS,
		idleTimeoutMs: parsed.TRIAGE_IDLE_TIMEOUT_MS,
		totalTimeoutMs: parsed.TRIAGE_TOTAL_TIMEOUT_MS,
	};
}
