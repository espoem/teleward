import { createServer, type Server } from 'node:http';
import express, { type Express, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';
import type { AccessTokenVerifier } from '@teleward/identity';
import { createDirectoryRouter } from './interface/http/directory-routes.js';
import { errorHandler, sendProblem } from './interface/http/problem.js';
import { sendOutcome } from './interface/http/fhir-outcome.js';
import { openApiDocument } from './interface/http/openapi.js';
import type { SendError } from './interface/http/require-scope.js';
import { registerFhirRoutes } from './interface/http/fhir.js';
import { registerGraphqlRoutes } from './interface/http/graphql.js';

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
}

export function createExpressApp(options: ApiServerOptions): Express {
	const app = express();
	// FHIR clients send application/fhir+json; both types carry JSON.
	app.use(express.json({ type: ['application/json', 'application/fhir+json'] }));

	const {
		pool,
		accessTokens,
		rateLimitPerMinute = 300,
		directoryRateLimitPerMinute = 600,
		trustProxyHops = 0,
		development = false,
	} = options;
	// Off unless set, so a client cannot choose its rate-limit identity with a forged X-Forwarded-For.
	if (trustProxyHops > 0) app.set('trust proxy', trustProxyHops);

	// Public Directory read API, rate limited as a router like /fhir below.
	app.use('/directory', createDirectoryRouter({ pool, rateLimitPerMinute: directoryRateLimitPerMinute }));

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
		// In memory and per task: the WAF and ALB add the edge limit at deploy (ticket 17). It runs before auth,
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
		registerFhirRoutes(app, pool, accessTokens);
		registerGraphqlRoutes(app, pool, accessTokens, [limiter(sendProblem)], { development });
	}

	// OpenAPI 3.1 description of every surface (RFC 9457 errors for REST, OperationOutcome under /fhir).
	app.get('/openapi.json', (_req: Request, res: Response) => {
		res.json(openApiDocument());
	});

	app.use((_req: Request, res: Response) => sendProblem(res, 404));

	app.use(errorHandler);

	return app;
}

export function createApiServer(options: ApiServerOptions): Server {
	const app = createExpressApp(options);
	return createServer(app);
}
