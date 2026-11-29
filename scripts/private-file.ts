import { chmodSync, writeFileSync } from 'node:fs';

/** Writes `contents` to a file only its owner can read, whether or not the file already existed. */
export function writePrivateFile(path: string | URL, contents: string): void {
	// `mode` applies only when the file is created, so tighten an existing file before it holds new secrets.
	writeFileSync(path, '', { mode: 0o600 });
	chmodSync(path, 0o600);
	writeFileSync(path, contents);
}
