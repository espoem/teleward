import { readFileSync } from 'node:fs';

const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

function job(name: string): string {
	const start = workflow.indexOf(`\n  ${name}:`);
	if (start < 0) throw new Error(`job ${name} not found`);
	const rest = workflow.slice(start + 1);
	const next = rest.search(/\n {2}[a-zA-Z0-9_-]+:\n/);
	return next < 0 ? rest : rest.slice(0, next);
}

describe('the kubernetes-smoke job', () => {
	const smoke = job('kubernetes-smoke');

	it('skips fork pull requests like the Trivy image job (G-12)', () => {
		expect(smoke).toContain(
			"if: ${{ github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository }}",
		);
	});

	it('uses the same package token fallback as the other jobs, only inside the install and build steps', () => {
		const expression = 'NODE_AUTH_TOKEN: ${{ secrets.GH_PACKAGES_TOKEN || secrets.GITHUB_TOKEN }}';
		expect(smoke.split(expression)).toHaveLength(3);
		expect(smoke).not.toContain('NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}');
		expect(smoke.slice(0, smoke.indexOf('- name: Install dependencies'))).not.toContain('NODE_AUTH_TOKEN');
	});
});

describe('the Trivy image scan', () => {
	const security = readFileSync(new URL('../.github/workflows/security.yml', import.meta.url), 'utf8');

	it('prints the Trivy version once, before the per-image loop', () => {
		const loop = security.indexOf(
			'for service in api web media-gateway stream-sim; do\n            echo "== teleward-',
		);
		expect(loop).toBeGreaterThan(0);
		expect(security.split('trivy --version')).toHaveLength(2);
		expect(security.indexOf('trivy --version')).toBeLessThan(loop);
	});
});
