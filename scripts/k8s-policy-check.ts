// Asserts the structure of every rendered NetworkPolicy, not just its name: which pods each policy selects,
// which peers and ports it admits, and that nothing outside the client/server matrix of ADR 0012 is admitted.
// `helm template ... | node scripts/k8s-policy-check.ts <local|smoke|eks>` is what k8s-validate.sh runs.
import { readFileSync } from 'node:fs';
import { parseAllDocuments } from 'yaml';
import * as z from 'zod/mini';

const Labels = z.record(z.string(), z.string());
const Selector = z.object({ matchLabels: z.optional(Labels) });
const Peer = z.object({
	podSelector: z.optional(Selector),
	namespaceSelector: z.optional(Selector),
	ipBlock: z.optional(z.object({ cidr: z.string() })),
});
const Rule = z.object({
	from: z.optional(z.array(Peer)),
	to: z.optional(z.array(Peer)),
	ports: z.optional(z.array(z.object({ protocol: z.string(), port: z.number() }))),
});
const Policy = z.object({
	kind: z.literal('NetworkPolicy'),
	metadata: z.object({ name: z.string(), namespace: z.string() }),
	spec: z.object({
		podSelector: Selector,
		policyTypes: z.array(z.enum(['Ingress', 'Egress'])),
		ingress: z.optional(z.array(Rule)),
		egress: z.optional(z.array(Rule)),
	}),
});
type Peer = z.output<typeof Peer>;
type Selector = z.output<typeof Selector>;

export type Profile = 'local' | 'smoke' | 'eks' | 'collector';

const COMPONENT = 'app.kubernetes.io/component';
const GATEWAY_NAMESPACE = 'envoy-gateway-system';
const EKS_DATABASE_CIDR = '192.168.0.0/16';
const ANYWHERE = '0.0.0.0/0';
/** The collector CIDR the validation render sets for the `collector` profile (the api and the media-gateway reach OTLP/HTTP on 4318). */
export const COLLECTOR_CIDR = '10.96.0.0/12';

/** One admitted flow: `in:<server><-<client>:<proto>/<port>` or `out:<client>-><server>:<proto>/<port>`. */
const tcp = (port: number) => `TCP/${port}`;
const pair = (client: string, server: string, port: number, ends: { client?: boolean; server?: boolean }) => [
	...(ends.server === false ? [] : [`in:${server}<-${client}:${tcp(port)}`]),
	...(ends.client === false ? [] : [`out:${client}->${server}:${tcp(port)}`]),
];

/** The client/server matrix: every in-cluster pair that must work, with its port. See ADR 0012. */
function expectedFlows(profile: Profile): Set<string> {
	const flows = [
		'deny:ingress',
		'deny:egress',
		'out:*->dns:UDP/53',
		'out:*->dns:TCP/53',
		...pair('gateway', 'web', 3000, { client: false }),
		...pair('gateway', 'api', 3000, { client: false }),
		...pair('gateway', 'media-gateway', 8090, { client: false }),
		...pair('web', 'api', 3000, {}),
		// The media-gateway asks the api who may upload and watch a consultation (MEDIA_API_URL).
		...pair('media-gateway', 'api', 3000, {}),
	];
	if (profile === 'eks') {
		flows.push(
			...pair('api', `cidr:${EKS_DATABASE_CIDR}`, 5432, { server: false }),
			...pair('migrations', `cidr:${EKS_DATABASE_CIDR}`, 5432, { server: false }),
			...pair('api', `cidr:${ANYWHERE}`, 443, { server: false }),
			...pair('media-gateway', `cidr:${ANYWHERE}`, 443, { server: false }),
		);
	} else {
		flows.push(
			...pair('stream-sim', 'media-gateway', 8090, {}),
			...pair('api', 'postgres', 5432, {}),
			...pair('migrations', 'postgres', 5432, {}),
			...pair('api', 'floci', 4566, {}),
			...pair('media-gateway', 'floci', 4566, {}),
		);
	}
	if (profile === 'collector') {
		for (const client of ['api', 'media-gateway']) {
			flows.push(...pair(client, `cidr:${COLLECTOR_CIDR}`, 4318, { server: false }));
		}
	}
	if (profile === 'smoke') {
		flows.push(...pair('api', 'smoke-issuer', 8080, {}), ...pair('media-gateway', 'smoke-issuer', 8080, {}));
	}
	return new Set(flows);
}

const sameLabels = (actual: Record<string, string> | undefined, expected: Record<string, string>): boolean => {
	const keys = Object.keys(actual ?? {});
	return keys.length === Object.keys(expected).length && keys.every((key) => actual?.[key] === expected[key]);
};

