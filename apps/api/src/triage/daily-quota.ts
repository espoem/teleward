import { lt, sql } from 'drizzle-orm';
import type { Database } from '../infrastructure/persistence/database.js';
import { triageDailyUsage } from '../infrastructure/persistence/schema.js';

export type QuotaTaken = { allowed: true; used: number } | { allowed: false; resetsAt: Date };

export interface DailyQuota {
	/** Spends one request of the login's day, or says that the day's cap is used up. `subject` is the token's `sub`. */
	take(subject: string, now: Date): Promise<QuotaTaken>;
}

/** The UTC day a request counts for: `2026-12-02`. */
const dayOf = (now: Date): string => now.toISOString().slice(0, 10);

/** Midnight UTC after `now`, when the next day's budget starts. */
const nextMidnight = (now: Date): Date =>
	new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

/**
 * The daily cap per login, kept in PostgreSQL so a restart or a second task forgets nothing. One statement does the
 * check and the increment: it inserts the first use of the day, or adds one only while the count is under the cap,
 * and returns no row once the cap is reached. Two requests at cap minus one cannot both pass.
 */
export function postgresDailyQuota(db: Database, cap: number): DailyQuota {
	return {
		async take(subject, now) {
			const [row] = await db
				.insert(triageDailyUsage)
				.values({ subject, day: dayOf(now), used: 1 })
				.onConflictDoUpdate({
					target: [triageDailyUsage.subject, triageDailyUsage.day],
					set: { used: sql`${triageDailyUsage.used} + 1` },
					setWhere: lt(triageDailyUsage.used, cap),
				})
				.returning({ used: triageDailyUsage.used });
			return row ? { allowed: true, used: row.used } : { allowed: false, resetsAt: nextMidnight(now) };
		},
	};
}
