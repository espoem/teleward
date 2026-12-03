import { createHash, randomUUID } from 'node:crypto';
import { errors as joseErrors, jwtVerify, SignJWT } from 'jose';
import * as z from 'zod/mini';

// The assistant's proposal, attested by the server (ADR 0014). When the model asks for `assignUrgency`, the server
// signs what was asked for: the Appointment, the urgency, a hash of the rationale, the clinician it was shown to, the
// model and an expiry. Apply sends the token back; the tool runs only with a token that matches the call it carries,
// so a client that edits the history it resumes with (another urgency, another Appointment) gets nothing written.
// The token is a JWS with HMAC-SHA-256 (`jose`), not a format of our own.

const AUDIENCE = 'teleward-triage-proposal';

/** What a proposal token vouches for. */
export interface Proposal {
	/** The token's `jti`: the key of the audit row, so one proposal is applied once. */
	id: string;
	appointmentId: string;
	urgency: number;
	rationale: string;
	/** The `sub` of the clinician the proposal was made for. */
	subject: string;
	model: string;
}

const Claims = z.object({
	jti: z.uuid(),
	sub: z.string(),
	apt: z.uuid(),
	urg: z.int(),
	rat: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
	mdl: z.string(),
});

const rationaleHash = (rationale: string): string => createHash('sha256').update(rationale).digest('hex');

export interface ProposalSigner {
	/** Signs a proposal that expires `ttlMs` after `now`. */
	issue(proposal: Omit<Proposal, 'id'>, now: Date): Promise<string>;
	/**
	 * The proposal a token vouches for, or `undefined` when the token is missing, forged, expired, made for another
	 * clinician, or carries other values than the ones given. `expected` is the call the client resumed with.
	 */
	verify(
		token: string | undefined,
		expected: Omit<Proposal, 'id' | 'model'>,
		now: Date,
	): Promise<Pick<Proposal, 'id' | 'model'> | undefined>;
}

export function createProposalSigner(secret: string, ttlMs: number): ProposalSigner {
	const key = new TextEncoder().encode(secret);
	return {
		issue(proposal, now) {
			return new SignJWT({
				apt: proposal.appointmentId,
				urg: proposal.urgency,
				rat: rationaleHash(proposal.rationale),
				mdl: proposal.model,
			})
				.setProtectedHeader({ alg: 'HS256' })
				.setJti(randomUUID())
				.setSubject(proposal.subject)
				.setAudience(AUDIENCE)
				.setIssuedAt(Math.floor(now.getTime() / 1000))
				.setExpirationTime(Math.floor((now.getTime() + ttlMs) / 1000))
				.sign(key);
		},
		async verify(token, expected, now) {
			if (!token || token.length > 2048) return undefined;
			try {
				const { payload } = await jwtVerify(token, key, {
					algorithms: ['HS256'],
					audience: AUDIENCE,
					subject: expected.subject,
					currentDate: now,
					requiredClaims: ['jti', 'exp'],
				});
				const claims = z.safeParse(Claims, payload);
				if (!claims.success) return undefined;
				const { jti, apt, urg, rat, mdl } = claims.data;
				const same =
					apt === expected.appointmentId && urg === expected.urgency && rat === rationaleHash(expected.rationale);
				return same ? { id: jti, model: mdl } : undefined;
			} catch (error) {
				if (error instanceof joseErrors.JOSEError) return undefined;
				throw error;
			}
		},
	};
}
