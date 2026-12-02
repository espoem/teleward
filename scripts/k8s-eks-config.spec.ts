import { parseClusterConfig } from './k8s-eks-config.ts';

const config = (metadataTags: string, nodeTags: string): string => `
apiVersion: eksctl.io/v1alpha5
kind: ClusterConfig
metadata:
  name: teleward-demo
  region: eu-north-1
  tags: ${metadataTags}
nodeGroups:
  - name: teleward-workers
    tags: ${nodeTags}
`;

describe('the eksctl ClusterConfig', () => {
	it('accepts map tags as eksctl declares them', () => {
		const parsed = parseClusterConfig(config('{teleward: demo, ttl: "12h"}', '{teleward: demo, ttl: "12h"}'));
		expect(parsed.metadata.tags).toEqual({ teleward: 'demo', ttl: '12h' });
		expect(parsed.nodeGroups[0]?.tags).toEqual({ teleward: 'demo', ttl: '12h' });
	});

	it.each([
		['a metadata scalar', 'teleward:demo ttl:12h', '{teleward: demo}'],
		['a nodegroup scalar', '{teleward: demo}', 'teleward:demo ttl:12h'],
		['a numeric value', '{ttl: 12}', '{teleward: demo}'],
	])('rejects %s instead of silently accepting a string', (_name, metadataTags, nodeTags) => {
		expect(() => parseClusterConfig(config(metadataTags, nodeTags))).toThrow(/Invalid input|expected/);
	});
});
