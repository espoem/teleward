import { createServer, type Server } from 'node:http';
import express, { type Express, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type pg from 'pg';
import type { AccessTokenVerifier } from './infrastructure/identity/access-token.js';
import { errorHandler, sendProblem } from './interface/http/problem.js';
import { requireScope } from './interface/http/require-scope.js';

function mapProviderRow(row: Record<string, unknown>) {
	return {
		id: row.id,
		naturalKey: row.natural_key,
		name: row.name,
		legalName: row.legal_name ?? null,
		providerType: row.provider_type,
		specialties: row.specialties ?? [],
		careForms: row.care_forms ?? [],
		address: row.address,
		geo: row.geo ?? null,
		contacts: row.contacts,
		attribution: row.attribution,
	};
}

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

	// Public Directory read endpoints (no auth): list/search and detail.
	app.get('/directory/providers', async (req: Request, res: Response) => {
		try {
			const search = typeof req.query.search === 'string' ? req.query.search : '';
			const specialty = typeof req.query.specialty === 'string' ? req.query.specialty : '';
			const municipality = typeof req.query.municipality === 'string' ? req.query.municipality : '';
			const params: unknown[] = [];
			const where: string[] = ['TRUE'];
			if (search) {
				params.push(`%${search}%`);
				where.push(`name ILIKE $${params.length}`);
			}
			if (specialty) {
				params.push(specialty);
				where.push(`$${params.length} = ANY(specialties)`);
			}
			if (municipality) {
				params.push(`%${municipality}%`);
				where.push(`address->>'municipality' ILIKE $${params.length}`);
			}
			params.push(50);
			const result = await pool.query(
				`SELECT id, natural_key, version, content_hash, ico, place_of_care_id, name, legal_name, provider_type, specialties, care_forms, address, geo, contacts, attribution
				 FROM directory_providers WHERE ${where.join(' AND ')} ORDER BY name LIMIT $${params.length}`,
				params,
			);
			res.status(200).json({ items: result.rows.map(mapProviderRow), total: result.rowCount ?? 0 });
		} catch {
			sendProblem(res, 500, 'Failed to load the directory.');
		}
	});

	app.get('/directory/providers/:id', async (req: Request, res: Response) => {
		try {
			const result = await pool.query(
				`SELECT id, natural_key, version, content_hash, ico, place_of_care_id, name, legal_name, provider_type, specialties, care_forms, address, geo, contacts, attribution
				 FROM directory_providers WHERE id = $1`,
				[req.params.id],
			);
			if (result.rowCount === 0) {
				sendProblem(res, 404, 'Provider not found.');
				return;
			}
			res.status(200).json(mapProviderRow(result.rows[0]));
		} catch {
			sendProblem(res, 500, 'Failed to load the provider.');
		}
	});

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

	app.use(errorHandler);

	return app;
}

export function createApiServer(options: ApiServerOptions): Server {
	const app = createExpressApp(options);
	return createServer(app);
}
