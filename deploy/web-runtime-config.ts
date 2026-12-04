// Writes the deployment's settings into the built web app when the container starts (docs/adr/0016).
//
// Vite inlines `import.meta.env.VITE_*` while it builds, so one image would carry one deployment's Cognito pool. The
// image is built with the placeholder values below instead, and this script replaces each placeholder with the value
// of the variable of the same name before the server starts. Run by the image entry point, with Node's native
// TypeScript support: `node web-runtime-config.ts`.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The placeholder baked into the build for each variable. deploy/web.Dockerfile sets the same values. */
export const PLACEHOLDERS = {
	VITE_COGNITO_ISSUER: 'https://runtime-config.invalid/VITE_COGNITO_ISSUER',
	VITE_COGNITO_CLIENT_ID: 'runtime-config-VITE_COGNITO_CLIENT_ID',
	VITE_COGNITO_AUTHORIZATION_ENDPOINT: 'https://runtime-config.invalid/VITE_COGNITO_AUTHORIZATION_ENDPOINT',
	VITE_COGNITO_TOKEN_ENDPOINT: 'https://runtime-config.invalid/VITE_COGNITO_TOKEN_ENDPOINT',
	VITE_COGNITO_LOGOUT_ENDPOINT: 'https://runtime-config.invalid/VITE_COGNITO_LOGOUT_ENDPOINT',
	VITE_MEDIA_GATEWAY_URL: 'wss://runtime-config.invalid/VITE_MEDIA_GATEWAY_URL',
} as const;

export type RuntimeVariable = keyof typeof PLACEHOLDERS;

/** What may stand in a JavaScript string literal untouched: no quote, no backslash, no whitespace, no control character. */
const SAFE_VALUE = /^[A-Za-z0-9._~:/?#@!$&()*+,;=%-]{1,2048}$/;

const SCRIPT_FILE = /\.(?:js|mjs)$/;

function* scriptFiles(directory: string): Generator<string> {
	for (const name of readdirSync(directory)) {
		const path = join(directory, name);
		if (statSync(path).isDirectory()) yield* scriptFiles(path);
		else if (SCRIPT_FILE.test(name)) yield path;
	}
}

export interface RuntimeConfigResult {
	replaced: RuntimeVariable[];
	/** Variables with no value in the environment: their placeholder stays and the feature that reads it fails. */
	unset: RuntimeVariable[];
}

/**
 * Replaces the placeholders in every script under `buildDir`. A value the environment provides must be safe to put
 * in a string literal and its placeholder must still be in the build (or the value already is, after a restart):
 * anything else throws, so a deployment never starts with a half-configured app.
 */
export function applyRuntimeConfig(buildDir: string, env: NodeJS.ProcessEnv): RuntimeConfigResult {
	const files = [...scriptFiles(buildDir)].map((path) => {
		const text = readFileSync(path, 'utf8');
		return { path, text, original: text };
	});
	const result: RuntimeConfigResult = { replaced: [], unset: [] };
	for (const [name, placeholder] of Object.entries(PLACEHOLDERS) as [RuntimeVariable, string][]) {
		const value = env[name];
		if (value === undefined || value === '') {
			result.unset.push(name);
			continue;
		}
		if (!SAFE_VALUE.test(value)) throw new Error(`${name} holds a character that cannot go into the built app`);
		const holders = files.filter((file) => file.text.includes(placeholder));
		if (holders.length === 0 && !files.some((file) => file.text.includes(value))) {
			throw new Error(`${name}: neither its placeholder nor its value is in the build (is the image current?)`);
		}
		for (const file of holders) file.text = file.text.split(placeholder).join(value);
		result.replaced.push(name);
	}
	// Only a file that changed is written, so a container with a read-only root filesystem and no variables still starts.
	for (const file of files) if (file.text !== file.original) writeFileSync(file.path, file.text);
	return result;
}

if (import.meta.main) {
	const { replaced, unset } = applyRuntimeConfig(join(import.meta.dirname, 'build'), process.env);
	console.log(`web runtime config: set ${replaced.join(', ') || 'nothing'}`);
	if (unset.length > 0) console.warn(`web runtime config: not set (placeholders stay): ${unset.join(', ')}`);
}
