// The eksctl ClusterConfig schema declares tags as map[string]string. YAML silently accepts the
// compact `tags: teleward:demo ttl:12h` form as a string, which eksctl rejects before creating
// anything, so validate the parsed types here instead of relying on the dry-run (it needs AWS STS).
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import * as z from 'zod/mini';

const Tags = z.record(z.string(), z.string());

const ClusterConfig = z.object({
	apiVersion: z.literal('eksctl.io/v1alpha5'),
	kind: z.literal('ClusterConfig'),
	metadata: z.object({
		name: z.string().check(z.minLength(1)),
		region: z.string().check(z.regex(/^[a-z]{2}-[a-z]+-\d$/)),
		tags: Tags,
	}),
	nodeGroups: z.array(
		z.object({
			tags: Tags,
		}),
	),
});

export function parseClusterConfig(source: string): z.output<typeof ClusterConfig> {
	return z.parse(ClusterConfig, parse(source));
}

const invokedDirectly = process.argv[1]?.endsWith('k8s-eks-config.ts') ?? false;
if (invokedDirectly) {
	const file = process.argv[2] ?? 'deploy/eks/cluster.yaml';
	const config = parseClusterConfig(readFileSync(file, 'utf8'));
	console.log(`ok: ${config.metadata.name} is a ClusterConfig and every tags field is a string map`);
}
