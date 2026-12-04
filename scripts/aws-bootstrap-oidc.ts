// One-time bootstrap of GitHub's access to the account (docs/runbooks/production.md, step "Bootstrap").
//
//   AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-bootstrap-oidc.ts            prints the plan, changes nothing
//   AWS_PROFILE=espoem AWS_REGION=eu-north-1 node scripts/aws-bootstrap-oidc.ts --apply    creates it (the owner runs this)
//
// Creates the GitHub OIDC identity provider, the deploy role (trusts only this repository's `production` environment),
// and the two customer managed policies that `cdk bootstrap --cloudformation-execution-policies` takes in place of
// AdministratorAccess. `--with-teardown-role` adds the scheduled teardown role (trusts the `production-teardown`
// environment, which has no reviewer). Run it BEFORE `cdk bootstrap`: the bootstrap command names these policies.
import {
	CreateOpenIDConnectProviderCommand,
	CreatePolicyCommand,
	CreatePolicyVersionCommand,
	CreateRoleCommand,
	GetPolicyCommand,
	GetOpenIDConnectProviderCommand,
	GetRoleCommand,
	IAMClient,
	PutRolePolicyCommand,
	UpdateAssumeRolePolicyCommand,
} from '@aws-sdk/client-iam';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildPlan, REGION, type Plan } from './aws-oidc-policy.ts';

const missing = (error: unknown) => error instanceof Error && /NoSuchEntity/.test(error.name);

async function apply(plan: Plan, iam: IAMClient): Promise<void> {
	try {
		await iam.send(new GetOpenIDConnectProviderCommand({ OpenIDConnectProviderArn: plan.provider.arn }));
		console.log(`provider exists: ${plan.provider.arn}`);
	} catch (error) {
		if (!missing(error)) throw error;
		await iam.send(
			new CreateOpenIDConnectProviderCommand({
				Url: plan.provider.url,
				ClientIDList: [plan.provider.audience],
				Tags: [{ Key: 'project', Value: 'teleward' }],
			}),
		);
		console.log(`created provider: ${plan.provider.arn}`);
	}
	for (const policy of plan.executionPolicies) {
		const document = JSON.stringify(policy.document);
		try {
			await iam.send(new GetPolicyCommand({ PolicyArn: policy.arn }));
			// A managed policy keeps at most five versions; the new one becomes the default.
			await iam.send(
				new CreatePolicyVersionCommand({ PolicyArn: policy.arn, PolicyDocument: document, SetAsDefault: true }),
			);
			console.log(`execution policy exists, new version set: ${policy.name}`);
		} catch (error) {
			if (!missing(error)) throw error;
			await iam.send(
				new CreatePolicyCommand({
					PolicyName: policy.name,
					PolicyDocument: document,
					Tags: [{ Key: 'project', Value: 'teleward' }],
				}),
			);
			console.log(`created execution policy: ${policy.name}`);
		}
	}
	for (const role of plan.roles) {
		const trust = JSON.stringify(role.trust);
		try {
			await iam.send(new GetRoleCommand({ RoleName: role.name }));
			await iam.send(new UpdateAssumeRolePolicyCommand({ RoleName: role.name, PolicyDocument: trust }));
			console.log(`role exists, trust restated: ${role.name}`);
		} catch (error) {
			if (!missing(error)) throw error;
			await iam.send(
				new CreateRoleCommand({
					RoleName: role.name,
					AssumeRolePolicyDocument: trust,
					MaxSessionDuration: 3600,
					Description: `GitHub Actions of espoem/teleward (${role.subject})`,
					Tags: [{ Key: 'project', Value: 'teleward' }],
				}),
			);
			console.log(`created role: ${role.name}`);
		}
		await iam.send(
			new PutRolePolicyCommand({
				RoleName: role.name,
				PolicyName: 'teleward',
				PolicyDocument: JSON.stringify(role.policy),
			}),
		);
		console.log(`policy set: ${role.name}`);
	}
}

export async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
	const { values } = parseArgs({
		args: argv,
		options: {
			apply: { type: 'boolean', default: false },
			'with-teardown-role': { type: 'boolean', default: false },
			'write-documents': { type: 'string' },
		},
		strict: true,
	});
	if (env['AWS_REGION'] !== REGION) throw new Error(`Set AWS_REGION=${REGION}`);
	if (env['AWS_ENDPOINT_URL']) throw new Error('This script targets the real account; unset AWS_ENDPOINT_URL');
	const { Account } = await new STSClient({ region: REGION }).send(new GetCallerIdentityCommand({}));
	if (!Account) throw new Error('STS returned no account');
	const plan = buildPlan(Account, { teardownRole: values['with-teardown-role'] });
	console.log(JSON.stringify(plan, null, 2));
	if (values['write-documents']) {
		// One file per document, for `aws accessanalyzer validate-policy` (docs/runbooks/production.md, step 2).
		const directory = values['write-documents'];
		mkdirSync(directory, { recursive: true });
		for (const role of plan.roles) {
			writeFileSync(join(directory, `trust-${role.name}.json`), JSON.stringify(role.trust));
			writeFileSync(join(directory, `identity-${role.name}.json`), JSON.stringify(role.policy));
		}
		for (const policy of plan.executionPolicies)
			writeFileSync(join(directory, `identity-${policy.name}.json`), JSON.stringify(policy.document));
		console.log(`\nWrote the documents to ${directory}`);
	}
	if (!values.apply) {
		console.log('\nDry run: nothing was changed. Review the plan, then rerun with --apply.');
		return 0;
	}
	await apply(plan, new IAMClient({ region: REGION }));
	console.log(
		`\nSet the repository variable AWS_DEPLOY_ROLE_ARN to arn:aws:iam::${Account}:role/${plan.roles[0]?.name}`,
		`\nThen bootstrap CDK with --cloudformation-execution-policies ${plan.executionPolicies.map((policy) => policy.arn).join(',')}`,
	);
	return 0;
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2), process.env).catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		return 2;
	});
}