/** Name what a peer is, or `unknown(...)` when it is not exactly one of the shapes the chart should render. */
function describePeer(peer: Peer, namespace: string): string {
	const { podSelector, namespaceSelector, ipBlock } = peer;
	if (ipBlock && !podSelector && !namespaceSelector) return `cidr:${ipBlock.cidr}`;
	if (!ipBlock && !namespaceSelector && podSelector?.matchLabels) {
		const component = podSelector.matchLabels[COMPONENT];
		if (component && sameLabels(podSelector.matchLabels, { [COMPONENT]: component })) return component;
	}
	// The namespace and pod selectors must sit in ONE peer (AND); two peers would admit either.
	if (
		!ipBlock &&
		sameLabels(namespaceSelector?.matchLabels, { 'kubernetes.io/metadata.name': GATEWAY_NAMESPACE }) &&
		sameLabels(podSelector?.matchLabels, {
			'gateway.envoyproxy.io/owning-gateway-name': 'teleward',
			'gateway.envoyproxy.io/owning-gateway-namespace': namespace,
		})
	) {
		return 'gateway';
	}
	if (
		!ipBlock &&
		sameLabels(namespaceSelector?.matchLabels, { 'kubernetes.io/metadata.name': 'kube-system' }) &&
		sameLabels(podSelector?.matchLabels, { 'k8s-app': 'kube-dns' })
	) {
		return 'dns';
	}
	return `unknown(${JSON.stringify(peer)})`;
}

function describeSelected(selector: Selector): string {
	const labels = selector.matchLabels ?? {};
	if (Object.keys(labels).length === 0) return '*';
	const component = labels[COMPONENT];
	return component && sameLabels(labels, { [COMPONENT]: component }) ? component : `unknown(${JSON.stringify(labels)})`;
}

/** Flows the rendered policies admit, flattened to the same keys as the matrix. */
function admittedFlows(policies: readonly z.output<typeof Policy>[], namespace: string): Set<string> {
	const flows = new Set<string>();
	for (const { metadata, spec } of policies) {
		const selected = describeSelected(spec.podSelector);
		if (metadata.namespace !== namespace) flows.add(`wrong-namespace:${metadata.name}`);
		for (const type of spec.policyTypes) {
			if (selected === '*' && !(type === 'Ingress' ? spec.ingress : spec.egress)?.length) {
				flows.add(`deny:${type.toLowerCase()}`);
			}
		}
		for (const [direction, rules] of [
			['in', spec.ingress ?? []],
			['out', spec.egress ?? []],
		] as const) {
			for (const rule of rules) {
				const peers = direction === 'in' ? rule.from : rule.to;
				if (!peers?.length) flows.add(`${direction}:${selected}:${metadata.name} has no peers (admits everything)`);
				if (!rule.ports?.length)
					flows.add(`${direction}:${selected}:${metadata.name} lists no ports (admits all ports)`);
				for (const peer of peers ?? []) {
					const described = describePeer(peer, namespace);
					for (const { protocol, port } of rule.ports ?? []) {
						const flow = `${protocol}/${port}`;
						flows.add(
							direction === 'in' ? `in:${selected}<-${described}:${flow}` : `out:${selected}->${described}:${flow}`,
						);
					}
				}
			}
		}
	}
	return flows;
}

/** Returns one message per missing or unexpected flow; an empty list means the policies match the matrix. */
export function checkPolicies(source: string, profile: Profile, namespace = 'teleward'): string[] {
	const policies = parseAllDocuments(source)
		.map((document) => document.toJS() as unknown)
		.filter(
			(value): value is { kind: 'NetworkPolicy' } => (value as { kind?: unknown } | null)?.kind === 'NetworkPolicy',
		)
		.map((value) => z.parse(Policy, value));
	const expected = expectedFlows(profile);
	const admitted = admittedFlows(policies, namespace);
	return [
		...[...expected].filter((flow) => !admitted.has(flow)).map((flow) => `missing: ${flow}`),
		...[...admitted].filter((flow) => !expected.has(flow)).map((flow) => `unexpected: ${flow}`),
	];
}

const invokedDirectly = process.argv[1]?.endsWith('k8s-policy-check.ts') ?? false;
if (invokedDirectly) {
	const profile = z.parse(z.enum(['local', 'smoke', 'eks', 'collector']), process.argv[2]);
	const problems = checkPolicies(readFileSync(process.argv[3] ?? 0, 'utf8'), profile);
	if (problems.length > 0) {
		console.error(`NetworkPolicy structure does not match the ${profile} matrix:\n${problems.join('\n')}`);
		process.exitCode = 1;
	} else {
		console.log(`ok: the ${profile} NetworkPolicies admit exactly the matrix flows`);
	}
}
