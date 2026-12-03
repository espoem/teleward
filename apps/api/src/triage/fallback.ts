import { RUN_FAILED_CODE } from '@teleward/scheduling-protocol';
import { chat, type AnyTextAdapter, type StreamChunk } from '@tanstack/ai';

type ChatOptions = Parameters<typeof chat>[0];

/** Why a run did not start: every model was rate limited, or the models failed some other way. */
export type RunFailure = 'rate-limited' | 'unavailable';

export type TriageRun =
	| { ok: true; model: string; stream: AsyncGenerator<StreamChunk, void, undefined> }
	| {
			ok: false;
			failure: RunFailure;
			/**
			 * True only when every model that was tried answered with a provider refusal (429 or 5xx) before any output, and
			 * the caller had not given up: the provider did no work for the request. A stall, an empty stream, a broken
			 * connection, another 4xx and a client abort are not refusals: the provider may have counted the request.
			 */
			refundable: boolean;
	  };

/** How long a provider may be silent, and how long a whole answer may take. */
export interface RunTiming {
	/** The longest wait for the next chunk, the first one included. */
	idleMs: number;
	/** The longest the whole run may take, from the moment `runWithFallback` is called. */
	totalMs: number;
}

/**
 * HTTP statuses after which the next model is tried: the rate limit, a server fault, a timeout and "no endpoint for
 * this model". Anything else (a bad key, a bad request) would fail the same way on every model.
 */
function isFallbackStatus(status: number | undefined): boolean {
	if (status === undefined) return true; // the connection failed: no status at all
	return status === 404 || status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** A provider refusal that says it did nothing with the request: the rate limit and a server fault. */
const isProviderRefusal = (status: number | undefined): boolean =>
	status !== undefined && (status === 429 || (status >= 500 && status <= 599));

/** The provider's HTTP status of a RUN_ERROR chunk, from the structured body the adapter keeps. */
function statusOfRunError(chunk: StreamChunk): number | undefined {
	const source = chunk as { rawEvent?: { code?: unknown }; code?: unknown };
	for (const candidate of [source.rawEvent?.code, source.code]) {
		const status = Number(candidate);
		if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
	}
	return undefined;
}

/**
 * The chunks that mean the model itself answered: from here on the run stays with this model. A bare `RUN_FINISHED`
 * is not one: a completion with no text and no tool call is an empty answer, which is a failure.
 */
const MODEL_OUTPUT = new Set(['TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'REASONING_START', 'TOOL_CALL_START']);

const STALLED = Symbol('stalled');

/** The promise's value, or `STALLED` once `ms` have passed. The timer never outlives the promise. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof STALLED> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => resolve(STALLED), Math.max(0, ms));
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			},
		);
	});
}

/** What the client sees of a failure: a fixed code and text, never the provider's message or body. */
const sanitized = (): StreamChunk =>
	({
		type: 'RUN_ERROR',
		timestamp: Date.now(),
		message: 'The assistant stopped.',
		code: RUN_FAILED_CODE,
	}) as StreamChunk;

type Chunks = AsyncGenerator<StreamChunk, void, undefined>;

/** Ends a model's stream without waiting for it: a stalled provider may never answer a `return`. */
function release(stream: Chunks, attempt: AbortController): void {
	attempt.abort();
	void stream.return().catch(() => undefined);
}

async function* resumed(head: StreamChunk[], rest: Chunks, attempt: AbortController, waitMs: () => number): Chunks {
	try {
		for (const chunk of head) yield chunk;
		for (;;) {
			const next = await within(rest.next(), waitMs()).catch(() => undefined);
			// A stall or a broken stream after the model began to answer ends with the one fixed error event.
			if (next === STALLED || next === undefined) return void (yield sanitized());
			if (next.done) return;
			yield next.value.type === 'RUN_ERROR' ? sanitized() : next.value;
		}
	} finally {
		release(rest, attempt);
	}
}

/**
 * Runs the conversation on the first model that answers. A model that fails before it said anything, with a status
 * in `isFallbackStatus`, hands over to the next one; so does one that stays silent for `idleMs`, or whose stream ends
 * without any output. A failure or a stall after output reaches the client as a fixed error, because half an answer
 * cannot move to another model. Resolves once a model has answered, so the caller can still choose an HTTP status when
 * none did. `totalMs` bounds the whole run, the fallback attempts and the stream together.
 */
export async function runWithFallback(
	models: readonly string[],
	adapterFor: (model: string) => AnyTextAdapter,
	options: Omit<ChatOptions, 'adapter'>,
	timing: RunTiming,
	onFallback: (model: string, status: number | undefined) => void = () => undefined,
): Promise<TriageRun> {
	const deadline = Date.now() + timing.totalMs;
	const waitMs = (): number => Math.min(timing.idleMs, deadline - Date.now());
	let rateLimited = 0;
	let refusalsOnly = true;
	for (const model of models) {
		// Out of time, or the caller gave up: no further request goes to a provider.
		if (waitMs() <= 0 || options.abortController?.signal.aborted) break;
		// Each attempt has its own abort, so giving up on one model never ends the caller's conversation.
		const attempt = new AbortController();
		const parent = options.abortController;
		if (parent?.signal.aborted) attempt.abort();
		parent?.signal.addEventListener('abort', () => attempt.abort(), { once: true });
		const stream = (
			chat({
				...options,
				adapter: adapterFor(model),
				abortController: attempt,
			} as ChatOptions) as AsyncIterable<StreamChunk>
		)[Symbol.asyncIterator]() as Chunks;
		const head: StreamChunk[] = [];
		let failedWith: { status: number | undefined } | undefined;
		try {
			for (;;) {
				const next = await within(stream.next(), waitMs());
				if (next === STALLED) {
					failedWith = { status: undefined };
					break;
				}
				if (next.done) {
					// A stream that ends with no model output is a failure, never an empty answer.
					failedWith = { status: undefined };
					break;
				}
				head.push(next.value);
				if (next.value.type === 'RUN_ERROR') {
					failedWith = { status: statusOfRunError(next.value) };
					break;
				}
				if (MODEL_OUTPUT.has(next.value.type))
					return { ok: true, model, stream: resumed(head, stream, attempt, waitMs) };
			}
		} catch {
			failedWith = { status: undefined };
		}
		release(stream, attempt);
		if (failedWith.status === 429) rateLimited += 1;
		if (!isProviderRefusal(failedWith.status)) refusalsOnly = false;
		if (!isFallbackStatus(failedWith.status)) return { ok: false, failure: 'unavailable', refundable: false };
		onFallback(model, failedWith.status);
	}
	return {
		ok: false,
		failure: rateLimited === models.length ? 'rate-limited' : 'unavailable',
		refundable: refusalsOnly && !options.abortController?.signal.aborted,
	};
}
