// Persisted GraphQL operations. The web app owns its documents (apps/web/app/graphql/*.graphql) and sends only
// their sha256 hash; the api answers a hash it finds in the manifest this script writes. Production accepts no
// other operation, so a stolen token cannot run an arbitrary query (docs/adr/0007).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DOCUMENTS = new URL('../apps/web/app/graphql/', import.meta.url);
const MANIFEST = new URL('../apps/api/src/interface/http/persisted-operations.json', import.meta.url);

/** `{ sha256 hex of the document text: document text }`, sorted by file name so the output is stable. */
export function buildManifest(directory: URL = DOCUMENTS): Record<string, string> {
	const files = readdirSync(directory)
		.filter((name) => name.endsWith('.graphql'))
		.toSorted();
	return Object.fromEntries(
		files.map((name) => {
			const document = readFileSync(new URL(name, directory), 'utf8');
			return [createHash('sha256').update(document, 'utf8').digest('hex'), document];
		}),
	);
}

export const serialize = (manifest: Record<string, string>): string => `${JSON.stringify(manifest, null, '\t')}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const next = serialize(buildManifest());
	if (process.argv.includes('--check')) {
		if (readFileSync(MANIFEST, 'utf8') !== next) {
			console.error('persisted-operations.json is stale. Run: pnpm graphql:persist');
			process.exit(1);
		}
	} else {
		writeFileSync(MANIFEST, next);
	}
}
