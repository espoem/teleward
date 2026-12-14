import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { BOUNDARY_POLICY_NAME, buildApp, CDK_QUALIFIER, TOOLKIT_STACK_NAME } from '../lib/teleward-app.ts';
import { PENDING_WEB_ORIGIN } from '../lib/teleward-stack.ts';
import { readFileSync } from 'node:fs';
import {
	BOUNDARY_POLICY_NAME as IAM_BOUNDARY,
	CDK_QUALIFIER as IAM_QUALIFIER,
	CFN_HANDLER_ACTIONS,
	TOOLKIT_STACK_NAME as IAM_TOOLKIT,
} from '../../../scripts/aws-oidc-policy.ts';
import { MANAGED_OUTPUTS } from '../../../scripts/aws-teardown-core.ts';
import { cognitoScopeName, SMART_SCOPES } from '../../../packages/domain/src/identity/scopes.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const ADOT = 'arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs:7';
const COGNITO_SCOPE_NAME = /^[\x21\x23-\x2E\x30-\x5B\x5D-\x7E]+$/;

function synth(context: Record<string, unknown> = {}) {
	// No asset bundling and no lookups: synthesis never calls AWS.
	const app = buildApp(
		{ imageTag: SHA, adotLayerArn: ADOT, ...context },
		{
			now: new Date('2026-12-04T10:00:00Z'),
			code: {
				functions: lambda.Code.fromInline('exports.handler = async () => ({ batchItemFailures: [] })'),
				preToken: lambda.Code.fromInline('exports.handler = async (event) => event'),
			},
		},
	);
	const stack = app.node.findChild('teleward-demo') as Stack;
	const registry = app.node.findChild('teleward-demo-registry') as Stack;
	return { app, stack, registry, template: Template.fromStack(stack), registryTemplate: Template.fromStack(registry) };
}

const resourcesOf = (context: Record<string, unknown>) => synth(context).template.toJSON()['Resources'];

const values = (resources: Record<string, unknown>) =>
	Object.values(resources) as { Type: string; Properties: Record<string, any>; DeletionPolicy?: string }[];

describe('network: no NAT gateway', () => {
	const { template } = synth();

	it('has no NAT gateway and no Elastic IP, and exactly two interface endpoints (each costs per hour)', () => {
		template.resourceCountIs('AWS::EC2::NatGateway', 0);
		template.resourceCountIs('AWS::EC2::EIP', 0);
		template.resourceCountIs('AWS::EC2::VPCEndpoint', 2);
		const services = values(template.findResources('AWS::EC2::VPCEndpoint')).map((endpoint) =>
			JSON.stringify(endpoint.Properties['ServiceName']),
		);
		expect(services.some((name) => name.includes('.ssm'))).toBe(true);
		expect(services.some((name) => name.includes('.xray'))).toBe(true);
		for (const endpoint of values(template.findResources('AWS::EC2::VPCEndpoint'))) {
			expect(endpoint.Properties['VpcEndpointType']).toBe('Interface');
			expect(endpoint.Properties['SubnetIds']).toHaveLength(1);
		}
	});

	it('has two public subnets for the tasks and two isolated ones, and no route to the internet from the isolated ones', () => {
		const subnets = values(template.findResources('AWS::EC2::Subnet'));
		expect(subnets).toHaveLength(4);
		expect(subnets.filter((subnet) => subnet.Properties['MapPublicIpOnLaunch'] === true)).toHaveLength(2);
		// One default route to the internet gateway per public subnet, none for the isolated ones.
		const routes = values(template.findResources('AWS::EC2::Route'));
		expect(routes).toHaveLength(2);
		for (const route of routes) expect(route.Properties['DestinationCidrBlock']).toBe('0.0.0.0/0');
	});
});

