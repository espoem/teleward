import { Readable } from 'node:stream';
import { chatParamsFromRequestBody, toServerSentEventsStream } from '@tanstack/ai';
import { createOpenRouterText } from '@tanstack/ai-openrouter';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as z from 'zod/mini';
import type { AccessTokenVerifier } from '@teleward/identity';
import { TRIAGE_CASE_PREFIX, triagePath, type QuotaCode } from '@teleward/scheduling-protocol';
import { accessTokenOf } from '../interface/http/compartment.js';
import { sendProblem } from '../interface/http/problem.js';
import { requireScope } from '../interface/http/require-scope.js';
import { clinicalStores } from '../infrastructure/persistence/clinical-store.js';
import type { Database } from '../infrastructure/persistence/database.js';
import { mayWorkStation } from '../scheduling/application/actor.js';
import { actorOf, CLINICIAN_APPOINTMENT_SCOPE } from '../scheduling/interface/actor-of-token.js';
import type { SchedulingModule } from '../scheduling/module.js';
import type { TriageConfig } from './config.js';
import type { DailyQuota } from './daily-quota.js';
import { runWithFallback } from './fallback.js';
import { caseMessage, SYSTEM_PROMPT } from './prompt.js';
import { createTriageTools } from './tools.js';

type OpenRouterModel = Parameters<typeof createOpenRouterText>[0];

/** The path of the assistant's chat: one conversation about one Appointment of the clinician's Station. */
export const TRIAGE_PATH = triagePath(':id');

const AppointmentId = z.uuid();
const SUBJECT = /^[\x21-\x7e]{1,128}$/;
/** A conversation is short: the case, a few questions and the tool turns. */
const MAX_MESSAGES = 40;
const MAX_USER_TEXT = 2000;
/** The model call is cut off after this long, so a hung provider frees the stream. */
const MODEL_TIMEOUT_MS = 45_000;

export interface TriageDeps {
	db: Database;
	scheduling: SchedulingModule;
	quota: DailyQuota;
	/** Absent when no OpenRouter key is set: the route answers 503 after the limits and the auth. */
	config: TriageConfig | undefined;
	/** Logs a fallback; never the key, never the conversation. */
	log?: (message: string, fields: Record<string, unknown>) => void;
}

export interface TriageStreams {
	/** Aborts the model calls and ends the open streams, so a graceful shutdown does not wait for them. */
	endAll(): void;
}

const quotaProblem = (res: Response, status: 429 | 503, code: QuotaCode, detail: string) =>
	sendProblem(res, status, detail, [{ field: 'quota', code }]);

/** Messages a client may bring: its own turns and the assistant's and tools' earlier turns. Never instructions. */
function clientMessages(messages: readonly unknown[]): unknown[] | undefined {
	if (messages.length > MAX_MESSAGES) return undefined;
	const kept: unknown[] = [];
	for (const message of messages) {
		const { role, content } = message as { role?: string; content?: unknown };
		if (role === 'assistant' || role === 'tool') kept.push(message);
		else if (role === 'user') {
			if (typeof content !== 'string' || content.length > MAX_USER_TEXT) return undefined;
			// The stream echoes the server's case message back to the client; the server writes its own again.
			if (!content.startsWith(TRIAGE_CASE_PREFIX)) kept.push(message);
		}
		// `system`, `developer`, `activity` and `reasoning` from a client are dropped: the instructions are the server's.
	}
	return kept;
}

const requireSubject: RequestHandler = (_req: Request, res: Response, next: NextFunction) => {
	const subject = accessTokenOf(res).subject;
	if (!subject || !SUBJECT.test(subject)) return void sendProblem(res, 403, 'The access token names no user.');
	res.locals['triageSubject'] = subject;
	next();
};

/**
 * Mounts the AI triage assistant. The order of the middleware is the contract: the shared per-address limiter, then
 * the access token and the Appointment scope, then the per-login limiter (keyed on the verified `sub`), then the body
 * check, then the daily cap, and only then the Appointment lookup and the model. Every refusal before the model
 * costs no OpenRouter request.
 */
