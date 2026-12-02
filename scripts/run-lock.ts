// A lock file for a script that must not run twice at once. Hand-written: the npm lock libraries
// (proper-lockfile, lockfile) have had no release since 2022, and this needs only an atomic create plus a stale check.
import { linkSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** A lock older than this is stale even when its pid is alive: a recycled pid must not hold the lock forever. */
export const MAX_LOCK_AGE_MS = 30 * 60_000;
/** A lock file with no readable pid is taken as held for this long, so a file still being written is never taken. */
export const UNREADABLE_GRACE_MS = 10_000;

const isAlive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: the process exists but belongs to someone else.
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
};

const holderOf = (path: URL | string): number | undefined => {
	try {
		const pid = Number.parseInt(readFileSync(path, 'utf8'), 10);
		return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
	} catch {
		return undefined;
	}
};

const ageOf = (path: URL | string): number => {
	try {
		return Date.now() - statSync(path).mtimeMs;
	} catch {
		// Gone since we looked: the next create decides.
		return Number.POSITIVE_INFINITY;
	}
};

/**
 * Creates the lock atomically; undefined when it exists. The pid goes into a temp file first and `link` puts that
 * complete file in place (it fails with EEXIST, like an exclusive create), so no other run ever finds the lock empty.
 */
function tryCreate(path: URL | string): (() => void) | undefined {
	const temp = `${path instanceof URL ? fileURLToPath(path) : path}.${process.pid}.${randomUUID()}`;
	writeFileSync(temp, String(process.pid), { mode: 0o600, flag: 'wx' });
	try {
		linkSync(temp, path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
		throw error;
	} finally {
		rmSync(temp, { force: true });
	}
	return () => {
		if (holderOf(path) === process.pid) rmSync(path, { force: true });
	};
}

/** Whether the lock a run found is stale: its holder is gone, or it is older than the longest run (a recycled pid). */
function isStale(path: URL | string): boolean {
	const holder = holderOf(path);
	const age = ageOf(path);
	if (age > MAX_LOCK_AGE_MS) return true;
	if (holder === undefined) return age > UNREADABLE_GRACE_MS;
	return !isAlive(holder);
}

/**
 * Takes the lock and returns its release. Throws while another live process holds it. A lock left by a process that
 * no longer exists (a crash, a SIGKILL), one older than `MAX_LOCK_AGE_MS` (the pid may belong to another program by
 * now) and one with no readable pid for longer than `UNREADABLE_GRACE_MS` are taken over.
 */
export function acquireLock(path: URL | string): () => void {
	const first = tryCreate(path);
	if (first) return first;
	if (!isStale(path)) {
		const holder = holderOf(path);
		throw new Error(
			`Another run is in progress (${holder === undefined ? 'pid unknown' : `pid ${holder}`}, lock ${String(path)}). Wait for it to finish.`,
		);
	}
	rmSync(path, { force: true });
	const second = tryCreate(path);
	if (!second) throw new Error(`Cannot take the lock ${String(path)}: another run took it first.`);
	return second;
}
