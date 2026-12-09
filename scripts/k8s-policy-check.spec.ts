import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAllDocuments, stringify } from 'yaml';
import { checkPolicies, COLLECTOR_CIDR, type Profile } from './k8s-policy-check.ts';

const chart = new URL('../deploy/helm/teleward', import.meta.url).pathname;
const digest = `a@sha256:${'0'.repeat(64)}`;
const workDir = mkdtempSync(join(tmpdir(), 'policy-check-'));
const jwks = join(workDir, 'jwks.json');
writeFileSync(jwks, '{"keys":[]}\n');

function render(values: string, ...extra: string[]): string {
	return execFileSync(
		'helm',
		['template', 'teleward', chart, '--namespace', 'teleward', '--values', `${chart}/${values}`, ...extra],
		{ encoding: 'utf8' },
	);
}

const eksOverrides = [
	...['web', 'api', 'mediaGateway', 'streamSim'].flatMap((image) => ['--set', `images.${image}=${digest}`]),
	'--set',
	'config.cognitoIssuer=https://issuer.example',
	'--set',
	'config.cognitoClientId=client',
];

const renders: Record<Profile, string> = {
	local: render('values-local.yaml'),
	smoke: render('values-local.yaml', '--set', 'smoke.enabled=true', '--set-file', `smoke.jwks=${jwks}`),
	eks: render('values-eks.yaml', ...eksOverrides),
	collector: render(
		'values-local.yaml',
		'--set',
		'config.otlpEndpoint=http://otel-collector.observability:4318',
		'--set',
		`networkPolicy.egress.collectorCidr=${COLLECTOR_CIDR}`,
	),
};

type Doc = {
	kind: string;
	metadata: { name: string };
	spec: {
		podSelector: { matchLabels?: Record<string, string> };
		policyTypes: string[];
		ingress?: { from?: Record<string, unknown>[]; ports?: unknown[] }[];
		egress?: { to?: Record<string, unknown>[]; ports?: unknown[] }[];
	};
};

/** Re-render the policies after a mutation of one named policy. */
function mutate(profile: Profile, name: string, change: (policy: Doc) => void): string {
	return parseAllDocuments(renders[profile])
		.map((document) => document.toJS() as Doc | null)
		.filter((doc): doc is Doc => doc !== null)
		.map((doc) => {
			if (doc.kind === 'NetworkPolicy' && doc.metadata.name === name) change(doc);
			return stringify(doc);
		})
		.join('---\n');
}

