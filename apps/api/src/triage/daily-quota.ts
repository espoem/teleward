import { and, eq, lt, sql } from 'drizzle-orm';
import type { Database } from '../infrastructure/persistence/database.js';
import { triageDailyUsage } from '../infrastructure/persistence/schema.js';

export type QuotaTaken = { allowed: true; used: number } | { allowed: false; resetsAt: Date };

export interface DailyQuota {
	/** Spends one request of the login's day, or says that the day's cap is used up. `subject` is the token's `sub`. */
	take(subject: string, now: Date): Promise<QuotaTaken>;
	/**
	 * Gives back one request of the login's day that `take` spent, for a request no model answered (ADR 0014). A day
	 * that is gone, or a count already at nothing, is left alone.
	 */
	refund(subject: string, now: Date): Promise<void>;
}

/** Usage rows older than this are deleted: a day's count has no use once the day is over. */
const USAGE_RETENTION_DAYS = 7;

/** The UTC day a request counts for: `2026-12-02`. */
const dayOf = (now: Date): string => now.toISOString().slice(0, 10);

/** Midnight UTC after `now`, when the next day's budget starts. */
const nextMidnight = (now: Date): Date =>
	new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));

/**
 * Deletes the usage of days before the retention window, for every login: a day's count has no use once the day is
 * over, whoever's it was, and one login's sweep leaves the others no worse. The index on `day` serves it.
 */
async function prune(db: Database, now: Date): Promise<void> {
	const cutoff = dayOf(new Date(now.getTime() - USAGE_RETENTION_DAYS * 86_400_000));
	await db.delete(triageDailyUsage).where(lt(triageDailyUsage.day, cutoff));
}

/**
 * The daily cap per login, kept in PostgreSQL so a restart or a second task forgets nothing. One statement does the
 * check and the increment: it inserts the first use of the day, or adds one only while the count is under the cap,
 * and returns no row once the cap is reached. Two requests at cap minus one cannot both pass.
 */
export function postgresDailyQuota(
	db: Database,
	cap: number,
	log: (message: string, fields: Record<string, unknown>) => void = () => undefined,
): DailyQuota {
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
			// The first request of a login's day is the moment to sweep the old days: one cheap delete a day per login.
			// Best effort: the request has its day request already, and a failed sweep must not turn it into a 500.
			if (row?.used === 1)
				await prune(db, now).catch((error: unknown) => log('triage usage prune failed', { error: String(error) }));
			return row ? { allowed: true, used: row.used } : { allowed: false, resetsAt: nextMidnight(now) };
		},
		async refund(subject, now) {
			const day = dayOf(now);
			const here = and(eq(triageDailyUsage.subject, subject), eq(triageDailyUsage.day, day));
			// The count may not reach 0 (a CHECK keeps it at 1 or more): the last request's row is deleted instead.
			await db.transaction(async (tx) => {
				const [row] = await tx.select({ used: triageDailyUsage.used }).from(triageDailyUsage).where(here).for('update');
				if (!row) return;
				if (row.used > 1)
					await tx
						.update(triageDailyUsage)
						.set({ used: row.used - 1 })
						.where(here);
				else await tx.delete(triageDailyUsage).where(here);
			});
		},
	};
}
