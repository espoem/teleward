import { STATUS_CODES } from 'node:http';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import * as z from 'zod/mini';

/** FHIR issue-type codes (https://hl7.org/fhir/R4/valueset-issue-type.html) for the HTTP statuses the api sends. */
const ISSUE_CODES: Readonly<Record<number, string>> = {
	400: 'invalid',
	401: 'login',
	403: 'forbidden',
	404: 'not-found',
	409: 'conflict',
	412: 'conflict',
	415: 'not-supported',
	428: 'conflict',
	429: 'throttled',
};

export interface OperationOutcome {
	resourceType: 'OperationOutcome';
	issue: Array<{
		severity: 'error';
		code: string;
		diagnostics: string;
		expression?: string[];
	}>;
}

/**
 * One error issue. `diagnostics` is fixed text chosen by the caller, never an error message. `expression` names
 * the failing element paths of the request (taken from the schema, so no client value is echoed).
 */
export function operationOutcome(
	status: number,
	diagnostics: string,
	expression: readonly string[] = [],
): OperationOutcome {
	return {
		resourceType: 'OperationOutcome',
		issue: [
			{
				severity: 'error',
				code: ISSUE_CODES[status] ?? 'exception',
				diagnostics,
				...(expression.length > 0 ? { expression: expression.slice(0, 10) } : {}),
			},
		],
	};
}

export function sendFhir(res: Response, status: number, body: unknown, headers: Record<string, string> = {}): void {
	res.set(headers).status(status).type('application/fhir+json').json(body);
}

/** Sends an OperationOutcome; the signature matches `sendProblem`, so guards can take either. */
export function sendOutcome(res: Response, status: number, detail?: string, expression: readonly string[] = []): void {
	sendFhir(res, status, operationOutcome(status, detail ?? STATUS_CODES[status] ?? 'Error', expression));
}

/** Everything under /fhir that no route answered. */
export const fhirNotFound: RequestHandler = (_req, res) => sendOutcome(res, 404, 'No such FHIR endpoint.');

/**
 * Error handler for /fhir: any thrown error becomes an OperationOutcome. Only an integer 4xx/5xx status is kept
 * (body-parser sets 400 or 413); the message is never sent.
 */
export const fhirErrorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
	const status = typeof err === 'object' && err !== null && 'status' in err ? err.status : undefined;
	const known = typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599;
	sendOutcome(
		res,
		known ? status : 500,
		known && status < 500 ? 'The request could not be processed.' : 'Internal Server Error',
	);
};

/** The first and only `id` of a resource URL. A malformed id is a resource that does not exist (404). */
export const ResourceId = z.uuid();

/** The dotted element paths of a failed parse, for an OperationOutcome `expression`. No client value is included. */
export function issuePaths(error: { issues: readonly z.core.$ZodIssue[] }): string[] {
	return [...new Set(error.issues.map((issue) => issue.path.map(String).join('.') || '(root)'))];
}
