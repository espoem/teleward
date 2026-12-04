import { RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import { Construct } from 'constructs';

/** The images the deploy builds, one repository each. The deploy pushes them before the application stack exists. */
export const IMAGE_NAMES = ['web', 'api', 'media-gateway'] as const;
export type ImageName = (typeof IMAGE_NAMES)[number];

/**
 * The ECR repositories, in a stack of their own so the images can be pushed before the services that pull them are
 * created. Scanning on push is on; the lifecycle rule keeps only the last 5 images. Destroying the stack empties and
 * removes the repositories, so a teardown leaves no stored image (ECR storage is billed per GB-month).
 */
export class RegistryStack extends Stack {
	readonly repositories: Record<ImageName, ecr.Repository>;

	constructor(scope: Construct, id: string, props?: StackProps) {
		super(scope, id, props);
		const entries = IMAGE_NAMES.map((name) => [
			name,
			new ecr.Repository(this, `Repository-${name}`, {
				repositoryName: `teleward/${name}`,
				imageScanOnPush: true,
				imageTagMutability: ecr.TagMutability.IMMUTABLE,
				removalPolicy: RemovalPolicy.DESTROY,
				emptyOnDelete: true,
				lifecycleRules: [{ maxImageCount: 5 }],
			}),
		]);
		this.repositories = Object.fromEntries(entries) as Record<ImageName, ecr.Repository>;
	}
}
