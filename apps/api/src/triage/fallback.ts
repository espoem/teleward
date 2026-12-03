import { RUN_FAILED_CODE } from '@teleward/scheduling-protocol';
import { chat, type AnyTextAdapter, type StreamChunk } from '@tanstack/ai';

type ChatOptions = Parameters<typeof chat>[0];

/** Why a run did not start: every model was rate limited, or the models failed some other way. */
export type RunFailure = 'rate-limited' | 'unavailable';

export type TriageRun =
	| { ok: true; stream: AsyncGenerator<StreamChunk, void, undefined> }
	| { ok: false; failure: RunFailure };

/**
 * HTTP statuses after which the next model is tried: the rate limit, a server fault, a timeout and "no endpoint for
 * this model". Anything else (a bad key, a bad request) would fail the same way on every model.
 */
function isFallbackStatus(status: number | undefined): boolean {
	if (status === undefined) return true; // the connection failed: no status at all
	return status === 404 || status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** The provider's HTTP status of a RUN_ERROR chunk, from the structured body the adapter keeps. */
function statusOfRunError(chunk: StreamChunk): number | undefined {
	const source = chunk as { rawEvent?: { code?: unknown }; code?: unknown };
	for (const candidate of [source.rawEvent?.code, source.code]) {
		const status = Number(candidate);
		if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
	}
	return undefined;
}

/** The chunks that mean the model itself answered: from here on the run stays with this model. */
const MODEL_OUTPUT = new Set([
	'TEXT_MESSAGE_START',
	'TEXT_MESSAGE_CONTENT',
	'REASONING_START',
	'TOOL_CALL_START',
	'RUN_FINISHED',
]);

/** What the client sees of a failure: a fixed code and text, never the provider's message or body. */
const sanitized = (): StreamChunk =>
	({
		type: 'RUN_ERROR',
		timestamp: Date.now(),
		message: 'The assistant stopped.',
		code: RUN_FAILED_CODE,
	}) as StreamChunk;

async function* resumed(
	head: StreamChunk[],
	rest: AsyncGenerator<StreamChunk, void, undefined>,
): AsyncGenerator<StreamChunk, void, undefined> {
	try {
		for (const chunk of head) yield chunk;
		for await (const chunk of rest) yield chunk.type === 'RUN_ERROR' ? sanitized() : chunk;
	} finally {
		await rest.return();
	}
}

/**
 * Runs the conversation on the first model that answers. A model that fails before it said anything, with a status
 * in `isFallbackStatus`, hands over to the next one; a failure after output reaches the client as a fixed error,
 * because half an answer cannot move to another model. Resolves once a model has answered, so the caller can still
 * choose an HTTP status when none did.
 */
export async function runWithFallback(
	models: readonly string[],
	adapterFor: (model: string) => AnyTextAdapter,
	options: Omit<ChatOptions, 'adapter'>,
	onFallback: (model: string, status: number | undefined) => void = () => undefined,
): Promise<TriageRun> {
	let rateLimited = 0;
	for (const model of models) {
		const stream = (chat({ ...options, adapter: adapterFor(model) } as ChatOptions) as AsyncIterable<StreamChunk>)[
			Symbol.asyncIterator
		]() as AsyncGenerator<StreamChunk, void, undefined>;
		const head: StreamChunk[] = [];
		let failedWith: { status: number | undefined } | undefined;
		try {
			for (;;) {
				const next = await stream.next();
				if (next.done) break;
				head.push(next.value);
				if (next.value.type === 'RUN_ERROR') {
					failedWith = { status: statusOfRunError(next.value) };
					break;
				}
				if (MODEL_OUTPUT.has(next.value.type)) return { ok: true, stream: resumed(head, stream) };
			}
		} catch {
			failedWith = { status: undefined };
		}
		await stream.return().catch(() => undefined);
		if (!failedWith) return { ok: true, stream: resumed(head, stream) };
		if (failedWith.status === 429) rateLimited += 1;
		if (!isFallbackStatus(failedWith.status)) return { ok: false, failure: 'unavailable' };
		onFallback(model, failedWith.status);
	}
	return { ok: false, failure: rateLimited === models.length ? 'rate-limited' : 'unavailable' };
}
