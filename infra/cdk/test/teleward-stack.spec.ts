import { Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../lib/teleward-app.ts';
import { API_PATHS_ON_WEB_ORIGIN, PENDING_WEB_ORIGIN } from '../lib/teleward-stack.ts';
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

const values = (resources: Record<string, unknown>) =>
	Object.values(resources) as { Type: string; Properties: Record<string, any>; DeletionPolicy?: string }[];

describe('guardrails: the budget that outlives every deployment', () => {
	const { app } = synth();
	const template = Template.fromStack(app.node.findChild('teleward-guardrails') as Stack);

	it('is one monthly USD budget on teleward-tagged spend with SNS alarms only (no e-mail address)', () => {
		template.hasResourceProperties('AWS::Budgets::Budget', {
			Budget: Match.objectLike({ BudgetType: 'COST', TimeUnit: 'MONTHLY', BudgetLimit: { Amount: 20, Unit: 'USD' } }),
		});
		const budget = Object.values(template.findResources('AWS::Budgets::Budget'))[0] as {
			Properties: { NotificationsWithSubscribers: { Subscribers: { SubscriptionType: string }[] }[] };
		};
		for (const entry of budget.Properties.NotificationsWithSubscribers) {
			for (const subscriber of entry.Subscribers) expect(subscriber.SubscriptionType).toBe('SNS');
		}
	});

	it('carries no expires-at tag, so the nightly teardown can never select it', () => {
		const tagged = JSON.stringify(template.toJSON());
		expect(tagged).not.toContain('expires-at');
	});

	it('lets only the budgets service publish to the topic', () => {
		template.hasResourceProperties('AWS::SNS::TopicPolicy', {
			PolicyDocument: Match.objectLike({
				Statement: Match.arrayWith([
					Match.objectLike({ Principal: { Service: 'budgets.amazonaws.com' }, Action: 'sns:Publish' }),
				]),
			}),
		});
	});

	it.each([['0'], ['1001'], ['2.5'], ['abc']])('refuses a budget of %s', (budgetUsd) => {
		expect(() => synth({ budgetUsd })).toThrow(/./);
	});
});

describe('network: no NAT gateway', () => {
	const { template } = synth();

	it('has no NAT gateway, no Elastic IP and no interface endpoint (each costs per hour)', () => {
		template.resourceCountIs('AWS::EC2::NatGateway', 0);
		template.resourceCountIs('AWS::EC2::EIP', 0);
		template.resourceCountIs('AWS::EC2::VPCEndpoint', 0);
	});

	it('has two public subnets and nothing private', () => {
		template.resourceCountIs('AWS::EC2::Subnet', 2);
		for (const subnet of values(template.findResources('AWS::EC2::Subnet'))) {
			expect(subnet.Properties['MapPublicIpOnLaunch']).toBe(true);
		}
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

	it('leaves a snapshot when the stack is destroyed', () => {
		const [instance] = values(template.findResources('AWS::RDS::DBInstance'));
		expect(instance?.DeletionPolicy).toBe('Snapshot');
		expect(instance?.['UpdateReplacePolicy' as never]).toBe('Snapshot');
	});

	it('takes the master password from an SSM SecureString and creates no Secrets Manager secret', () => {
		template.hasResourceProperties('AWS::RDS::DBInstance', {
			MasterUserPassword: '{{resolve:ssm-secure:/teleward/database-password}}',
		});
		template.resourceCountIs('AWS::SecretsManager::Secret', 0);
		template.resourceCountIs('AWS::SecretsManager::RotationSchedule', 0);
		expect(JSON.stringify(template.toJSON())).not.toContain('secretsmanager');
	});

	it('is public, with TLS and a password as the only protection (ADR 0016)', () => {
		template.hasResourceProperties('AWS::RDS::DBInstance', { PubliclyAccessible: true });
		template.hasResourceProperties('AWS::EC2::SecurityGroup', {
			SecurityGroupIngress: [Match.objectLike({ FromPort: 5432, ToPort: 5432, CidrIp: '0.0.0.0/0' })],
		});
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
		expect(env['API_TRUST_PROXY']).toBe('1');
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

	it('routes the api paths of the web host to the api, two rules of at most five values', () => {
		const rules = values(template.findResources('AWS::ElasticLoadBalancingV2::ListenerRule'));
		expect(rules).toHaveLength(2);
		const paths = rules.flatMap(
			(rule) =>
				rule.Properties['Conditions'].find((condition: any) => condition.Field === 'path-pattern').PathPatternConfig
					.Values,
		);
		expect([...paths].toSorted()).toEqual(API_PATHS_ON_WEB_ORIGIN.map((path) => `${path}*`).toSorted());
		expect(paths).toContain('/rum*');
		for (const rule of rules) {
			const count = rule.Properties['Conditions'].flatMap(
				(condition: any) => condition.PathPatternConfig?.Values ?? condition.HostHeaderConfig?.Values,
			).length;
			expect(count).toBeLessThanOrEqual(5);
			expect(rule.Properties['Actions'][0].Type).toBe('forward');
		}
		expect(new Set(rules.map((rule) => rule.Properties['Priority'])).size).toBe(2);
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

	it('runs the Essentials tier with optional TOTP and no SMS', () => {
		template.hasResourceProperties('AWS::Cognito::UserPool', {
			UserPoolTier: 'ESSENTIALS',
			MfaConfiguration: 'OPTIONAL',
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

	it('stamps expires-at, from ttl_hours, on both stacks and their resources', () => {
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
		const services = values(template.findResources('AWS::ECS::ExpressGatewayService'));
		for (const service of services) {
			expect(service.Properties['Tags']).toContainEqual({ Key: 'expires-at', Value: '2026-12-04T13:00:00Z' });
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
