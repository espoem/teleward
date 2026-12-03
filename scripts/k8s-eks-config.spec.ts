import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { parseClusterConfig } from './k8s-eks-config.ts';

const committed = readFileSync(new URL('../deploy/eks/cluster.yaml', import.meta.url), 'utf8');

type Mutable = {
	metadata: { tags: unknown };
	vpc: Record<string, unknown>;
	addons: Record<string, unknown>[];
	nodeGroups: Record<string, unknown>[];
	[key: string]: unknown;
};

function mutated(change: (config: Mutable) => void): string {
	const config = parse(committed) as Mutable;
	change(config);
	return stringify(config);
}

describe('the committed eksctl ClusterConfig', () => {
	it('parses, enforces NetworkPolicy in vpc-cni and keeps the node size the runbook costs', () => {
		const parsed = parseClusterConfig(committed);
		expect(parsed.addons.find((addon) => addon.name === 'vpc-cni')?.configurationValues).toEqual({
			enableNetworkPolicy: 'true',
		});
		expect(parsed.nodeGroups[0]).toMatchObject({ instanceType: 't3.small', desiredCapacity: 2 });
		expect(parsed.vpc.cidr).toBe('192.168.0.0/16');
	});

	it.each([
		['a metadata scalar', (c: Mutable) => (c.metadata.tags = 'teleward:demo ttl:12h')],
		['a nodegroup scalar', (c: Mutable) => (c.nodeGroups[0]!['tags'] = 'teleward:demo')],
		['a numeric tag value', (c: Mutable) => (c.metadata.tags = { ttl: 12 })],
		['an unknown top-level key', (c: Mutable) => (c['addon'] = [])],
		['a typo in vpc', (c: Mutable) => (c.vpc['clusterEndpoint'] = {})],
		['a typo in a node group', (c: Mutable) => (c.nodeGroups[0]!['instanceTyp'] = 't3.small')],
		['a typo in an addon', (c: Mutable) => (c.addons[0]!['configurationValue'] = '{}')],
		['a missing instance type', (c: Mutable) => delete c.nodeGroups[0]!['instanceType']],
		['an instance type with a space', (c: Mutable) => (c.nodeGroups[0]!['instanceType'] = 't3 small')],
		['a desired size above the maximum', (c: Mutable) => (c.nodeGroups[0]!['desiredCapacity'] = 9)],
		['a string size', (c: Mutable) => (c.nodeGroups[0]!['minSize'] = '2')],
		['a dropped coredns addon', (c: Mutable) => (c.addons = c.addons.filter((addon) => addon['name'] !== 'coredns'))],
		[
			'vpc-cni without configuration',
			(c: Mutable) => delete c.addons.find((a) => a['name'] === 'vpc-cni')!['configurationValues'],
		],
		[
			'a boolean enableNetworkPolicy',
			(c: Mutable) => (c.addons[0]!['configurationValues'] = '{"enableNetworkPolicy":true}'),
		],
		[
			'enableNetworkPolicy "false"',
			(c: Mutable) => (c.addons[0]!['configurationValues'] = '{"enableNetworkPolicy":"false"}'),
		],
		['configurationValues that is not JSON', (c: Mutable) => (c.addons[0]!['configurationValues'] = 'enable: [')],
	])('rejects %s', (_name, change) => {
		expect(() => parseClusterConfig(mutated(change))).toThrow(/\S/);
	});
});