describe('database: RDS PostgreSQL 18.7 at the smallest size', () => {
	const { template } = synth();

	it('is a single-AZ db.t4g.micro on 20 GiB of gp3, without deletion protection', () => {
		template.hasResourceProperties('AWS::RDS::DBInstance', {
			Engine: 'postgres',
			EngineVersion: '18.7',
			DBInstanceClass: 'db.t4g.micro',
			MultiAZ: false,
			AllocatedStorage: '20',
			StorageType: 'gp3',
			StorageEncrypted: true,
			DeletionProtection: false,
			BackupRetentionPeriod: 0,
			AutoMinorVersionUpgrade: false,
			EnablePerformanceInsights: false,
		});
		template.resourceCountIs('AWS::RDS::DBInstance', 1);
	});

	it('makes no snapshot of its own on deletion: the teardown script takes the one, named, tracked snapshot', () => {
		const [instance] = values(template.findResources('AWS::RDS::DBInstance'));
		expect(instance?.DeletionPolicy).toBe('Delete');
		expect(instance?.Properties['DeleteAutomatedBackups']).toBe(true);
	});

	it('takes the master password from an SSM SecureString and creates no Secrets Manager secret', () => {
		template.hasResourceProperties('AWS::RDS::DBInstance', {
			MasterUserPassword: '{{resolve:ssm-secure:/teleward/database-password}}',
		});
		template.resourceCountIs('AWS::SecretsManager::Secret', 0);
		template.resourceCountIs('AWS::SecretsManager::RotationSchedule', 0);
		expect(JSON.stringify(template.toJSON())).not.toContain('secretsmanager');
	});

	it('is not publicly accessible and lives in the isolated subnets', () => {
		template.hasResourceProperties('AWS::RDS::DBInstance', { PubliclyAccessible: false });
		const [group] = values(template.findResources('AWS::RDS::DBSubnetGroup'));
		const isolated = values(template.findResources('AWS::EC2::Subnet')).filter(
			(subnet) => subnet.Properties['MapPublicIpOnLaunch'] !== true,
		).length;
		expect(group?.Properties['SubnetIds']).toHaveLength(isolated);
	});

	it('admits 5432 from the task group and the Lambda group only, never from a CIDR range', () => {
		const rules = values(template.findResources('AWS::EC2::SecurityGroupIngress')).filter(
			(rule) => rule.Properties['FromPort'] === 5432,
		);
		expect(rules).toHaveLength(2);
		for (const rule of rules) {
			expect(rule.Properties['SourceSecurityGroupId']).toBeDefined();
			expect(rule.Properties['CidrIp']).toBeUndefined();
			expect(rule.Properties['ToPort']).toBe(5432);
		}
		const inline = values(template.findResources('AWS::EC2::SecurityGroup')).flatMap(
			(group) => group.Properties['SecurityGroupIngress'] ?? [],
		);
		expect(JSON.stringify(inline)).not.toContain('0.0.0.0/0');
		expect(JSON.stringify(template.toJSON())).not.toContain('"CidrIp":"0.0.0.0/0","FromPort":5432');
	});
});

