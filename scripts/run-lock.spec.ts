import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from './run-lock.ts';

const dir = mkdtempSync(join(tmpdir(), 'run-lock-'));
const lock = join(dir, 'x.lock');
afterEach(() => rmSync(lock, { force: true }));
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

	it('takes over a lock file with no readable pid', () => {
		writeFileSync(lock, 'garbage\n');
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
});
