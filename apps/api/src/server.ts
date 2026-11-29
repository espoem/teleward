import { createServer, type Server } from 'node:http';
import express, { type Express, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';
import type { AccessTokenVerifier } from './infrastructure/identity/access-token.js';
import { errorHandler, sendProblem } from './interface/http/problem.js';
import { requireScope } from './interface/http/require-scope.js';
import { registerFhirRoutes } from './interface/http/fhir.js';
import { registerGraphqlRoutes } from './interface/http/graphql.js';

export interface ApiServerOptions {
	pool: pg.Pool;
	/** Verifies Cognito access tokens; protected routes are mounted only when it is given. */
	accessTokens?: AccessTokenVerifier;
	/** Requests per client per minute on /fhir. Defaults to 300. */
	rateLimitPerMinute?: number;
	/** Proxy hops whose X-Forwarded-For is trusted. Default 0: the header is ignored. */
	trustProxyHops?: number;
}

export function createExpressApp(options: ApiServerOptions): Express {
	const app = express();
	app.use(express.json());

	const { pool, accessTokens, rateLimitPerMinute = 300, trustProxyHops = 0 } = options;
	// Off unless set, so a client cannot choose its rate-limit identity with a forged X-Forwarded-For.
	if (trustProxyHops > 0) app.set('trust proxy', trustProxyHops);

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
		// In memory and per task: the WAF and ALB add the edge limit at deploy (ticket 17).
		app.use(
			'/fhir',
			rateLimit({
				windowMs: 60_000,
				limit: rateLimitPerMinute,
				standardHeaders: 'draft-8',
				legacyHeaders: false,
				handler: (_req, res) => sendProblem(res, 429, 'Too many requests. Retry after the RateLimit reset time.'),
			}),
		);
		// Clinicians search patients with the SMART scope user/*.read; patients hold patient/*.read instead.
		registerFhirRoutes(app, pool, accessTokens, requireScope);
	}

	registerGraphqlRoutes(app, pool);

	// OpenAPI 3.1 description for the non-FHIR REST surface (RFC 9457 errors).
	app.get('/openapi.json', (_req: Request, res: Response) => {
		res.json({
			openapi: '3.1.0',
			info: { title: 'teleward api', version: '0.1.0' },
			paths: {
				'/health': {
					get: {
						responses: {
							'200': { description: 'Service is healthy' },
							'503': { description: 'Service is degraded' },
						},
					},
				},
			},
			components: {
				schemas: {
					ProblemDetails: {
						type: 'object',
						properties: {
							type: { type: 'string' },
							title: { type: 'string' },
							status: { type: 'integer' },
							detail: { type: 'string' },
						},
					},
				},
			},
		});
	});

	app.use((_req: Request, res: Response) => sendProblem(res, 404));

	app.use(errorHandler);

	return app;
}

export function createApiServer(options: ApiServerOptions): Server {
	const app = createExpressApp(options);
	return createServer(app);
}
