import { ConsultationAccess, consultationAccessPath } from '@teleward/scheduling-protocol';
import type { EncounterId } from '@teleward/media-protocol';
import * as z from 'zod/mini';

/**
 * What the api said about one caller and one consultation. `denied` means the api answered and refused (no such
 * Encounter, not in progress, not the caller's); `unavailable` means it could not answer, which the gateway never
 * treats as permission.
 */
export type ConsultationVerdict =
	| { outcome: 'allowed'; role: ConsultationAccess['role'] }
	| { outcome: 'denied' }
	/** The api rejected the token itself (401): at connect time that is a 401, mid-call it is an expired session. */
	| { outcome: 'unauthenticated' }
	| { outcome: 'unavailable' };

/** Asks who may use the webcam Stream of an Encounter. The caller's token was already verified by the gateway. */
export type ConsultationAuthorizer = (token: string, encounterId: EncounterId) => Promise<ConsultationVerdict>;

/** Statuses that mean "the api understood the question and the answer is no". Everything else is not an answer. */
const REFUSALS = new Set([403, 404]);

export function createConsultationAuthorizer(options: {
	apiUrl: string;
	timeoutMs: number;
	fetch?: typeof fetch;
}): ConsultationAuthorizer {
	const { apiUrl, timeoutMs } = options;
	const send = options.fetch ?? fetch;
	return async (token, encounterId) => {
		try {
			const response = await send(new URL(consultationAccessPath(encounterId), apiUrl), {
				headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
				signal: AbortSignal.timeout(timeoutMs),
				// A redirect would carry the bearer token to wherever it points.
				redirect: 'manual',
			});
			if (response.status === 401) return { outcome: 'unauthenticated' };
			if (REFUSALS.has(response.status)) return { outcome: 'denied' };
			if (response.status !== 200) return { outcome: 'unavailable' };
			const parsed = z.safeParse(ConsultationAccess, await response.json());
			// An answer about another Encounter is not an answer to this question.
			return parsed.success && parsed.data.encounterId === encounterId
				? { outcome: 'allowed', role: parsed.data.role }
				: { outcome: 'denied' };
		} catch {
			return { outcome: 'unavailable' };
		}
	};
}
