import { renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Writes `contents` to a file only its owner can read. The data goes to a 0600 temp file in the same
 * directory and is renamed over the target, so the file is never empty or world-readable, even when the run
 * dies midway or the target already existed with another mode.
 */
export function writePrivateFile(path: string | URL, contents: string): void {
	const target = path instanceof URL ? fileURLToPath(path) : path;
	const temp = join(dirname(target), `.${basename(target)}.${process.pid}.tmp`);
	writeFileSync(temp, contents, { mode: 0o600 });
	renameSync(temp, target);
}