export function registerTriageRoutes(
	app: Express,
	accessTokens: AccessTokenVerifier,
	preAuth: readonly RequestHandler[],
	deps: TriageDeps,
): TriageStreams {
	const open = new Set<AbortController>();
	const perMinute = rateLimit({
		windowMs: 60_000,
		limit: deps.config?.perMinute ?? 20,
		standardHeaders: 'draft-8',
		legacyHeaders: false,
		keyGenerator: (_req, res) => res.locals['triageSubject'] as string,
		handler: (_req, res) => quotaProblem(res, 429, 'minute', 'Too many assistant requests. Try again in a minute.'),
	});
	app.post(
		TRIAGE_PATH,
		...preAuth,
		requireScope(accessTokens, CLINICIAN_APPOINTMENT_SCOPE),
		requireSubject,
		perMinute,
		async (req: Request, res: Response, next: NextFunction) => {
			try {
				await converse(req, res, deps, open);
			} catch (error) {
				next(error);
			}
		},
	);

	return {
		endAll() {
			for (const controller of open) controller.abort();
		},
	};
}

async function converse(req: Request, res: Response, deps: TriageDeps, open: Set<AbortController>): Promise<void> {
	const id = AppointmentId.safeParse(req.params['id']);
	const body = await chatParamsFromRequestBody(req.body).catch(() => undefined);
	const messages = body && clientMessages(body.messages);
	if (!id.success || !body || !messages) return void sendProblem(res, 400, 'The assistant request is invalid.');

	// No Station means no clinician work: refused before anything is spent, like every Scheduling route.
	const actor = actorOf(accessTokenOf(res));
	if (actor?.kind !== 'clinician') return void sendProblem(res, 403, 'The access token grants no Station.');

	const now = deps.scheduling.now();
	const subject = res.locals['triageSubject'] as string;
	const spent = await deps.quota.take(subject, now);
	if (!spent.allowed) {
		res.set('Retry-After', String(Math.max(1, Math.ceil((spent.resetsAt.getTime() - now.getTime()) / 1000))));
		return quotaProblem(res, 429, 'daily', 'The daily assistant quota is used up. It resets at midnight UTC.');
	}
	if (!deps.config) return quotaProblem(res, 503, 'off', 'The assistant is not configured.');

	const appointment = await deps.scheduling.reads.findAppointment(id.data.toLowerCase());
	// A clinician of another Station learns nothing: the answer is the one for an Appointment that is not there.
	if (!appointment || !mayWorkStation(actor, appointment.stationId)) {
		return void sendProblem(res, 404, 'Appointment not found.');
	}

	const { config } = deps;
	const abortController = new AbortController();
	open.add(abortController);
	res.on('close', () => {
		abortController.abort();
		open.delete(abortController);
	});
	const observations = clinicalStores(deps.db).observations;
	const tools = createTriageTools(
		{ actor, appointment },
		{
			scheduling: deps.scheduling.store,
			recentObservations: async (patientId, limit) =>
				(await observations.page(undefined, { kind: 'patient', patientId }, { size: limit })).rows,
		},
	);
	const run = await runWithFallback(
		config.models,
		(model) =>
			createOpenRouterText(model as OpenRouterModel, config.apiKey, {
				...(config.baseUrl ? { serverURL: config.baseUrl } : {}),
				// The fallback list does the retrying: the SDK's own retries would hold the clinician up.
				retryConfig: { strategy: 'none' },
				timeoutMs: MODEL_TIMEOUT_MS,
			}),
		{
			messages: [caseMessage(appointment), ...messages] as never,
			systemPrompts: [SYSTEM_PROMPT],
			tools,
			threadId: body.threadId,
			runId: body.runId,
			...(body.parentRunId ? { parentRunId: body.parentRunId } : {}),
			...(body.resume ? { resume: body.resume } : {}),
			abortController,
		},
		(model, status) => deps.log?.('triage model failed, trying the next', { model, status }),
	);
	if (!run.ok) {
		return run.failure === 'rate-limited'
			? quotaProblem(res, 429, 'provider', 'The free model quota is used up for now. Try again later.')
			: quotaProblem(res, 503, 'unavailable', 'The assistant is unavailable. Try again later.');
	}

	res.writeHead(200, {
		'content-type': 'text/event-stream',
		'cache-control': 'no-cache, no-transform',
		'x-accel-buffering': 'no',
	});
	Readable.fromWeb(toServerSentEventsStream(run.stream, abortController) as never).pipe(res);
}
