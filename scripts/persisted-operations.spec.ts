import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildManifest, serialize } from './persisted-operations.ts';

describe('persisted operations manifest', () => {
	it('is up to date with the documents of the web app', () => {
		const committed = readFileSync(
			new URL('../apps/api/src/interface/http/persisted-operations.json', import.meta.url),
			'utf8',
		);
		expect(committed, 'run: pnpm graphql:persist').toBe(serialize(buildManifest()));
	});

	it('keys each document by the sha256 of its exact text and ignores other files', () => {
		const directory = mkdtempSync(join(tmpdir(), 'persisted-'));
		writeFileSync(join(directory, 'b.graphql'), 'query B { b }\n');
		writeFileSync(join(directory, 'a.graphql'), 'query A { a }\n');
		writeFileSync(join(directory, 'notes.md'), 'not a document');
		const manifest = buildManifest(pathToFileURL(`${directory}/`));
		expect(Object.values(manifest)).toEqual(['query A { a }\n', 'query B { b }\n']);
		for (const [hash, document] of Object.entries(manifest)) {
			expect(hash).toBe(createHash('sha256').update(document).digest('hex'));
		}
	});
});
