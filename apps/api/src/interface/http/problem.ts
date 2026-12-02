import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler, Response } from 'express';
import * as z from 'zod/mini';

// The one RFC 9457 shape for every api error. libraries.md places it in a contracts package; teleward has none
// yet, so it lives here and moves there when that package exists.
export const ProblemDetails = z.object({
	type: z.literal('about:blank'),
	title: z.string(),
	status: z.int().check(z.minimum(400), z.maximum(599)),
	detail: z.optional(z.string()),
	// RFC 9457 extension: the failing fields of a rejected body, by path and a short code. No client value is echoed.
	errors: z.optional(z.array(z.object({ field: z.string(), code: z.string() }))),
});

export type ProblemDetails = z.infer<typeof ProblemDetails>;

/** The title is the HTTP reason phrase. Never pass internals (SQL errors, stack traces) as `detail`. */
export function problem(status: number, detail?: string, errors?: ProblemDetails['errors']): ProblemDetails {
	return z.parse(ProblemDetails, {
		type: 'about:blank',
		title: STATUS_CODES[status] ?? 'Error',
		status,
		...(detail ? { detail } : {}),
		...(errors && errors.length > 0 ? { errors } : {}),
	});
}

export function sendProblem(res: Response, status: number, detail?: string, errors?: ProblemDetails['errors']): void {
	res
		.status(status)
		.type('application/problem+json')
		.json(problem(status, detail, errors));
}

/**
 * Last middleware: any error becomes a problem+json. Only an integer status from 400 to 599 is kept; anything
 * else, including a thrown string, is a 500. The error's message is never sent.
 */
export const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
	const status = typeof err === 'object' && err !== null && 'status' in err ? err.status : undefined;
	sendProblem(
		res,
		typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500,
	);
};