describe('the rendered NetworkPolicies', () => {
	it('admit no collector egress unless config.otlpEndpoint is set', () => {
		expect(checkPolicies(renders.local, 'collector')).toContain(`missing: out:api->cidr:${COLLECTOR_CIDR}:TCP/4318`);
		expect(checkPolicies(renders.local, 'collector')).toContain(
			`missing: out:media-gateway->cidr:${COLLECTOR_CIDR}:TCP/4318`,
		);
		expect(checkPolicies(renders.collector, 'local')).toContain(`unexpected: out:api->cidr:${COLLECTOR_CIDR}:TCP/4318`);
	});

	it('refuse a collector endpoint without the CIDR the api may reach it on', () => {
		expect(() =>
			render('values-local.yaml', '--set', 'config.otlpEndpoint=http://otel-collector.observability:4318'),
		).toThrow(/collectorCidr is required/);
	});

	it.each(['local', 'smoke', 'eks', 'collector'] as const)(
		'admit exactly the matrix flows on the %s profile',
		(profile) => {
			expect(checkPolicies(renders[profile], profile)).toEqual([]);
		},
	);

	it('flags the web to api path that default-deny blocks (N1)', () => {
		const without = mutate('local', 'allow-gateway-api', (policy) => {
			policy.spec.ingress![0]!.from = policy.spec.ingress![0]!.from!.slice(0, 1);
		});
		expect(checkPolicies(without, 'local')).toContain('missing: in:api<-web:TCP/3000');
	});

	it('flags the media-gateway to api path a consultation needs, on either end', () => {
		const noIngress = mutate('local', 'allow-gateway-api', (policy) => {
			policy.spec.ingress![0]!.from = policy.spec.ingress![0]!.from!.slice(0, 2);
		});
		expect(checkPolicies(noIngress, 'local')).toContain('missing: in:api<-media-gateway:TCP/3000');
		const noEgress = mutate('local', 'allow-media-gateway-egress', (policy) => {
			policy.spec.egress = policy.spec.egress!.slice(1);
		});
		expect(checkPolicies(noEgress, 'local')).toContain('missing: out:media-gateway->api:TCP/3000');
	});

	it('flags media-gateway missing from floci, the local issuer (N2)', () => {
		const without = mutate('local', 'allow-floci', (policy) => {
			policy.spec.ingress![0]!.from = policy.spec.ingress![0]!.from!.slice(0, 1);
		});
		expect(checkPolicies(without, 'local')).toContain('missing: in:floci<-media-gateway:TCP/4566');
	});

	it('flags a gateway peer that admits any namespace (N4)', () => {
		const wide = mutate('local', 'allow-gateway-web', (policy) => {
			const peer = policy.spec.ingress![0]!.from![0]!;
			peer['namespaceSelector'] = {};
		});
		const problems = checkPolicies(wide, 'local');
		expect(problems).toContain('missing: in:web<-gateway:TCP/3000');
		expect(problems.some((problem) => problem.startsWith('unexpected: in:web<-unknown('))).toBe(true);
	});

	it('flags a gateway peer split into two OR items', () => {
		const split = mutate('local', 'allow-gateway-web', (policy) => {
			const { namespaceSelector, podSelector } = policy.spec.ingress![0]!.from![0]!;
			policy.spec.ingress![0]!.from = [{ namespaceSelector }, { podSelector }];
		});
		expect(checkPolicies(split, 'local')).toContain('missing: in:web<-gateway:TCP/3000');
	});

	it('flags a rule that lists no ports', () => {
		const open = mutate('eks', 'allow-api-egress', (policy) => {
			delete policy.spec.egress![policy.spec.egress!.length - 1]!.ports;
		});
		expect(checkPolicies(open, 'eks').some((problem) => problem.includes('lists no ports'))).toBe(true);
	});

	it('flags a missing DNS allow and a missing egress default-deny', () => {
		const noDns = mutate('local', 'allow-dns-egress', (policy) => {
			policy.spec.egress = [];
		});
		expect(checkPolicies(noDns, 'local')).toContain('missing: out:*->dns:UDP/53');
		const noDeny = mutate('local', 'default-deny-egress', (policy) => {
			policy.spec.policyTypes = ['Ingress'];
		});
		expect(checkPolicies(noDeny, 'local')).toContain('missing: deny:egress');
	});

	it('is not fooled by a comment or an annotation that names a policy', () => {
		const commented = `# name: allow-gateway-api\n${renders.local.replaceAll('kind: NetworkPolicy', 'kind: ConfigMap')}`;
		expect(checkPolicies(commented, 'local')).toContain('missing: in:api<-web:TCP/3000');
	});

	it('flags a policy outside the release namespace', () => {
		const moved = renders.local.replace(
			'name: allow-postgres\n  namespace: teleward',
			'name: allow-postgres\n  namespace: other',
		);
		expect(checkPolicies(moved, 'local')).toContain('unexpected: wrong-namespace:allow-postgres');
	});
});

describe('the EKS profile', () => {
	it('refuses a placeholder image digest instead of rendering it (M1)', () => {
		expect(() =>
			execFileSync('helm', ['template', 'teleward', chart, '--values', `${chart}/values-eks.yaml`], {
				encoding: 'utf8',
				stdio: 'pipe',
			}),
		).toThrow(/still holds the placeholder/);
	});
});
