import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePrivateFile } from './private-file.ts';

describe('writePrivateFile', () => {
	const dir = mkdtempSync(join(tmpdir(), 'private-file-'));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('creates the file readable by its owner only', () => {
		const path = join(dir, 'new.env');
		writePrivateFile(path, 'A=1\n');
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readFileSync(path, 'utf8')).toBe('A=1\n');
	});

	it('tightens an existing world-readable file', () => {
		const path = join(dir, 'old.env');
		writeFileSync(path, 'OLD=1\n');
		chmodSync(path, 0o644);
		writePrivateFile(path, 'NEW=1\n');
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readFileSync(path, 'utf8')).toBe('NEW=1\n');
	});
});