describe('ECS Express Mode: web, api and media-gateway', () => {
	const { template } = synth();
	const services = values(template.findResources('AWS::ECS::ExpressGatewayService'));
	const byName = (suffix: string) =>
		services.find((service) => String(service.Properties['ServiceName']).endsWith(suffix))!;

	it('runs exactly three services', () => {
		expect(services.map((service) => service.Properties['ServiceName']).toSorted()).toEqual([
			'teleward-demo-api',
			'teleward-demo-media-gateway',
			'teleward-demo-web',
		]);
	});

	it('gives each the minimum task (0.25 vCPU, 0.5 GiB) and exactly one task', () => {
		for (const service of services) {
			expect(service.Properties['Cpu']).toBe('256');
			expect(service.Properties['Memory']).toBe('512');
			expect(service.Properties['ScalingTarget']).toEqual({ MinTaskCount: 1, MaxTaskCount: 1 });
		}
	});

	it('puts every service in the same subnets, so Express shares one ALB', () => {
		const networks = services.map((service) => JSON.stringify(service.Properties['NetworkConfiguration']));
		expect(new Set(networks).size).toBe(1);
		expect(services[0]?.Properties['NetworkConfiguration'].Subnets).toHaveLength(2);
	});

	it('pulls the images by commit SHA from the three ECR repositories', () => {
		for (const service of services) {
			expect(JSON.stringify(service.Properties['PrimaryContainer']['Image'])).toContain(SHA);
		}
	});

	it('answers the ALB health check on a route that needs no token', () => {
		expect(byName('-api').Properties['HealthCheckPath']).toBe('/health');
		expect(byName('-media-gateway').Properties['HealthCheckPath']).toBe('/health');
		expect(byName('-web').Properties['HealthCheckPath']).toBe('/robots.txt');
	});

	it('keeps the WebSocket alive under the ALB idle timeout of 60 seconds', () => {
		const env = Object.fromEntries(
			byName('-media-gateway').Properties['PrimaryContainer']['Environment'].map(
				(entry: { Name: string; Value: string }) => [entry.Name, entry.Value],
			),
		);
		expect(Number(env['MEDIA_PING_INTERVAL_MS'])).toBeLessThan(60_000);
		expect(env['MEDIA_TRUST_PROXY']).toBe('1');
		expect(env['HOST']).toBe('0.0.0.0');
	});

	it('sets the proxy hop count and the migration switch of the api', () => {
		const env = Object.fromEntries(
			byName('-api').Properties['PrimaryContainer']['Environment'].map((entry: { Name: string; Value: string }) => [
				entry.Name,
				entry.Value,
			]),
		);
		// The ALB to the web, then the web's api proxy through the ALB again.
		expect(env['API_TRUST_PROXY']).toBe('2');
		expect(env['AUTO_MIGRATE']).toBe('true');
		expect(env['PGSSLMODE']).toBe('no-verify');
		expect(env).toHaveProperty('EVENT_BUS_NAME');
	});

	it('injects every secret from SSM Parameter Store, never as a plain value or from Secrets Manager', () => {
		const secrets = (service: ReturnType<typeof byName>) =>
			(service.Properties['PrimaryContainer']['Secrets'] ?? []) as { Name: string; ValueFrom: unknown }[];
		expect(
			secrets(byName('-api'))
				.map((secret) => secret.Name)
				.toSorted(),
		).toEqual(['OPENROUTER_API_KEY', 'PGPASSWORD', 'TRIAGE_PROPOSAL_SECRET']);
		expect(secrets(byName('-media-gateway')).map((secret) => secret.Name)).toEqual(['MEDIA_INGEST_TOKEN']);
		for (const service of services) {
			for (const secret of secrets(service)) {
				const arn = JSON.stringify(secret.ValueFrom);
				expect(arn).toContain(':ssm:');
				expect(arn).toContain('parameter/teleward/');
				expect(arn).not.toContain('secretsmanager');
			}
			const plain = JSON.stringify(service.Properties['PrimaryContainer']['Environment']);
			expect(plain).not.toMatch(/OPENROUTER_API_KEY|TRIAGE_PROPOSAL_SECRET|PGPASSWORD|MEDIA_INGEST_TOKEN/);
		}
	});

	it('lets the execution role read only the four parameters', () => {
		const statements = values(template.findResources('AWS::IAM::Policy')).flatMap(
			(policy) => policy.Properties['PolicyDocument']['Statement'] as Record<string, any>[],
		);
		const reads = statements.filter((statement) => [statement['Action']].flat().includes('ssm:GetParameters'));
		expect(reads).toHaveLength(1);
		expect(reads[0]?.['Resource']).toHaveLength(4);
		for (const statement of statements) {
			expect([statement['Action']].flat()).not.toContain('*');
		}
	});

	// Express deploys each service across two target groups and moves it to the other one on every deployment, so a
	// listener rule naming one of them breaks with the next api deployment (deploy 7, 2026-12-11). The web server
	// forwards the api paths instead (apps/web/app/routes/api-proxy.tsx, docs/adr/0016).
	it('adds no listener rule of its own, and gives the web the api origin its proxy forwards to', () => {
		expect(template.findResources('AWS::ElasticLoadBalancingV2::ListenerRule')).toEqual({});
		const env = Object.fromEntries(
			byName('-web').Properties['PrimaryContainer']['Environment'].map((entry: { Name: string; Value: unknown }) => [
				entry.Name,
				entry.Value,
			]),
		);
		expect(env['DIRECTORY_API_URL']).toEqual({ 'Fn::GetAtt': [expect.stringMatching(/^Api/), 'Endpoint'] });
	});

	// Real ECS Express returns `Endpoint` with an `https://` prefix (`https://te-<id>.ecs.eu-north-1.on.aws`, #45 #7).
	// Outputs and `DIRECTORY_API_URL` must use it as-is (no double scheme), while `VITE_MEDIA_GATEWAY_URL` must strip
	// `https://` before prepending `wss://`.
	it('handles the https:// scheme in Express Endpoint without double-prefixing (#45 #7)', () => {
		const outputs = template.toJSON().Outputs as Record<string, { Value: unknown }>;
		expect(outputs['WebUrl']?.Value).toEqual({ 'Fn::GetAtt': [expect.stringMatching(/^Web/), 'Endpoint'] });
		expect(outputs['ApiUrl']?.Value).toEqual({ 'Fn::GetAtt': [expect.stringMatching(/^Api/), 'Endpoint'] });
		expect(outputs['MediaGatewayUrl']?.Value).toEqual({
			'Fn::GetAtt': [expect.stringMatching(/^MediaGateway/), 'Endpoint'],
		});
		const webEnv = Object.fromEntries(
			byName('-web').Properties['PrimaryContainer']['Environment'].map((entry: { Name: string; Value: unknown }) => [
				entry.Name,
				entry.Value,
			]),
		);
		expect(webEnv['VITE_MEDIA_GATEWAY_URL']).toEqual({
			'Fn::Join': [
				'',
				[
					'wss://',
					{
						'Fn::Select': [
							1,
							{ 'Fn::Split': ['https://', { 'Fn::GetAtt': [expect.stringMatching(/^MediaGateway/), 'Endpoint'] }] },
						],
					},
				],
			],
		});
	});

	it('keeps a CloudWatch log group of one day per service, so a teardown leaves none', () => {
		const groups = values(template.findResources('AWS::Logs::LogGroup'));
		expect(groups.length).toBeGreaterThanOrEqual(3);
		for (const group of groups) expect(group.Properties['RetentionInDays']).toBe(1);
	});
});

