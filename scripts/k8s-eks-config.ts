// The eksctl ClusterConfig schema declares tags as map[string]string. YAML silently accepts the
// compact `tags: teleward:demo ttl:12h` form as a string, which eksctl rejects before creating
// anything, so validate the parsed types here instead of relying on the dry-run (it needs AWS STS).
// Every object is strict: a typo in vpc, addons or nodeGroups fails here instead of being dropped.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import * as z from 'zod/mini';

const Tags = z.record(z.string(), z.string());
const Count = z.number().check(z.int(), z.minimum(0));

// eksctl passes configurationValues to the addon as a JSON (or YAML) string.
const NetworkPolicyEnabled = z.pipe(
	z.string(),
	z.transform((value, ctx) => {
		try {
			return JSON.parse(value) as unknown;
		} catch {
			ctx.issues.push({ code: 'custom', message: 'configurationValues must be a JSON string', input: value });
			return z.NEVER;
		}
	}),
);

const Addon = z.strictObject({
	name: z.enum(['vpc-cni', 'coredns', 'kube-proxy']),
	configurationValues: z.optional(NetworkPolicyEnabled),
});

const NodeGroup = z.strictObject({
	name: z.string().check(z.minLength(1)),
	instanceType: z.string().check(z.regex(/^[a-z][a-z0-9]*\.[a-z0-9]+$/)),
	desiredCapacity: Count,
	minSize: Count,
	maxSize: Count,
	privateNetworking: z.boolean(),
	volumeSize: z.number().check(z.int(), z.minimum(8)),
	tags: Tags,
});

const ClusterConfig = z.strictObject({
	apiVersion: z.literal('eksctl.io/v1alpha5'),
	kind: z.literal('ClusterConfig'),
	metadata: z.strictObject({
		name: z.string().check(z.minLength(1)),
		region: z.string().check(z.regex(/^[a-z]{2}-[a-z]+-\d$/)),
		tags: Tags,
	}),
	vpc: z.strictObject({
		cidr: z.string().check(z.regex(/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/)),
		clusterEndpoints: z.strictObject({ publicAccess: z.boolean(), privateAccess: z.boolean() }),
	}),
	addons: z.array(Addon),
	nodeGroups: z.array(NodeGroup).check(z.minLength(1)),
});

export function parseClusterConfig(source: string): z.output<typeof ClusterConfig> {
	const config = z.parse(ClusterConfig, parse(source));
	const issues: string[] = [];
	const names = config.addons.map((addon) => addon.name);
	for (const required of ['vpc-cni', 'coredns', 'kube-proxy']) {
		if (!names.includes(required as (typeof names)[number])) issues.push(`addon ${required} is missing`);
	}
	// The chart's default-deny policies are decoration unless the managed vpc-cni enforces them.
	const cni = config.addons.find((addon) => addon.name === 'vpc-cni')?.configurationValues as
		| { enableNetworkPolicy?: unknown }
		| undefined;
	if (cni?.enableNetworkPolicy !== 'true') {
		issues.push('vpc-cni configurationValues must set "enableNetworkPolicy" to the string "true"');
	}
	for (const group of config.nodeGroups) {
		if (!(group.minSize <= group.desiredCapacity && group.desiredCapacity <= group.maxSize)) {
			issues.push(`node group ${group.name}: minSize <= desiredCapacity <= maxSize does not hold`);
		}
	}
	if (issues.length > 0) throw new Error(`invalid eksctl config: ${issues.join('; ')}`);
	return config;
}

const invokedDirectly = process.argv[1]?.endsWith('k8s-eks-config.ts') ?? false;
if (invokedDirectly) {
	const file = process.argv[2] ?? 'deploy/eks/cluster.yaml';
	const config = parseClusterConfig(readFileSync(file, 'utf8'));
	console.log(
		`ok: ${config.metadata.name} is a strict ClusterConfig with NetworkPolicy enforcement and string-map tags`,
	);
}
