import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// A stand-in for OpenRouter's `/chat/completions`: it replays streams recorded from the real service (the fixtures
// in test/fixtures/openrouter, recorded as ADR 0014 describes) and the failures a free model returns. It is the only
// mock of a third party, at the adapter boundary. It never reads a key and never makes a call.

const fixture = (name: string): string =>
	readFileSync(new URL(`../../test/fixtures/openrouter/${name}`, import.meta.url), 'utf8');

/** What the stub answers to one request. */
export type StubReply =
	/** A recorded SSE stream. `{{appointmentId}}` in it becomes the Appointment the test names. */
	| { kind: 'stream'; name: 'tool-call.sse' | 'answer-after-tool.sse'; appointmentId?: string }
	/** The recorded 429 of a rate-limited free model. */
	| { kind: 'rate-limited' }
	/** A provider failure with this status and no body detail. */
	| { kind: 'status'; status: number }
	/** A plain text answer streamed in these chunks (no tool call). */
	| { kind: 'text'; chunks: readonly string[] }
	/** A tool call with these raw JSON arguments, as the model would stream them. */
	| { kind: 'tool-call'; name: string; args: unknown }
	/** Some text, then a provider failure in the middle of the stream (OpenRouter sends status 200 first). */
	| { kind: 'text-then-failure'; text: string; providerMessage: string }
	/** Accepts the request and never answers: no status, no headers, no body. */
	| { kind: 'stall' }
	/** Answers 200 with the SSE headers and then stays silent: a free model that hangs before its first token. */
	| { kind: 'stall-after-headers' }
	/** Some text, then silence with the stream left open: a model that hangs in the middle of an answer. */
	| { kind: 'text-then-stall'; text: string }
	/** A chunk of text every `everyMs`, for as long as the client listens: an answer that never ends. */
	| { kind: 'text-trickle'; everyMs: number };

export interface RecordedRequest {
	model: string;
	/** The `messages` of the request as the model saw them. */
	messages: readonly { role: string; content?: unknown; tool_calls?: unknown }[];
	toolNames: readonly string[];
	authorized: boolean;
}

export interface OpenRouterStub {
	/** The base URL to give the adapter, ending in `/api/v1`. */
	baseUrl: string;
	requests: RecordedRequest[];
	/** Replies for the next requests, in order. Without a script the stub answers by the last message of the request. */
	script(...replies: StubReply[]): void;
	/** Forgets the recorded requests and the replies no request used. */
	reset(): void;
	close(): Promise<void>;
}

function chunk(model: string, delta: Record<string, unknown>, finish: string | null = null): string {
	return `data: ${JSON.stringify({ id: 'gen-stub', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

function streamOf(reply: StubReply, model: string, request: RecordedRequest): string {
	switch (reply.kind) {
		case 'stream': {
			const appointmentId = reply.appointmentId ?? request.messages.map(appointmentIdIn).find(Boolean) ?? 'unknown';
			return fixture(reply.name).replaceAll('{{appointmentId}}', appointmentId);
		}
		case 'text':
			return `${reply.chunks.map((text) => chunk(model, { role: 'assistant', content: text })).join('')}${chunk(model, {}, 'stop')}data: [DONE]\n\n`;
		case 'tool-call':
			return `${chunk(model, { role: 'assistant', tool_calls: [{ index: 0, id: 'call-stub', type: 'function', function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] })}${chunk(model, {}, 'tool_calls')}data: [DONE]\n\n`;
		case 'text-then-failure':
			return `${chunk(model, { role: 'assistant', content: reply.text })}data: ${JSON.stringify({ id: 'gen-stub', object: 'chat.completion.chunk', created: 1, model, error: { code: 502, message: reply.providerMessage }, choices: [] })}\n\ndata: [DONE]\n\n`;
		default:
			throw new Error('not a stream reply');
	}
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** The Appointment id the server put in the case message ("appointmentId": "..."), if any. */
function appointmentIdIn(message: RecordedRequest['messages'][number]): string | undefined {
	if (message.role !== 'user' || typeof message.content !== 'string') return undefined;
	return /"appointmentId":\s*"([^"]+)"/.exec(message.content)?.[1] ?? UUID.exec(message.content)?.[0];
}

async function readBody(req: IncomingMessage): Promise<string> {
	const parts: Buffer[] = [];
	for await (const part of req) parts.push(part as Buffer);
	return Buffer.concat(parts).toString('utf8');
}

/** Starts the stub on a free loopback port. */
export async function startOpenRouterStub(port = 0): Promise<OpenRouterStub> {
	const requests: RecordedRequest[] = [];
	const scripted: StubReply[] = [];
	const server: Server = createServer((req, res) => {
		void (async () => {
			if (req.method === 'GET' && req.url === '/health') {
				res.writeHead(200).end('ok');
				return;
			}
			if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
				res.writeHead(404).end();
				return;
			}
			const body = JSON.parse(await readBody(req)) as {
				model: string;
				messages: RecordedRequest['messages'];
				tools?: { function: { name: string } }[];
			};
			const recorded: RecordedRequest = {
				model: body.model,
				messages: body.messages,
				toolNames: (body.tools ?? []).map((tool) => tool.function.name),
				authorized: (req.headers.authorization ?? '').startsWith('Bearer '),
			};
			requests.push(recorded);
			const last = body.messages.at(-1);
			const reply: StubReply = scripted.shift() ?? {
				kind: 'stream',
				name: last?.role === 'tool' ? 'answer-after-tool.sse' : 'tool-call.sse',
			};
			if (reply.kind === 'rate-limited') {
				res.writeHead(429, { 'content-type': 'application/json' }).end(fixture('rate-limited-429.json'));
				return;
			}
			if (reply.kind === 'status') {
				res
					.writeHead(reply.status, { 'content-type': 'application/json' })
					.end(JSON.stringify({ error: { message: 'Provider returned error', code: reply.status } }));
				return;
			}
			if (reply.kind === 'stall') return; // the socket stays open until the client or the stub closes it
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
			if (reply.kind === 'stall-after-headers') {
				res.flushHeaders();
				return;
			}
			if (reply.kind === 'text-trickle') {
				const timer = setInterval(
					() => res.write(chunk(body.model, { role: 'assistant', content: 'more ' })),
					reply.everyMs,
				);
				res.on('close', () => clearInterval(timer));
				return;
			}
			if (reply.kind === 'text-then-stall') {
				res.write(chunk(body.model, { role: 'assistant', content: reply.text }));
				return;
			}
			res.end(streamOf(reply, body.model, recorded));
		})().catch(() => {
			if (!res.headersSent) res.writeHead(500);
			res.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
	return {
		baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`,
		requests,
		script: (...replies) => void scripted.push(...replies),
		reset() {
			requests.length = 0;
			scripted.length = 0;
		},
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}

// `node openrouter-stub.ts` runs it on its own for the e2e suite (apps/web-e2e/playwright.config.ts starts it before the api).
if (import.meta.main) {
	const stub = await startOpenRouterStub(Number(process.env['E2E_OPENROUTER_STUB_PORT'] ?? '4610'));
	console.log(`openrouter stub listening on ${stub.baseUrl}`);
	const stop = () => void stub.close().then(() => process.exit(0));
	process.on('SIGTERM', stop);
	process.on('SIGINT', stop);
}