describe('outputs the teardown and the smoke read', () => {
	const { template } = synth();
	const outputs = template.toJSON().Outputs as Record<string, unknown>;

	it('records every Express-managed resource kind the teardown checks', () => {
		for (const name of Object.keys(MANAGED_OUTPUTS)) expect(outputs).toHaveProperty(name);
	});

	it('exposes the URLs, the pool, the bus and the queues for the smoke', () => {
		for (const name of [
			'WebUrl',
			'ApiUrl',
			'MediaGatewayUrl',
			'UserPoolId',
			'SpaClientId',
			'TestClientId',
			'CognitoDomain',
			'EventBusName',
			'AlertQueueUrl',
			'AlertDeadLetterQueueUrl',
			'DatabaseInstanceIdentifier',
		]) {
			expect(outputs).toHaveProperty(name);
		}
	});
});

describe('identity: Cognito', () => {
	const { template } = synth();

	it('runs the Essentials tier with required TOTP and no SMS', () => {
		template.hasResourceProperties('AWS::Cognito::UserPool', {
			UserPoolTier: 'ESSENTIALS',
			MfaConfiguration: 'ON',
			EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
			DeletionProtection: 'INACTIVE',
			AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
		});
	});

	it('attaches the pre-token trigger as the V2 event, which the access token needs', () => {
		template.hasResourceProperties('AWS::Cognito::UserPool', {
			LambdaConfig: { PreTokenGenerationConfig: { LambdaVersion: 'V2_0', LambdaArn: Match.anyValue() } },
		});
	});

	it('defines the SMART scopes under the teleward resource server with names real Cognito accepts', () => {
		const [server] = values(template.findResources('AWS::Cognito::UserPoolResourceServer'));
		expect(server?.Properties['Identifier']).toBe('teleward');
		const names = ((server?.Properties['Scopes'] ?? []) as { ScopeName: string }[]).map((scope) => scope.ScopeName);
		for (const name of names) expect(name).toMatch(COGNITO_SCOPE_NAME);
		for (const scope of SMART_SCOPES) expect(names).toContain(cognitoScopeName(scope));
	});

	it('creates the three role groups and the Station group', () => {
		const groups = values(template.findResources('AWS::Cognito::UserPoolGroup')).map(
			(group) => group.Properties['GroupName'],
		);
		expect(groups.toSorted()).toEqual(['doctor', 'nurse', 'patient', 'station-icu-1']);
	});

	it('gives the SPA client the authorization-code flow with PKCE only, and the test client no OAuth flow', () => {
		template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
			ClientName: 'teleward-spa',
			GenerateSecret: false,
			AllowedOAuthFlows: ['code'],
			ExplicitAuthFlows: ['ALLOW_REFRESH_TOKEN_AUTH'],
			CallbackURLs: [`${PENDING_WEB_ORIGIN}/auth/callback`],
		});
		template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
			ClientName: 'teleward-test',
			ExplicitAuthFlows: ['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
		});
		const clients = values(template.findResources('AWS::Cognito::UserPoolClient'));
		expect(
			clients.find((client) => client.Properties['ClientName'] === 'teleward-test')?.Properties['AllowedOAuthFlows'],
		).toBeUndefined();
	});

	it('points the callback at the real web origin on the second deploy', () => {
		const { template: second } = synth({ webOrigin: 'https://ab-12cd.ecs.eu-north-1.on.aws' });
		second.hasResourceProperties('AWS::Cognito::UserPoolClient', {
			ClientName: 'teleward-spa',
			CallbackURLs: ['https://ab-12cd.ecs.eu-north-1.on.aws/auth/callback'],
			LogoutURLs: ['https://ab-12cd.ecs.eu-north-1.on.aws/'],
		});
	});

	it('changes nothing but the SPA client on the second deploy, so no Express service deploys again', () => {
		// A service deployment after the first pass runs under Express's rollback alarm while scanners already probe the
		// public endpoint; their 404s rolled the web back in the tenth deploy (ADR 0016).
		const first = resourcesOf({});
		const second = resourcesOf({ webOrigin: 'https://ab-12cd.ecs.eu-north-1.on.aws' });
		expect(Object.keys(second).toSorted()).toEqual(Object.keys(first).toSorted());
		const changed = Object.keys(first).filter((id) => JSON.stringify(first[id]) !== JSON.stringify(second[id]));
		expect(changed.map((id) => [first[id].Type, first[id].Properties?.ClientName])).toEqual([
			['AWS::Cognito::UserPoolClient', 'teleward-spa'],
		]);
	});

	it('uses the classic hosted login, which the e2e scrapes', () => {
		template.hasResourceProperties('AWS::Cognito::UserPoolDomain', { ManagedLoginVersion: 1 });
	});
});

