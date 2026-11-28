import { createServer, type Server } from 'node:http';

/**
 * The api process. Ticket 03 replaces this bare HTTP server with the Express modular monolith
 * and adds the database status to the health check.
 */
export function createApiServer(): Server {
	return createServer((request, response) => {
		if (request.method === 'GET' && request.url === '/health') {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(JSON.stringify({ status: 'ok' }));
			return;
		}
		response.writeHead(404, { 'content-type': 'application/problem+json' });
		response.end(JSON.stringify({ type: 'about:blank', title: 'Not Found', status: 404 }));
	});
}
