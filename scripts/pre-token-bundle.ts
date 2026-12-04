// The pre-token-generation Lambda as source files: scripts/pre-token-generation.ts and the shared scopes module,
// types stripped, as ES modules. The floci bootstrap zips them, and the CDK stack deploys the same files.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const stripTypes = (url: string) => stripTypeScriptTypes(readFileSync(new URL(url, import.meta.url), 'utf8'));

/** File name to content. `index.mjs` is the handler (`index.handler`); `scopes.mjs` is its one import. */
export function preTokenGenerationFiles(): Record<string, string> {
	const handler = stripTypes('./pre-token-generation.ts').replace(
		/'\.\.\/packages\/domain\/src\/identity\/scopes\.ts'/,
		"'./scopes.mjs'",
	);
	return { 'index.mjs': handler, 'scopes.mjs': stripTypes('../packages/domain/src/identity/scopes.ts') };
}