describe('the alert pipeline and the directory consumer', () => {
	const { template } = synth();

	it('creates two event-source mappings that report batch item failures', () => {
		const mappings = values(template.findResources('AWS::Lambda::EventSourceMapping'));
		expect(mappings).toHaveLength(2);
		for (const mapping of mappings)
			expect(mapping.Properties['FunctionResponseTypes']).toEqual(['ReportBatchItemFailures']);
	});

	it('creates the bus the api publishes to', () => {
		template.resourceCountIs('AWS::Events::EventBus', 1);
		template.hasResourceProperties('AWS::Events::EventBus', { Name: 'teleward-demo' });
	});

	it('attaches the ADOT layer and lets the notifier read the database password, and nothing else in SSM', () => {
		const functions = values(template.findResources('AWS::Lambda::Function')).filter((fn) =>
			String(fn.Properties['Handler']).endsWith('/handler.handler'),
		);
		expect(functions.filter((fn) => fn.Properties['Layers']?.includes(ADOT))).toHaveLength(2);
		for (const fn of functions) {
			expect(fn.Properties['Environment']['Variables']['AWS_LAMBDA_EXEC_WRAPPER']).toBe('/opt/otel-instrument');
			// The distro exports to X-Ray itself; an endpoint here would send its spans to a port nothing listens on.
			expect(fn.Properties['Environment']['Variables']).not.toHaveProperty('OTEL_EXPORTER_OTLP_ENDPOINT');
			expect(fn.Properties['Environment']['Variables']['DB_PASSWORD_PARAMETER']).toBe('/teleward/database-password');
			expect(fn.Properties['Environment']['Variables']).not.toHaveProperty('PGPASSWORD');
		}
	});
});

