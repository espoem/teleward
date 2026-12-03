import { fetchServerSentEvents } from '@tanstack/ai-client';
import {
	isStaleProposal,
	quotaCodeOf,
	TRIAGE_PROPOSAL_HEADER,
	triagePath,
	type QuotaCode,
} from '@teleward/scheduling-protocol';

export interface TriageConnectionDeps {
	/** Where the api answers: empty is the page's own origin, which the dev server and the load balancer route to it. */
	apiBase: string;
	/** The signed-in clinician's access token, read at each request and never kept. */
	accessToken: () => string | undefined;
	/** The server's signature of the latest proposal; it travels back with Apply so the server writes only that. */
	proposalToken?: () => string | undefined;
	/**
	 * Called with what a refused request names (a quota state, or `stale` for an Apply that came too late), or
	 * `undefined` when a later request goes through.
	 */
	onQuota: (code: QuotaCode | 'stale' | undefined) => void;
	/** The fetch to use; the global one by default. */
	fetchClient?: typeof fetch;
}

/**
 * The chat connection of one Appointment: TanStack AI's SSE connection with the access token in the Authorization
 * header (never in the URL) and a look at a refused answer. The api tells the quota states apart in the problem body
 * (`errors[].code` of the `quota` field), which the stock client reduces to a status, so the body is read here.
 */
export function triageConnection(appointmentId: string, deps: TriageConnectionDeps) {
	const send = deps.fetchClient ?? ((input, init) => fetch(input, init));
	return fetchServerSentEvents(
		() => `${deps.apiBase}${triagePath(appointmentId)}`,
		() => {
			const proposal = deps.proposalToken?.();
			return {
				headers: {
					authorization: `Bearer ${deps.accessToken() ?? ''}`,
					...(proposal ? { [TRIAGE_PROPOSAL_HEADER]: proposal } : {}),
				},
				fetchClient: async (input, init) => {
					const response = await send(input, init);
					if (response.ok) {
						deps.onQuota(undefined);
					} else if (response.status === 429 || response.status === 503) {
						const body: unknown = await response
							.clone()
							.json()
							.catch(() => undefined);
						deps.onQuota(quotaCodeOf(body));
					} else if (response.status === 409) {
						const body: unknown = await response
							.clone()
							.json()
							.catch(() => undefined);
						deps.onQuota(isStaleProposal(body) ? 'stale' : undefined);
					}
					return response;
				},
			};
		},
	);
}
