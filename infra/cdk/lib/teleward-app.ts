import { App, Tags } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as z from 'zod/mini';
import { GuardrailsStack } from './guardrails-stack.ts';
import { RegistryStack } from './registry-stack.ts';
import { TelewardStack } from './teleward-stack.ts';
import { EXPIRES_AT_TAG, expiresAt } from './ttl.ts';

/** The one region of the account (docs/runbooks/production.md): every other region answers AccessDenied. */
export const REGION = 'eu-north-1';
/** AWS Budgets exists as a CloudFormation resource in us-east-1 only (cfn-lint: not in eu-north-1); the owner deploys it once. */
export const BUDGETS_REGION = 'us-east-1';

const Context = z.object({
	stage: z.prefault(z.string().check(z.regex(/^[a-z][a-z0-9]{0,11}$/)), 'demo'),
	ttlHours: z.prefault(z.string(), '1'),
	/** The commit the images were pushed under; without it only the registry stack exists. */
	imageTag: z.optional(z.string().check(z.regex(/^[0-9a-f]{40}$/))),
	functionsDir: z.prefault(z.string(), '.build/functions'),
	preTokenDir: z.prefault(z.string(), '.build/pre-token'),
	adotLayerArn: z.optional(
		z.string().check(z.regex(/^arn:aws:lambda:eu-north-1:\d{12}:layer:[A-Za-z0-9_-]+:\d{1,5}$/)),
	),
	providerEventBusName: z.optional(z.string().check(z.regex(/^[A-Za-z0-9._/-]{1,256}$/))),
	webOrigin: z.optional(z.url({ protocol: /^https$/ })),
	budgetUsd: z.prefault(z.coerce.number().check(z.int(), z.gte(1), z.lte(1000)), 20),
});

export type TelewardContext = z.infer<typeof Context>;

/** The stacks of one deployment. The `-registry` stack comes first so the images exist before the services. */
export function buildApp(
	rawContext: Record<string, unknown>,
	options: { now?: Date; code?: { functions: lambda.Code; preToken: lambda.Code } } = {},
): App {
	const context = z.parse(Context, rawContext);
	const app = new App();
	// The account stays open: with a concrete account CDK would look the availability zones up, which calls AWS at
	// synth. The CLI resolves the account from the session at deploy time.
	const env = { region: REGION };
	const stackName = `teleward-${context.stage}`;
	const registry = new RegistryStack(app, `${stackName}-registry`, { env });
	if (context.imageTag) {
		new TelewardStack(app, stackName, {
			env,
			stage: context.stage,
			imageTag: context.imageTag,
			repositories: registry.repositories,
			functionsCode: options.code?.functions ?? lambda.Code.fromAsset(context.functionsDir),
			preTokenCode: options.code?.preToken ?? lambda.Code.fromAsset(context.preTokenDir),
			...(context.adotLayerArn ? { adotLayerArn: context.adotLayerArn } : {}),
			...(context.providerEventBusName ? { providerEventBusName: context.providerEventBusName } : {}),
			...(context.webOrigin ? { webOrigin: context.webOrigin } : {}),
		});
	}
	Tags.of(app).add(EXPIRES_AT_TAG, expiresAt(options.now ?? new Date(), context.ttlHours));
	Tags.of(app).add('project', 'teleward');
	Tags.of(app).add('stage', context.stage);
	// The budget outlives every deployment, so it must never carry an expiry (it is created after the app-wide tags).
	const guardrails = new GuardrailsStack(app, 'teleward-guardrails', {
		env: { region: BUDGETS_REGION },
		budgetUsd: context.budgetUsd,
	});
	Tags.of(guardrails).remove(EXPIRES_AT_TAG);
	Tags.of(guardrails).remove('stage');
	return app;
}
