import { createServer, type Server } from 'node:http';
import express, { type Express, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';
import { DEFAULT_THRESHOLDS } from '@teleward/domain';
import type { AccessTokenVerifier } from '@teleward/identity';
import { withLinkedPatient } from './identity/linked-patient.js';
import { createDatabase } from './infrastructure/persistence/database.js';
import { createPgNotifier, type PgNotifier } from './infrastructure/persistence/pg-notifier.js';
import { createRumRouter } from './interface/http/rum-routes.js';
import { createClinicalModule } from './clinical/module.js';
import { registerFhirRoutes } from './clinical/interface/fhir.js';
import { createDirectoryModule } from './directory/module.js';
import { createDirectoryRouter } from './directory/interface/directory-routes.js';
import { errorHandler, sendProblem } from './interface/http/problem.js';
import { sendOutcome } from './interface/http/fhir-outcome.js';
import { openApiDocument } from './interface/http/openapi.js';
import type { SendError } from './interface/http/require-scope.js';
import { registerGraphqlRoutes } from './interface/http/graphql.js';
import type { MonitoringConfig } from './monitoring/application/ports.js';
import { recordObservation } from './monitoring/application/record-observation.js';
import { createMonitoringModule } from './monitoring/module.js';
import { createSchedulingModule, type SchedulingOptions } from './scheduling/module.js';
import { registerSchedulingRoutes } from './scheduling/interface/rest-routes.js';
import { registerSseRoutes, type SseOptions, type WardStreams } from './monitoring/interface/sse.js';
import { DEFAULT_TRIAGE_DAILY_CAP, type TriageConfig } from './triage/config.js';
import { postgresDailyQuota } from './triage/daily-quota.js';
import { registerTriageRoutes, type TriageStreams } from './triage/routes.js';

export interface ApiServerOptions {
	pool: pg.Pool;
	/** Verifies Cognito access tokens; /fhir and /graphql are mounted only when it is given (they fail closed). */
	accessTokens?: AccessTokenVerifier;
	/** Requests per client per minute on /fhir and on /graphql. Defaults to 300. */
	rateLimitPerMinute?: number;
	/** Requests per client per minute on /directory. Defaults to 600. */
	directoryRateLimitPerMinute?: number;
	/** Proxy hops whose X-Forwarded-For is trusted. Default 0: the header is ignored. */
	trustProxyHops?: number;
	/** Development only: GraphQL accepts arbitrary operations and introspection. Default false. */
	development?: boolean;
	/** The Station Observations belong to and the Thresholds that raise Alerts. Defaults to `icu-1` and the bedside defaults. */
	monitoring?: MonitoringConfig;
	/** Tuning of the SSE streams (heartbeat, poll, replay window). The defaults suit production. */
	sse?: SseOptions;
	scheduling?: SchedulingOptions;
	/** OTLP/HTTP collector the browser's telemetry is forwarded to (`/rum`). Unset: it is accepted and dropped. */
	rumCollectorEndpoint?: string;
	/** Requests per client per minute on `/rum`. Defaults to 600. */
	rumRatePerMinute?: number;
	/** The AI triage assistant's settings; absent when no OpenRouter key is set, and the assistant answers 503 (ADR 0014). */
	triage?: TriageConfig | undefined;
}

/** The Station Observations belong to until Beds map Patients to Stations. */
const DEFAULT_STATION_ID = 'icu-1';

export interface ApiServer extends Server {
	/** Ends the open SSE streams so a graceful shutdown is not held open by them. */
	endStreams(): void;
}

export function createExpressApp(options: ApiServerOptions): Express {
	const app = express();
	app.disable('x-powered-by');
	app.use((_req, res, next) => {
		res.setHeader('X-Content-Type-Options', 'nosniff');
		res.setHeader('Referrer-Policy', 'no-referrer');
		res.setHeader('X-Frame-Options', 'DENY');
		next();
	});
	// Before the app-wide JSON parser: the RUM routes have their own, smaller body limit (docs/adr/0013).
	app.use(
		'/rum',
		createRumRouter({ collectorEndpoint: options.rumCollectorEndpoint, ratePerMinute: options.rumRatePerMinute }),
	);
	// FHIR clients send application/fhir+json; both types carry JSON.
	app.use(express.json({ type: ['application/json', 'application/fhir+json'] }));

	const {
		pool,
		rateLimitPerMinute = 300,
		directoryRateLimitPerMinute = 600,
		trustProxyHops = 0,
		development = false,
		monitoring = { stationId: DEFAULT_STATION_ID, thresholds: DEFAULT_THRESHOLDS },
	} = options;
	// The Patient of a patient token comes from the api's own link table, never from the token (see linked-patient.ts).
	const accessTokens = options.accessTokens && withLinkedPatient(options.accessTokens, createDatabase(pool));
	// Off unless set, so a client cannot choose its rate-limit identity with a forged X-Forwarded-For.
	if (trustProxyHops > 0) app.set('trust proxy', trustProxyHops);

	// Public Directory read API, rate limited as a router like /fhir below.
	app.use(
		'/directory',
		createDirectoryRouter({ reads: createDirectoryModule(pool), rateLimitPerMinute: directoryRateLimitPerMinute }),
	);

	app.get('/health', async (_req: Request, res: Response) => {
		try {
			await pool.query('SELECT 1');
			res.status(200).json({
				status: 'ok',
				database: 'up',
			});
		} catch {
			res.status(503).json({
				status: 'degraded',
				database: 'down',
			});
		}
	});

	if (accessTokens) {
		// In memory and per task: the WAF and ALB add the edge limit at deploy (ADR 0016). It runs before auth,
		// so a flood of bad tokens is limited too. Each surface answers 429 in its own error format.
		const limiter = (sendError: SendError) =>
			rateLimit({
				windowMs: 60_000,
				limit: rateLimitPerMinute,
				standardHeaders: 'draft-8',
				legacyHeaders: false,
				handler: (_req, res) => sendError(res, 429, 'Too many requests. Retry after the RateLimit reset time.'),
			});
		app.use('/fhir', limiter(sendOutcome));
		// Clinicians read with user/*.read and write with user/*.write; patients hold patient/*.read and see only
		// their own Patient (see compartment.ts).
		const db = createDatabase(pool);
		const notifier = createPgNotifier(pool);
		app.locals['pgNotifier'] = notifier;
		const scheduling = createSchedulingModule(pool, { ...options.scheduling, notifier });
		const monitoringModule = createMonitoringModule(db, monitoring, notifier);
		const clinical = createClinicalModule(db, {
			recordObservation: (values) => recordObservation(monitoringModule.store, monitoringModule.config, values),
		});
		registerFhirRoutes(app, accessTokens, clinical, scheduling);
		registerGraphqlRoutes(app, { clinical, alerts: monitoringModule.store }, accessTokens, [limiter(sendProblem)], {
			development,
		});
		// SSE for live Observations and Alerts: rate limit first, then the Authorization header, never a URL token.
		const streams = registerSseRoutes(app, monitoringModule.wardLog, accessTokens, [limiter(sendProblem)], options.sse);
		app.locals['wardStreams'] = streams;
		// The WaitingRoom streams run on the same hub: one SSE stack, one stream cap, one shutdown.
		registerSchedulingRoutes(app, scheduling, accessTokens, [limiter(sendProblem)], streams.hub);
		// The AI triage assistant: its own per-login limits and daily cap, then the model (ADR 0014).
		app.locals['triageStreams'] = registerTriageRoutes(app, accessTokens, [limiter(sendProblem)], {
			db,
			clinical,
			scheduling,
			quota: postgresDailyQuota(db, options.triage?.dailyCap ?? DEFAULT_TRIAGE_DAILY_CAP, (message, fields) =>
				console.warn(message, fields),
			),
			config: options.triage,
			log: (message, fields) => console.warn(message, fields),
		});
	}

	// OpenAPI 3.1 description of every surface (RFC 9457 errors for REST, OperationOutcome under /fhir).
	app.get('/openapi.json', (_req: Request, res: Response) => {
		res.json(openApiDocument());
	});

	app.use((_req: Request, res: Response) => sendProblem(res, 404));

	app.use(errorHandler);

	return app;
}

export function createApiServer(options: ApiServerOptions): ApiServer {
	const app = createExpressApp(options);
	const server = createServer(app);
	return Object.assign(server, {
		endStreams: () => {
			(app.locals['wardStreams'] as WardStreams | undefined)?.endAll();
			(app.locals['triageStreams'] as TriageStreams | undefined)?.endAll();
			void (app.locals['pgNotifier'] as PgNotifier | undefined)?.close();
		},
	});
}