describe('registry', () => {
	const { registryTemplate } = synth();

	it('has one immutable, scanned repository per image, emptied when destroyed', () => {
		const repositories = values(registryTemplate.findResources('AWS::ECR::Repository'));
		expect(repositories.map((repository) => repository.Properties['RepositoryName']).toSorted()).toEqual([
			'teleward/api',
			'teleward/media-gateway',
			'teleward/web',
		]);
		for (const repository of repositories) {
			expect(repository.Properties['ImageTagMutability']).toBe('IMMUTABLE');
			expect(repository.Properties['ImageScanningConfiguration']).toEqual({ ScanOnPush: true });
			expect(repository.Properties['EmptyOnDelete']).toBe(true);
		}
	});
});

describe('tags and region', () => {
	const { stack, registry, template, registryTemplate } = synth({ ttlHours: '3' });

	it('puts the expiry, from ttl_hours, in an output of both stacks and on their resources but the Express services', () => {
		for (const t of [template, registryTemplate]) {
			const tagged = values(t.findResources('AWS::ECR::Repository', {})).concat(
				values(t.findResources('AWS::Cognito::UserPool', {})),
			);
			for (const resource of tagged) {
				const tags = (resource.Properties['Tags'] ?? resource.Properties['UserPoolTags']) as unknown;
				expect(JSON.stringify(tags)).toContain('2026-12-04T13:00:00Z');
			}
		}
		const rds = values(template.findResources('AWS::RDS::DBInstance'))[0]!;
		expect(rds.Properties['Tags']).toContainEqual({ Key: 'expires-at', Value: '2026-12-04T13:00:00Z' });
		// Not a stack tag: CloudFormation would propagate it to the Express services and start a deployment each pass.
		for (const s of [stack, registry]) expect(s.tags.tagValues()['expires-at']).toBeUndefined();
		expect(stack.tags.tagValues()['project']).toBe('teleward');
		for (const t of [template, registryTemplate]) {
			expect(t.toJSON()['Outputs']['ExpiresAt']['Value']).toBe('2026-12-04T13:00:00Z');
		}
		// Their Tags are create-only, and expires-at moves on every pass: a change would replace a fixed-name service.
		const services = values(template.findResources('AWS::ECS::ExpressGatewayService'));
		expect(services.length).toBeGreaterThan(0);
		for (const service of services) {
			const keys = (service.Properties['Tags'] as { Key: string }[]).map((tag) => tag.Key);
			expect(keys).not.toContain('expires-at');
			expect(keys).toEqual(expect.arrayContaining(['project', 'stage']));
		}
	});

	it('is locked to eu-north-1', () => {
		expect(stack.region).toBe('eu-north-1');
		expect(registry.region).toBe('eu-north-1');
	});

	it('refuses a ttl_hours over four', () => {
		expect(() => synth({ ttlHours: '5' })).toThrow(/./);
		expect(() => synth({ ttlHours: '04' })).toThrow(/./);
	});
});

describe('context validation', () => {
	it.each([
		['a short image tag', { imageTag: 'abc123' }],
		['an uppercase image tag', { imageTag: SHA.toUpperCase() }],
		['an image tag with a trailing newline', { imageTag: `${SHA}\n` }],
		['an ADOT layer from another region', { adotLayerArn: ADOT.replace('eu-north-1', 'us-east-1') }],
		['an http web origin', { webOrigin: 'http://example.com' }],
		['an upper-case stage', { stage: 'Demo' }],
		['a stage with a dash', { stage: 'a-b' }],
	])('rejects %s', (_name, context) => {
		expect(() => synth(context)).toThrow(/./);
	});
});

