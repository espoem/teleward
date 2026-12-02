// A lock file for a script that must not run twice at once. Hand-written: the npm lock libraries
// (proper-lockfile, lockfile) have had no release since 2022, and this needs only exclusive create plus a stale check.
import { closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';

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

/** Creates the lock file exclusively; undefined when it exists. */
function tryCreate(path: URL | string): (() => void) | undefined {
	let fd: number;
	try {
		fd = openSync(path, 'wx', 0o600);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
		throw error;
	}
	writeSync(fd, String(process.pid));
	closeSync(fd);
	return () => {
		if (holderOf(path) === process.pid) rmSync(path, { force: true });
	};
}

/**
 * Takes the lock by exclusive create and returns its release. Throws while another live process holds it. A lock left
 * by a process that no longer exists (a crash, a SIGKILL) is taken over.
 */
export function acquireLock(path: URL | string): () => void {
	const first = tryCreate(path);
	if (first) return first;
	const holder = holderOf(path);
	if (holder !== undefined && isAlive(holder)) {
		throw new Error(`Another run is in progress (pid ${holder}, lock ${String(path)}). Wait for it to finish.`);
	}
	rmSync(path, { force: true });
	const second = tryCreate(path);
	if (!second) throw new Error(`Cannot take the lock ${String(path)}: another run took it first.`);
	return second;
}
