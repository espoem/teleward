import { App, Tags } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as z from 'zod/mini';
import { RegistryStack } from './registry-stack.ts';
import { TelewardStack } from './teleward-stack.ts';
import { EXPIRES_AT_TAG, expiresAt } from './ttl.ts';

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
			adotLayerArn: context.adotLayerArn,
			...(context.providerEventBusName ? { providerEventBusName: context.providerEventBusName } : {}),
			...(context.webOrigin ? { webOrigin: context.webOrigin } : {}),
		});
	}
	Tags.of(app).add(EXPIRES_AT_TAG, expiresAt(options.now ?? new Date(), context.ttlHours));
	Tags.of(app).add('project', 'teleward');
	Tags.of(app).add('stage', context.stage);
	return app;
}