describe('exposure: what can reach the database and AWS APIs without a NAT', () => {
	const { template } = synth();
	const functions = values(template.findResources('AWS::Lambda::Function'));
	const named = (handler: string) => functions.find((fn) => String(fn.Properties['Handler']).startsWith(handler))!;

	it('runs the two database Lambda functions in the isolated subnet of one zone, with the Lambda group', () => {
		for (const handler of ['alert-notifier/', 'directory-consumer/']) {
			const config = named(handler).Properties['VpcConfig'];
			expect(config.SubnetIds).toHaveLength(1);
			expect(config.SecurityGroupIds).toHaveLength(1);
		}
	});

	it('leaves the pre-token function (no database, no AWS call) outside the VPC', () => {
		expect(named('index.handler').Properties['VpcConfig']).toBeUndefined();
	});

	it('lets the Lambda group send only to the database and the two endpoints', () => {
		const egress = values(template.findResources('AWS::EC2::SecurityGroupEgress'));
		expect(egress.map((rule) => rule.Properties['ToPort']).toSorted()).toEqual([443, 5432]);
		for (const rule of egress) expect(rule.Properties['CidrIp']).toBeUndefined();
		const lambdaGroup = values(template.findResources('AWS::EC2::SecurityGroup')).find((group) =>
			String(group.Properties['GroupDescription']).startsWith('teleward VPC Lambda'),
		);
		// allowAllOutbound false leaves a deny-all placeholder egress, never an open one.
		expect(JSON.stringify(lambdaGroup?.Properties['SecurityGroupEgress'] ?? [])).not.toContain('0.0.0.0/0');
	});

	it('gives every Express service the task group, so the database admits it', () => {
		for (const service of values(template.findResources('AWS::ECS::ExpressGatewayService'))) {
			expect(service.Properties['NetworkConfiguration'].SecurityGroups).toHaveLength(1);
			expect(service.Properties['NetworkConfiguration'].Subnets).toHaveLength(2);
		}
	});

	it('does not print the database endpoint as an output', () => {
		expect(Object.keys(template.toJSON().Outputs)).not.toContain('DatabaseEndpoint');
		expect(JSON.stringify(template.toJSON().Outputs)).not.toContain('Endpoint.Address');
	});
});

describe('log groups and the ADOT layer', () => {
	const { template } = synth();

	it('keeps one day of logs in a group of the stack for every function and service, named under /teleward/', () => {
		const groups = values(template.findResources('AWS::Logs::LogGroup'));
		expect(groups).toHaveLength(6);
		for (const group of groups) {
			expect(group.Properties['RetentionInDays']).toBe(1);
			expect(JSON.stringify(group.Properties['LogGroupName'])).toContain('/teleward/teleward-demo/');
			expect(group.DeletionPolicy).toBe('Delete');
		}
	});

	it('pins the ADOT layer to version 18 with no lookup, when the context names none', () => {
		const { template: pinned } = synth({ adotLayerArn: undefined });
		const layers = values(pinned.findResources('AWS::Lambda::Function')).flatMap(
			(fn) => (fn.Properties['Layers'] ?? []) as string[],
		);
		expect(layers).toEqual([
			'arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs:18',
			'arn:aws:lambda:eu-north-1:615299751070:layer:AWSOpenTelemetryDistroJs:18',
		]);
	});

	it('records the certificates and alarms Express creates, for the teardown', () => {
		const outputs = Object.keys(template.toJSON().Outputs);
		expect(outputs).toEqual(expect.arrayContaining(['ManagedCertificateArns', 'ManagedAlarmArns']));
	});

	// The alert-pipeline smoke reads this group for the line that proves the valid event was applied.
	it('outputs the notifier log group the smoke reads', () => {
		const output = template.toJSON().Outputs['AlertNotifierLogGroup'];
		expect(output).toBeDefined();
		const group = values(template.findResources('AWS::Logs::LogGroup')).find((candidate) =>
			JSON.stringify(candidate.Properties['LogGroupName']).includes('alert-notifier'),
		);
		expect(group).toBeDefined();
	});
});

