import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireLock, MAX_LOCK_AGE_MS, UNREADABLE_GRACE_MS } from './run-lock.ts';

const dir = mkdtempSync(join(tmpdir(), 'run-lock-'));
const lock = join(dir, 'x.lock');
afterEach(() => {
	for (const name of readdirSync(dir)) rmSync(join(dir, name), { force: true });
});

/** Back-dates the lock file, as if it had been written `ageMs` ago. */
function ageLock(ageMs: number): void {
	const then = new Date(Date.now() - ageMs);
	utimesSync(lock, then, then);
}
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('acquireLock', () => {
	it('refuses a second holder while the first lives, and frees the lock on release', () => {
		const release = acquireLock(lock);
		expect(() => acquireLock(lock)).toThrow(/Another run is in progress/);
		release();
		expect(existsSync(lock)).toBe(false);
		const again = acquireLock(lock);
		expect(existsSync(lock)).toBe(true);
		again();
	});

	it('takes over a lock whose holder is gone', () => {
		writeFileSync(lock, '2147483646');
		const release = acquireLock(lock);
		expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
		release();
		expect(existsSync(lock)).toBe(false);
	});

	it('takes over a lock file with no readable pid once it is past the grace period', () => {
		writeFileSync(lock, 'garbage\n');
		ageLock(UNREADABLE_GRACE_MS + 1000);
		const release = acquireLock(lock);
		expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
		release();
	});

	it('does not remove a lock another process took after a takeover', () => {
		const release = acquireLock(lock);
		writeFileSync(lock, String(process.ppid));
		release();
		expect(existsSync(lock)).toBe(true);
	});

	it('holds a lock file that is still empty: another run is mid-write, not gone', () => {
		writeFileSync(lock, '');
		expect(() => acquireLock(lock)).toThrow(/Another run is in progress/);
		expect(readFileSync(lock, 'utf8')).toBe('');
		writeFileSync(lock, 'garbage');
		expect(() => acquireLock(lock)).toThrow(/Another run is in progress/);
	});

	it('takes over an empty lock file that has sat there past the grace period', () => {
		writeFileSync(lock, '');
		ageLock(UNREADABLE_GRACE_MS + 1000);
		acquireLock(lock)();
		expect(existsSync(lock)).toBe(false);
	});

	it('never shows a lock without its pid: the file appears complete, and no temp file stays', () => {
		const release = acquireLock(lock);
		expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
		expect(readdirSync(dir)).toEqual(['x.lock']);
		release();
		expect(readdirSync(dir)).toEqual([]);
	});

	it('takes over a lock whose pid is alive but whose age is past the maximum: the pid was recycled', () => {
		writeFileSync(lock, String(process.ppid));
		expect(() => acquireLock(lock)).toThrow(/Another run is in progress/);
		ageLock(MAX_LOCK_AGE_MS + 1000);
		const release = acquireLock(lock);
		expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
		release();
	});

	it('takes a lock given as a file URL, the way the bootstrap names it', () => {
		const release = acquireLock(pathToFileURL(lock));
		expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
		expect(readdirSync(dir)).toEqual(['x.lock']);
		release();
		expect(existsSync(lock)).toBe(false);
	});
});
