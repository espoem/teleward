import { STATUS_CODES } from 'node:http';
import type { Response } from 'express';
import * as z from 'zod/mini';

// The one RFC 9457 shape for every api error. libraries.md places it in a contracts package; teleward has none
// yet, so it lives here and moves there when that package exists.
export const ProblemDetails = z.object({
	type: z.literal('about:blank'),
	title: z.string(),
	status: z.int().check(z.minimum(400), z.maximum(599)),
	detail: z.optional(z.string()),
});

export type ProblemDetails = z.infer<typeof ProblemDetails>;

/** The title is the HTTP reason phrase. Never pass internals (SQL errors, stack traces) as `detail`. */
export function problem(status: number, detail?: string): ProblemDetails {
	return z.parse(ProblemDetails, {
		type: 'about:blank',
		title: STATUS_CODES[status] ?? 'Error',
		status,
		...(detail ? { detail } : {}),
	});
}

export function sendProblem(res: Response, status: number, detail?: string): void {
	res.status(status).type('application/problem+json').json(problem(status, detail));
}