// Review F1: a role without the permissions boundary cannot be created by the execution policy, so every role in
// every template must name it, including the roles CDK adds for its own custom resources.
describe('the permissions boundary and the project bootstrap', () => {
	const { template, registryTemplate } = synth();

	it.each([
		['the application stack', template],
		['the registry stack', registryTemplate],
	])('puts the boundary on every IAM role of %s', (_name, t) => {
		const roles = values(t.findResources('AWS::IAM::Role'));
		for (const role of roles)
			expect(JSON.stringify(role.Properties['PermissionsBoundary'])).toContain('policy/teleward-boundary');
	});

	// The execution policy lets CloudFormation delete these only when they carry project=teleward; without the tag the
	// stack would stick in DELETE_FAILED and the endpoints would keep billing.
	it.each([
		'AWS::EC2::VPC',
		'AWS::EC2::Subnet',
		'AWS::EC2::InternetGateway',
		'AWS::EC2::RouteTable',
		'AWS::EC2::VPCEndpoint',
		'AWS::EC2::SecurityGroup',
	])('tags every %s with project=teleward, which its tag-scoped delete needs', (type) => {
		const resources = values(template.findResources(type));
		expect(resources.length).toBeGreaterThan(0);
		for (const resource of resources)
			expect(resource.Properties['Tags']).toContainEqual({ Key: 'project', Value: 'teleward' });
	});

	it('has the roles the stack needs to be checked at all', () => {
		expect(values(template.findResources('AWS::IAM::Role')).length).toBeGreaterThanOrEqual(6);
	});

	it('uses the project qualifier, not the default one, for its bootstrap roles and bucket', () => {
		const text = JSON.stringify([template.toJSON(), registryTemplate.toJSON()]);
		expect(text).not.toContain('hnb659fds');
		const { app } = synth();
		const manifest = JSON.stringify(app.synth().artifacts.map((artifact) => artifact.manifest));
		expect(manifest).toContain('cdk-tlward-');
		expect(manifest).toContain('/cdk-bootstrap/tlward/version');
		expect(manifest).not.toContain('hnb659fds');
	});

	it('agrees with cdk.json and with the IAM documents the bootstrap creates, which name the same qualifier', () => {
		const config = JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8'));
		expect(config.context['@aws-cdk/core:bootstrapQualifier']).toBe(CDK_QUALIFIER);
		expect(config.toolkitStackName).toBe(TOOLKIT_STACK_NAME);
		expect([IAM_QUALIFIER, IAM_TOOLKIT, IAM_BOUNDARY]).toEqual([
			CDK_QUALIFIER,
			TOOLKIT_STACK_NAME,
			BOUNDARY_POLICY_NAME,
		]);
	});

	it('starts the ttl clock later while a deploy runs, and at completion on the last pass', () => {
		const grace = synth({ ttlHours: '1', graceHours: '3' }).template;
		const done = synth({ ttlHours: '1' }).template;
		expect(JSON.stringify(grace.toJSON())).toContain('2026-12-04T14:00:00Z');
		expect(JSON.stringify(done.toJSON())).toContain('2026-12-04T11:00:00Z');
		expect(() => synth({ graceHours: '4' })).toThrow(/./);
	});

	it('covers every synthesized CloudFormation resource type in CFN_HANDLER_ACTIONS (#45 #2)', () => {
		const synthesizedTypes = new Set<string>();
		for (const t of [template, registryTemplate]) {
			for (const resource of values(t.toJSON()['Resources'])) synthesizedTypes.add(resource.Type);
		}
		const uncovered = [...synthesizedTypes].filter((type) => !(type in CFN_HANDLER_ACTIONS)).toSorted();
		expect(uncovered).toEqual([]);
	});
});
