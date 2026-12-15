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

	it('skips fork pull requests like the Trivy image job', () => {
		expect(smoke).toContain(
			"github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository",
		);
	});

	it('uses the same package token fallback as the other jobs, only inside the install and build steps', () => {
		const fallback = '${{ secrets.GH_PACKAGES_TOKEN || secrets.GITHUB_TOKEN }}';
		// The install step passes it to the action; the image build step reads it as a BuildKit secret.
		expect(smoke.split(`token: ${fallback}`)).toHaveLength(2);
		expect(smoke.split(`NODE_AUTH_TOKEN: ${fallback}`)).toHaveLength(2);
		expect(smoke).not.toContain('NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}');
		expect(smoke.slice(0, smoke.indexOf('- name: Install dependencies'))).not.toContain('NODE_AUTH_TOKEN');
	});
});

describe('the pnpm-install composite action', () => {
	const workflows = ['ci', 'deploy', 'design', 'teardown'].map((name) => ({
		name,
		text: readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8'),
	}));
	const action = readFileSync(new URL('../.github/actions/pnpm-install/action.yml', import.meta.url), 'utf8');

	it('is the only place that builds the registry auth, so no workflow pastes it', () => {
		const pasted = workflows.filter(({ text }) => text.includes('pnpm_config__auth')).map(({ name }) => name);
		const unused = workflows
			.filter(({ text }) => !text.includes('uses: ./.github/actions/pnpm-install'))
			.map(({ name }) => name);
		expect(pasted).toEqual([]);
		expect(unused).toEqual([]);
		expect(action.split('pnpm_config__auth:')).toHaveLength(2);
	});

	it('withholds the token from fork pull requests and keeps it on the install step alone', () => {
		expect(action).toContain(
			"NODE_AUTH_TOKEN: ${{ (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && inputs.token || '' }}",
		);
		expect(action).not.toContain('GITHUB_ENV');
		expect(action.split('run:')).toHaveLength(2);
	});

	it('passes the filter through env, never into the script text', () => {
		expect(action).toContain('FILTER: ${{ inputs.filter }}');
		expect(action).toContain('${FILTER:+--filter "$FILTER"}');
	});
});

describe('workflow permissions and release concurrency', () => {
	it('grants ci.yml contents: read at the workflow level and the rest per job', () => {
		expect(workflow).toMatch(/\npermissions:\n {2}contents: read\n\n/);
		expect(job('checks')).toContain('actions: read');
		expect(job('integration')).toContain('packages: read');
	});

	it('path-gates heavy PR jobs via changes and summarizes them in ci-gate', () => {
		expect(workflow).toContain('\n  workflow_dispatch:\n');
		expect(job('changes')).toContain('git diff --name-only');
		expect(job('ci-gate')).toContain('if: always()');
		expect(job('ci-gate')).toContain('needs.*.result');
	});

	it('keys the release publish by the resolved tag at job level', () => {
		const release = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
		expect(release).not.toMatch(/\nconcurrency:/);
		expect(release).toContain(
			'group: release-images-${{ matrix.image }}-${{ inputs.tag || needs.release-please.outputs.tag_name }}',
		);
	});
});

describe('the Trivy image scan', () => {
	const security = readFileSync(new URL('../.github/workflows/security.yml', import.meta.url), 'utf8');

	it('uses the package token fallback of the other jobs for the image build', () => {
		expect(security).toContain('NODE_AUTH_TOKEN: ${{ secrets.GH_PACKAGES_TOKEN || secrets.GITHUB_TOKEN }}');
	});

	it('prints the Trivy version once, before the per-image loop', () => {
		const loop = security.indexOf(
			'for service in api web media-gateway stream-sim; do\n            echo "== teleward-',
		);
		expect(loop).toBeGreaterThan(0);
		expect(security.split('trivy --version')).toHaveLength(2);
		expect(security.indexOf('trivy --version')).toBeLessThan(loop);
	});
});
