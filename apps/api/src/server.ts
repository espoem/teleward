import { createServer, STATUS_CODES, type Server } from 'node:http';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type pg from 'pg';

export interface ApiServerOptions {
	pool: pg.Pool;
}

export function createExpressApp(options: ApiServerOptions): Express {
	const app = express();
	app.use(express.json());

	const { pool } = options;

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

	// RFC 9457 404 handler
	app.use((_req: Request, res: Response) => {
		res.setHeader('content-type', 'application/problem+json');
		res.status(404).json({
			type: 'about:blank',
			title: 'Not Found',
			status: 404,
		});
	});

	// RFC 9457 error handler
	app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
		const status =
			typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number' ? err.status : 500;
		// Never echo err.message: for a 500 it carries internals such as SQL errors.
		const title = status >= 500 ? 'Internal Server Error' : (STATUS_CODES[status] ?? 'Error');

		res.setHeader('content-type', 'application/problem+json');
		res.status(status).json({
			type: 'about:blank',
			title,
			status,
		});
	});

	return app;
}

export function createApiServer(options: ApiServerOptions): Server {
	const app = createExpressApp(options);
	return createServer(app);
}
