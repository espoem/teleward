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

	it('uses the read-only GITHUB_TOKEN instead of a gated empty expression', () => {
		expect(smoke).toContain('NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}');
		expect(smoke).not.toContain("secrets.GH_PACKAGES_TOKEN || secrets.GITHUB_TOKEN) || ''");
	});
});
