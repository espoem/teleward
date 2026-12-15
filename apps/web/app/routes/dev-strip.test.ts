import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const webRoot = join(import.meta.dirname, '..', '..');
const buildAssetsDir = join(webRoot, 'build', 'client', 'assets');
const FORBIDDEN_PROD_MARKERS = [
	'doctor@teleward.local',
	'nurse@teleward.local',
	'patient@teleward.local',
	'dev-quick-signin',
];

describe('production bundle dev-only quick sign-in stripping', () => {
	it('gates DevQuickSignIn strictly behind import.meta.env.DEV in home.tsx', () => {
		const source = readFileSync(join(import.meta.dirname, 'home.tsx'), 'utf8');
		expect(source).toContain('import.meta.env.DEV ? <DevQuickSignIn /> : null');
	});

	it('strips all dev quick sign-in markers and emails from built client assets', () => {
		if (!existsSync(buildAssetsDir)) return;
		const jsFiles = readdirSync(buildAssetsDir).filter((file) => file.endsWith('.js'));
		expect(jsFiles.length).toBeGreaterThan(0);
		for (const file of jsFiles) {
			const content = readFileSync(join(buildAssetsDir, file), 'utf8');
			for (const marker of FORBIDDEN_PROD_MARKERS) {
				expect(content, `found dev marker "${marker}" in production asset ${file}`).not.toContain(marker);
			}
		}
	});
});
