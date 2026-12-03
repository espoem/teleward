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
	/** The urgency in force when the proposal was signed: Apply refuses once the Appointment has moved on. */
	current: number;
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
	cur: z.int(),
	rat: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
	mdl: z.string(),
});

const rationaleHash = (rationale: string): string => createHash('sha256').update(rationale).digest('hex');

/** What a verified token says about the case, whatever call it is presented with. */
export interface ProposalFacts {
	id: string;
	appointmentId: string;
	urgency: number;
	rationaleHash: string;
	current: number;
	model: string;
}

export interface ProposalSigner {
	/** Signs a proposal that expires `ttlMs` after `now`. */
	issue(proposal: Omit<Proposal, 'id'>, now: Date): Promise<string>;
	/**
	 * The proposal a token vouches for, or `undefined` when the token is missing, forged, expired, made for another
	 * clinician, or carries other values than the ones given. `expected` is the call the client resumed with.
	 */
	verify(
		token: string | undefined,
		expected: Omit<Proposal, 'id' | 'model' | 'current'>,
		now: Date,
	): Promise<Pick<Proposal, 'id' | 'model' | 'current'> | undefined>;
	/**
	 * What a genuine, unexpired token issued to this clinician says, without a call to compare it with. The route uses it
	 * to refuse a stale Apply before the model is asked, and to revoke a dismissed proposal.
	 */
	read(token: string | undefined, subject: string, now: Date): Promise<ProposalFacts | undefined>;
}

export function createProposalSigner(secret: string, ttlMs: number): ProposalSigner {
	const key = new TextEncoder().encode(secret);
	return {
		issue(proposal, now) {
			return new SignJWT({
				apt: proposal.appointmentId,
				urg: proposal.urgency,
				cur: proposal.current,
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
		async read(token, subject, now) {
			if (!token || token.length > 2048) return undefined;
			try {
				const { payload } = await jwtVerify(token, key, {
					algorithms: ['HS256'],
					audience: AUDIENCE,
					subject,
					currentDate: now,
					requiredClaims: ['jti', 'exp'],
				});
				const claims = z.safeParse(Claims, payload);
				if (!claims.success) return undefined;
				const { jti, apt, urg, rat, cur, mdl } = claims.data;
				return { id: jti, appointmentId: apt, urgency: urg, rationaleHash: rat, current: cur, model: mdl };
			} catch (error) {
				if (error instanceof joseErrors.JOSEError) return undefined;
				throw error;
			}
		},
		async verify(token, expected, now) {
			const facts = await this.read(token, expected.subject, now);
			const same =
				facts?.appointmentId === expected.appointmentId &&
				facts.urgency === expected.urgency &&
				facts.rationaleHash === rationaleHash(expected.rationale);
			return facts && same ? { id: facts.id, model: facts.model, current: facts.current } : undefined;
		},
	};
}
