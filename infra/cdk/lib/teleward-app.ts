import { App, DefaultStackSynthesizer, Tags } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as z from 'zod/mini';
import { RegistryStack } from './registry-stack.ts';
import { TelewardStack } from './teleward-stack.ts';
import { EXPIRES_AT_TAG, expiresAt } from './ttl.ts';

/**
 * The CDK bootstrap of this project: its own qualifier and toolkit stack, so the account's default bootstrap (and any
 * other project's) shares no role or bucket with this deployment. The same values are in `cdk.json` and in the IAM
 * documents of `scripts/aws-oidc-policy.ts`; a test compares the three.
 */
export const CDK_QUALIFIER = 'tlward';
export const TOOLKIT_STACK_NAME = 'teleward-toolkit';
/** The managed policy the bootstrap creates and every IAM role of the stacks carries (`scripts/aws-oidc-policy.ts`). */
export const BOUNDARY_POLICY_NAME = 'teleward-boundary';

/** The one region of the account (docs/runbooks/production.md): every other region answers AccessDenied. */
export const REGION = 'eu-north-1';

/**
 * The ADOT Application Signals layer for Node.js, version 18 in eu-north-1: created 2026-11-21, compatible with nodejs24.x
 * and x86_64 (`aws lambda get-layer-version-by-arn`, read 2026-12-04). AWS publishes it from account 615299751070 and
 * refuses `lambda list-layer-versions` on it, so the version is pinned here, not looked up. A newer version is a
 * deliberate edit of this line.
 */
export const ADOT_LAYER_ARN = 'arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs:18';

const Context = z.object({
	stage: z.prefault(z.string().check(z.regex(/^[a-z][a-z0-9]{0,11}$/)), 'demo'),
	ttlHours: z.prefault(z.string(), '1'),
	/** Hours added to the expiry while a deploy runs; the last pass passes 0 so the ttl counts from completion. */
	graceHours: z.prefault(z.string(), '0'),
	/** The commit the images were pushed under; without it only the registry stack exists. */
	imageTag: z.optional(z.string().check(z.regex(/^[0-9a-f]{40}$/))),
	functionsDir: z.prefault(z.string(), '.build/functions'),
	preTokenDir: z.prefault(z.string(), '.build/pre-token'),
	adotLayerArn: z.prefault(
		z.string().check(z.regex(/^arn:aws:lambda:eu-north-1:\d{12}:layer:[A-Za-z0-9_-]+:\d{1,5}$/)),
		ADOT_LAYER_ARN,
	),
	providerEventBusName: z.optional(z.string().check(z.regex(/^[A-Za-z0-9._/-]{1,256}$/))),
	webOrigin: z.optional(z.url({ protocol: /^https$/ })),
});

export type TelewardContext = z.infer<typeof Context>;

/** The stacks of one deployment. The `-registry` stack comes first so the images exist before the services. */
export function buildApp(
	rawContext: Record<string, unknown>,
	options: { now?: Date; code?: { functions: lambda.Code; preToken: lambda.Code } } = {},
): App {
	const context = z.parse(Context, rawContext);
	const app = new App({ defaultStackSynthesizer: new DefaultStackSynthesizer({ qualifier: CDK_QUALIFIER }) });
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
			adotLayerArn: context.adotLayerArn,
			...(context.providerEventBusName ? { providerEventBusName: context.providerEventBusName } : {}),
			...(context.webOrigin ? { webOrigin: context.webOrigin } : {}),
		});
	}
	// Every role of every stack, including the ones CDK adds for its own custom resources, carries the boundary the
	// execution policy requires (`iam:PermissionsBoundary`); a role without it cannot even be created.
	iam.PermissionsBoundary.of(app).apply(
		iam.ManagedPolicy.fromManagedPolicyName(registry, 'Boundary', BOUNDARY_POLICY_NAME),
	);
	// An Express service's Tags are create-only: every pass moves expires-at, so a tagged service would be replaced, and
	// its fixed name makes the replacement fail ("already exists", fourth deploy 2026-12-11). The teardown reads the
	// expiry from the stack's tags alone, and the services keep `project` and `stage`, which never change.
	Tags.of(app).add(EXPIRES_AT_TAG, expiresAt(options.now ?? new Date(), context.ttlHours, context.graceHours), {
		excludeResourceTypes: ['AWS::ECS::ExpressGatewayService'],
	});
	Tags.of(app).add('project', 'teleward');
	Tags.of(app).add('stage', context.stage);
	return app;
}
