import { createServer, type Server } from 'node:http';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';
import type { AccessTokenVerifier } from './infrastructure/identity/access-token.js';
import { sendProblem } from './interface/http/problem.js';
import { requireScope } from './interface/http/require-scope.js';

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
		const fhir = express.Router();
		// In memory and per task: the WAF and ALB add the edge limit at deploy (ticket 17).
		fhir.use(
			rateLimit({
				windowMs: 60_000,
				limit: rateLimitPerMinute,
				standardHeaders: 'draft-8',
				legacyHeaders: false,
				handler: (_req, res) => sendProblem(res, 429, 'Too many requests. Retry after the RateLimit reset time.'),
			}),
		);
		// Clinicians search patients with the SMART scope user/*.read; patients hold patient/*.read instead.
		fhir.get('/Patient', requireScope(accessTokens, 'user/*.read'), (_req: Request, res: Response) => {
			res.type('application/fhir+json').json({ resourceType: 'Bundle', type: 'searchset', total: 0, entry: [] });
		});
		app.use('/fhir', fhir);
	}

	app.use((_req: Request, res: Response) => sendProblem(res, 404));

	// Never pass err.message on: for a 500 it carries internals such as SQL errors.
	app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
		const status =
			typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number' ? err.status : 500;
		sendProblem(res, status >= 400 && status <= 599 ? status : 500);
	});

	return app;
}

export function createApiServer(options: ApiServerOptions): Server {
	const app = createExpressApp(options);
	return createServer(app);
}
