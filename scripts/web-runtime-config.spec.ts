import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyRuntimeConfig, PLACEHOLDERS } from '../deploy/web-runtime-config.ts';

const ISSUER = 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_AbCdEf123';
let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'web-runtime-config-'));
	mkdirSync(join(dir, 'client/assets'), { recursive: true });
	mkdirSync(join(dir, 'server'), { recursive: true });
	writeFileSync(
		join(dir, 'client/assets/entry.js'),
		`const a="${PLACEHOLDERS.VITE_COGNITO_ISSUER}",b="${PLACEHOLDERS.VITE_COGNITO_CLIENT_ID}";`,
	);
	writeFileSync(
		join(dir, 'server/index.js'),
		`x("${PLACEHOLDERS.VITE_COGNITO_ISSUER}");y("${PLACEHOLDERS.VITE_MEDIA_GATEWAY_URL}")`,
	);
	writeFileSync(join(dir, 'client/assets/readme.txt'), PLACEHOLDERS.VITE_COGNITO_ISSUER);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('applyRuntimeConfig', () => {
	it('replaces a placeholder in the client and the server bundle and leaves other files alone', () => {
		const result = applyRuntimeConfig(dir, {
			VITE_COGNITO_ISSUER: ISSUER,
			VITE_MEDIA_GATEWAY_URL: 'wss://media.example.com',
		});
		expect(result.replaced).toEqual(['VITE_COGNITO_ISSUER', 'VITE_MEDIA_GATEWAY_URL']);
		expect(readFileSync(join(dir, 'client/assets/entry.js'), 'utf8')).toContain(`"${ISSUER}"`);
		expect(readFileSync(join(dir, 'server/index.js'), 'utf8')).toBe(`x("${ISSUER}");y("wss://media.example.com")`);
		expect(readFileSync(join(dir, 'client/assets/readme.txt'), 'utf8')).toBe(PLACEHOLDERS.VITE_COGNITO_ISSUER);
	});

	it('keeps a placeholder whose variable is unset or empty, and says so', () => {
		const result = applyRuntimeConfig(dir, { VITE_COGNITO_ISSUER: ISSUER, VITE_COGNITO_CLIENT_ID: '' });
		expect(result.unset).toContain('VITE_COGNITO_CLIENT_ID');
		expect(readFileSync(join(dir, 'client/assets/entry.js'), 'utf8')).toContain(PLACEHOLDERS.VITE_COGNITO_CLIENT_ID);
	});

	it('writes nothing when no variable is set, so a read-only filesystem still starts', () => {
		for (const file of ['client/assets/entry.js', 'server/index.js']) chmodSync(join(dir, file), 0o444);
		expect(applyRuntimeConfig(dir, {}).replaced).toEqual([]);
	});

	it('is idempotent: a restart of the same container finds the value already in place', () => {
		const env = { VITE_COGNITO_ISSUER: ISSUER };
		applyRuntimeConfig(dir, env);
		const before = readFileSync(join(dir, 'client/assets/entry.js'), 'utf8');
		expect(applyRuntimeConfig(dir, env).replaced).toEqual(['VITE_COGNITO_ISSUER']);
		expect(readFileSync(join(dir, 'client/assets/entry.js'), 'utf8')).toBe(before);
	});

	it('refuses a value for a variable the build does not hold', () => {
		expect(() => applyRuntimeConfig(dir, { VITE_COGNITO_TOKEN_ENDPOINT: 'https://example.com/token' })).toThrow(
			'is the image current',
		);
	});

	it.each([
		['a double quote', 'https://example.com/"+alert(1)+"'],
		['a backslash', 'https://example.com/\\'],
		['a single quote', "https://example.com/'"],
		['a backtick', 'https://example.com/`'],
		['a space', 'https://example.com/a b'],
		['a trailing newline', 'https://example.com/\n'],
		['a control character', 'https://example.com/\u0001'],
		['a C1 control character', 'https://example.com/\u0085'],
		['a script end tag', 'https://example.com/</script>'],
		['a longer value than 2048 characters', `https://example.com/${'a'.repeat(2048)}`],
	])('rejects a value with %s, before it touches a file', (_name, value) => {
		const before = readFileSync(join(dir, 'client/assets/entry.js'), 'utf8');
		expect(() => applyRuntimeConfig(dir, { VITE_COGNITO_ISSUER: value })).toThrow('cannot go into the built app');
		expect(readFileSync(join(dir, 'client/assets/entry.js'), 'utf8')).toBe(before);
	});

	it('scans a large build quickly', () => {
		writeFileSync(join(dir, 'client/assets/big.js'), 'a'.repeat(5_000_000));
		const started = performance.now();
		applyRuntimeConfig(dir, { VITE_COGNITO_ISSUER: ISSUER });
		expect(performance.now() - started).toBeLessThan(1000);
	});
});

describe('deploy/web.Dockerfile', () => {
	const dockerfile = readFileSync(new URL('../deploy/web.Dockerfile', import.meta.url), 'utf8');

	it.each(Object.entries(PLACEHOLDERS))('builds with the placeholder of %s', (name, placeholder) => {
		expect(dockerfile).toContain(`${name}=${placeholder}`);
	});

	it('runs the runtime config before the server', () => {
		expect(dockerfile).toMatch(/node web-runtime-config\.ts && exec node_modules\/\.bin\/react-router-serve/);
	});
});
