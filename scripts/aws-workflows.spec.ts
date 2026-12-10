import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
const deploy = read('deploy.yml');
const teardown = read('teardown.yml');

describe('the AWS workflows', () => {
	it('runs the teardown every hour, so a forgotten stack is bounded by the next run (ADR 0016)', () =>
		expect(teardown).toContain('cron: "17 * * * *"'));

	it.each([
		['deploy.yml', deploy],
		['teardown.yml', teardown],
	])('%s keeps the exit code of a command piped into tee, so a failure cannot end green', (_name, text) => {
		const piped = text.split('      - name: ').filter((step) => step.includes('| tee'));
		for (const step of piped) expect(step).toMatch(/set -o pipefail|PIPESTATUS/);
	});

	it('tears every deploy down after it ends, without waiting for the late schedule', () => {
		expect(teardown).toMatch(/workflow_run:.*\n    workflows: \[deploy\]\n    types: \[completed\]/);
		expect(teardown).toContain("github.event.workflow_run.head_branch == 'main'");
		// A deploy that did not finish is removed at once; a finished one once its expires-at has passed.
		expect(teardown).toContain("github.event.workflow_run.conclusion == 'success'");
		expect(teardown).toContain('STACK_INPUT: ${{ inputs.stack || needs.wait.outputs.stack }}');
	});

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

// Review F4, F5 and F7.
describe('the deploy workflow arms the teardown first', () => {
	it('runs the armed job before the deploy job, which waits for it', () => {
		expect(deploy).toMatch(/\n {2}armed:\n/);
		expect(deploy).toMatch(/\n {2}deploy:\n {4}needs: armed\n/);
	});

	it('refuses without the teardown variable, an active teardown workflow or a successful teardown run in 3 hours', () => {
		const armed = deploy.slice(deploy.indexOf('\n  armed:'), deploy.indexOf('\n  deploy:'));
		expect(armed).toContain('AWS_TEARDOWN_ROLE_ARN');
		expect(armed).toContain('role/teleward-github-teardown$');
		expect(armed).toContain('actions/workflows/teardown.yml');
		expect(armed).toContain('"${state}" != "active"');
		expect(armed).toContain('--status success');
		// The run is not enough: its teardown job must have succeeded, which proves the environment and the role.
		expect(armed).toContain('select(.name == "teardown")');
		expect(armed).toContain('"${conclusion}" == "success"');
		expect(armed).toContain('> 10800');
		expect(armed).toContain('actions: read');
		expect(armed).not.toContain('id-token');
	});

	it('checks the teardown role exists before it creates anything', () => {
		const check = deploy.indexOf('iam get-role --role-name teleward-github-teardown');
		expect(check).toBeGreaterThan(0);
		expect(check).toBeLessThan(deploy.indexOf('Deploy the registry stack'));
	});
});

describe('the session of an hour is renewed before every long phase', () => {
	const steps = deploy.split('\n      - name: ');
	const index = (needle: string) => steps.findIndex((step) => step.startsWith(needle));

	it.each([
		'Build and push the images',
		'Deploy the stack, first pass',
		'Deploy the stack, second pass',
		'Smoke - health',
		'Smoke - EventBridge',
		'Start the clock',
	])('renews just before %s', (name) => {
		expect(steps[index(name) - 1]).toContain('aws-actions/configure-aws-credentials');
	});

	it('keeps the role session at an hour', () => {
		expect(deploy).not.toMatch(/role-duration-seconds: (?!3600)/);
	});
});

const pass = (name: string) => deploy.slice(deploy.indexOf(name), deploy.indexOf('- name:', deploy.indexOf(name) + 1));

describe('the expiry counts from the end of the deploy', () => {
	it('adds a grace to the passes that run while the deploy is going, and none to the last one', () => {
		for (const name of ['Deploy the registry stack', 'Deploy the stack, first pass', 'Deploy the stack, second pass'])
			expect(pass(name)).toContain('graceHours=2');
		const last = pass('Start the clock');
		expect(last).not.toContain('graceHours');
		expect(last).toContain('"${STACK}-registry" "${STACK}"');
	});

	it('does not tear down while a deploy run is in progress or queued, but not for one waiting on the approval', () => {
		expect(teardown).toMatch(/\n {2}teardown:\n {4}name: teardown\n {4}needs: \[wait, idle\]/);
		expect(teardown).toContain("needs.idle.outputs.busy != 'true'");
		for (const status of ['in_progress', 'queued']) expect(teardown).toContain(status);
		// A run waiting for approval can wait for 30 days; it would silence every hourly teardown meanwhile.
		expect(teardown).not.toMatch(/for status in [^;]*waiting/);
		expect(teardown).toContain('--workflow deploy.yml');
	});
});
