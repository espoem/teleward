import { STATUS_CODES } from 'node:http';
import type { Response } from 'express';

/** Writes an RFC 9457 problem details response. */
export function sendProblem(res: Response, status: number, detail?: string): void {
	res
		.status(status)
		.type('application/problem+json')
		.json({ type: 'about:blank', title: STATUS_CODES[status] ?? 'Error', status, ...(detail ? { detail } : {}) });
}
