import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const deploy = read('deploy.yml');
const teardown = read('teardown.yml');

describe('the AWS workflows', () => {
	it('runs the teardown every hour, so a forgotten stack is bounded by the next run (ADR 0016)', () =>
		expect(teardown).toContain('cron: "17 * * * *"'));

	it('gives the teardown its own environment, which the teardown role trusts, and not the deploy approval', () => {
		expect(teardown).toContain('environment: production-teardown');
		expect(teardown).not.toContain('environment: production\n');
		expect(deploy).toContain('environment: production\n');
	});

	it.each([
		['deploy.yml', deploy],
		['teardown.yml', teardown],
	])('%s refuses a ref other than main, whatever the environment allows', (_name, text) =>
		expect(text).toContain("github.ref == 'refs/heads/main'"),
	);

	it('offers one to four hours, defaulting to one, and validates the input again', () => {
		expect(deploy).toContain('options: ["1", "2", "3", "4"]');
		expect(deploy).toContain('default: "1"');
		expect(deploy).toContain('^[1-4]$');
	});

	it('has no ADOT lookup step: the layer version is pinned in the stack', () => {
		expect(deploy).not.toMatch(/list-layer-versions|ADOT_LAYER_ARN|adotLayerArn/);
	});
});
