import { CfnOutput, Fn, Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';
import { AlertNotifications } from './alert-notifications.ts';
import { Database, DATABASE_NAME, DATABASE_USER } from './database.ts';
import { DirectoryConsumer } from './directory-consumer.ts';
import { ExpressService } from './express-service.ts';
import { Identity } from './identity.ts';
import { Network } from './network.ts';
import type { ImageName } from './registry-stack.ts';

/** The SSM SecureStrings the owner creates before the first deploy (docs/runbooks/production.md). */
const SECRET_PARAMETERS = {
	openRouterApiKey: 'openrouter-api-key',
	triageProposalSecret: 'triage-proposal-secret',
	databasePassword: 'database-password',
	mediaIngestToken: 'media-ingest-token',
} as const;

/** Paths the browser sends to the api on the web origin (apps/web/vite.config.ts proxy, docs/adr/0007). */
export const API_PATHS_ON_WEB_ORIGIN = ['/graphql', '/stations', '/appointments', '/fhir', '/rum'] as const;
/** An ALB rule holds at most five condition values (the host counts as one), so the paths go into two rules. */
const PATHS_PER_RULE = 3;

export const DEFAULT_ROUTE_PRIORITY = 10_000;

export interface TelewardStackProps extends StackProps {
	/** Names the stack's resources (`teleward-<stage>-api`), so two stages can live side by side. */
	stage: string;
	/** The commit SHA the images were pushed under. */
	imageTag: string;
	repositories: Record<ImageName, ecr.IRepository>;
	/** The built functions: apps/functions dist, package.json and production node_modules. */
	functionsCode: lambda.Code;
	/** scripts/pre-token-generation.ts as `index.mjs` next to `scopes.mjs`. */
	preTokenCode: lambda.Code;
	/** The AWS Lambda Layer for OpenTelemetry (ADOT), pinned to a version in teleward-app.ts. */
	adotLayerArn?: string;
	/** Bus that proxyloom publishes provider.upserted to. Unset: the directory consumer's queue has no producer. */
	providerEventBusName?: string;
	/**
	 * Listener-rule priority for the first api route. Express numbers its own rules from the bottom of the 1 to 50000
	 * range (not documented; checked at the first deploy), so these start at 10000, where a collision is unlikely and
	 * would show as a CloudFormation error, not as a rule that silently routes wrongly.
	 */
	routePriority?: number;
	/**
	 * The web service's public origin. It is an output of the first deploy, so the second deploy passes it back in:
	 * it becomes the app client's callback and `PUBLIC_BASE_URL`, which would otherwise be a reference cycle.
	 */
	webOrigin?: string;
}

/** What the first deploy uses until the web origin exists. A valid URL, and never a real host (RFC 2606). */
export const PENDING_WEB_ORIGIN = 'https://pending.invalid';

/**
 * The deployed teleward: three ECS Express Mode services on one ALB, PostgreSQL 18.7, Cognito, the alert pipeline and
 * the directory consumer. Everything is destroyable: no retained resource but the RDS snapshot (docs/adr/0016).
 */
export class TelewardStack extends Stack {
	constructor(scope: Construct, id: string, props: TelewardStackProps) {
		super(scope, id, props);
		const prefix = `teleward-${props.stage}`;
		const network = new Network(this, 'Network');

		// The parameters are not CloudFormation resources (it cannot create a SecureString), so the ARN is built by hand.
		const secretArn = (name: string) =>
			this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: `teleward/${name}` });

		const database = new Database(this, 'Database', {
			vpc: network.vpc,
			passwordParameterName: `/teleward/${SECRET_PARAMETERS.databasePassword}`,
			allowFrom: [network.taskSecurityGroup, network.functionSecurityGroup],
		});
		// The Lambda group has no open outbound rule, so the way to the database is a rule of its own.
		network.functionSecurityGroup.addEgressRule(database.securityGroup, ec2.Port.tcp(5432), 'PostgreSQL');
		const databaseEnvironment = {
			PGHOST: database.instance.dbInstanceEndpointAddress,
			PGPORT: database.instance.dbInstanceEndpointPort,
			PGUSER: DATABASE_USER,
			PGDATABASE: DATABASE_NAME,
			// RDS forces TLS but its certificate is not in Node's trust store; the link is encrypted, not verified.
			PGSSLMODE: 'no-verify',
		};

		const identity = new Identity(this, 'Identity', {
			preTokenCode: props.preTokenCode,
			poolName: prefix,
			domainPrefix: `${prefix}-${this.account}`,
			webOrigin: props.webOrigin ?? PENDING_WEB_ORIGIN,
		});

		const bus = new events.EventBus(this, 'Bus', { eventBusName: prefix });

		const lambdaDatabaseEnvironment = {
			...databaseEnvironment,
			// The Lambda functions read the password themselves: CloudFormation cannot put an ssm-secure value in their environment.
			DB_PASSWORD_PARAMETER: `/teleward/${SECRET_PARAMETERS.databasePassword}`,
		};
		const adotLayers = props.adotLayerArn
			? [lambda.LayerVersion.fromLayerVersionArn(this, 'AdotLayer', props.adotLayerArn)]
			: [];
		// The Application Signals layer needs only the wrapper (AWS docs, CloudWatch-Application-Signals-Enable-Lambda).
		// No OTEL_EXPORTER_OTLP_ENDPOINT: the distro exports to X-Ray itself, and the functions' own exporter
		// (apps/functions/src/telemetry.ts) stays off without it, so the spans go through the distro's provider.
		const adotEnvironment: Record<string, string> = props.adotLayerArn
			? { AWS_LAMBDA_EXEC_WRAPPER: '/opt/otel-instrument' }
			: {};
		const alerts = new AlertNotifications(this, 'AlertNotifications', {
			code: props.functionsCode,
			environment: { ...lambdaDatabaseEnvironment, ...adotEnvironment },
			eventBus: bus,
			layers: adotLayers,
			network: network.functionNetwork,
		});
		const directory = new DirectoryConsumer(this, 'DirectoryConsumer', {
			code: props.functionsCode,
			environment: { ...lambdaDatabaseEnvironment, ...adotEnvironment },
			layers: adotLayers,
			network: network.functionNetwork,
			...(props.providerEventBusName
				? { eventBus: events.EventBus.fromEventBusName(this, 'ProviderBus', props.providerEventBusName) }
				: {}),
		});
		for (const handler of [alerts.handler, directory.handler]) {
			handler.addToRolePolicy(
				new iam.PolicyStatement({
					actions: ['ssm:GetParameter'],
					resources: [secretArn(SECRET_PARAMETERS.databasePassword)],
				}),
			);
			if (props.adotLayerArn) {
				handler.role?.addManagedPolicy(
					iam.ManagedPolicy.fromAwsManagedPolicyName('CloudWatchLambdaApplicationSignalsExecutionRolePolicy'),
				);
			}
		}

		const cluster = new ecs.Cluster(this, 'Cluster', { vpc: network.vpc, clusterName: prefix });
		const executionRole = new iam.Role(this, 'ExecutionRole', {
			assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
			managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy')],
		});
		const secretNames = [
			SECRET_PARAMETERS.openRouterApiKey,
			SECRET_PARAMETERS.triageProposalSecret,
			SECRET_PARAMETERS.databasePassword,
			SECRET_PARAMETERS.mediaIngestToken,
		];
		executionRole.addToPolicy(
			new iam.PolicyStatement({ actions: ['ssm:GetParameters'], resources: secretNames.map(secretArn) }),
		);
		const infrastructureRole = new iam.Role(this, 'InfrastructureRole', {
			assumedBy: new iam.ServicePrincipal('ecs.amazonaws.com'),
			managedPolicies: [
				iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSInfrastructureRoleforExpressGatewayServices'),
			],
		});
		const apiTaskRole = new iam.Role(this, 'ApiTaskRole', {
			assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
		});
		bus.grantPutEventsTo(apiTaskRole);

		const image = (name: ImageName) => `${props.repositories[name].repositoryUri}:${props.imageTag}`;
		const common = {
			clusterName: cluster.clusterName,
			subnetIds: network.publicSubnetIds,
			securityGroupIds: [network.taskSecurityGroup.securityGroupId],
			executionRole,
			infrastructureRole,
		};

		const mediaGateway = new ExpressService(this, 'MediaGateway', {
			...common,
			serviceName: `${prefix}-media-gateway`,
			image: image('media-gateway'),
			containerPort: 8090,
			healthCheckPath: '/health',
			environment: {
				NODE_ENV: 'production',
				HOST: '0.0.0.0',
				PORT: '8090',
				// One proxy hop (the ALB), and pings every 25 s: the ALB closes a connection idle for 60 s.
				MEDIA_TRUST_PROXY: '1',
				MEDIA_PING_INTERVAL_MS: '25000',
				COGNITO_ISSUER: identity.issuer(this.region),
				COGNITO_CLIENT_ID: identity.spaClient.userPoolClientId,
			},
			secrets: { MEDIA_INGEST_TOKEN: secretArn(SECRET_PARAMETERS.mediaIngestToken) },
		});

		const api = new ExpressService(this, 'Api', {
			...common,
			serviceName: `${prefix}-api`,
			image: image('api'),
			containerPort: 3000,
			healthCheckPath: '/health',
			taskRole: apiTaskRole,
			environment: {
				NODE_ENV: 'production',
				PORT: '3000',
				// The ALB is one hop; without it every client shares one rate-limit bucket (docs/adr/0013).
				API_TRUST_PROXY: '1',
				AUTO_MIGRATE: 'true',
				EVENT_BUS_NAME: bus.eventBusName,
				COGNITO_ISSUER: identity.issuer(this.region),
				COGNITO_CLIENT_ID: identity.spaClient.userPoolClientId,
				...databaseEnvironment,
			},
			secrets: {
				PGPASSWORD: secretArn(SECRET_PARAMETERS.databasePassword),
				OPENROUTER_API_KEY: secretArn(SECRET_PARAMETERS.openRouterApiKey),
				TRIAGE_PROPOSAL_SECRET: secretArn(SECRET_PARAMETERS.triageProposalSecret),
			},
		});

		const web = new ExpressService(this, 'Web', {
			...common,
			serviceName: `${prefix}-web`,
			image: image('web'),
			containerPort: 3000,
			// A server route that answers 200 without rendering a page or calling the api.
			healthCheckPath: '/robots.txt',
			environment: {
				NODE_ENV: 'production',
				DIRECTORY_API_URL: api.url,
				PUBLIC_BASE_URL: props.webOrigin ?? PENDING_WEB_ORIGIN,
				...webRuntimeConfig(identity, this.region, mediaGateway.host),
			},
			secrets: {},
		});

		routeApiPathsOnWebOrigin(this, web, api, props.routePriority ?? DEFAULT_ROUTE_PRIORITY);

		// What Express created, recorded for the teardown (scripts/aws-teardown-core.ts reads these outputs).
		const services = [web, api, mediaGateway];
		const managed = (key: keyof ExpressService['managed']) =>
			Fn.join(
				',',
				services.map((service) => service.managed[key]),
			);
		for (const [name, value] of Object.entries({
			ManagedLoadBalancerArns: managed('loadBalancers'),
			ManagedListenerRuleArns: managed('listenerRules'),
			ManagedTargetGroupArns: managed('targetGroups'),
			ManagedSecurityGroupArns: managed('securityGroups'),
			ManagedLogGroupArns: managed('logGroups'),
			ManagedCertificateArns: managed('certificates'),
			ManagedAlarmArns: managed('alarms'),
		})) {
			new CfnOutput(this, name, { value });
		}
		for (const [name, value] of Object.entries({
			WebUrl: web.url,
			ApiUrl: api.url,
			MediaGatewayUrl: mediaGateway.url,
			DatabaseInstanceIdentifier: database.instance.instanceIdentifier,
			UserPoolId: identity.userPool.userPoolId,
			SpaClientId: identity.spaClient.userPoolClientId,
			TestClientId: identity.testClient.userPoolClientId,
			CognitoDomain: identity.domain.domainName,
			EventBusName: bus.eventBusName,
			AlertQueueUrl: alerts.queue.queueUrl,
			AlertDeadLetterQueueUrl: alerts.deadLetterQueue.queueUrl,
			AlertNotifierLogGroup: alerts.logGroup.logGroupName,
			ClusterName: cluster.clusterName,
		})) {
			new CfnOutput(this, name, { value });
		}
	}
}

/** The values `deploy/web-runtime-config.ts` writes into the built web app when the container starts. */
function webRuntimeConfig(identity: Identity, region: string, mediaHost: string): Record<string, string> {
	const oauth = identity.domain.baseUrl();
	return {
		VITE_COGNITO_ISSUER: identity.issuer(region),
		VITE_COGNITO_CLIENT_ID: identity.spaClient.userPoolClientId,
		VITE_COGNITO_AUTHORIZATION_ENDPOINT: `${oauth}/oauth2/authorize`,
		VITE_COGNITO_TOKEN_ENDPOINT: `${oauth}/oauth2/token`,
		VITE_COGNITO_LOGOUT_ENDPOINT: `${oauth}/logout`,
		VITE_MEDIA_GATEWAY_URL: `wss://${mediaHost}`,
	};
}

/**
 * The browser calls the api on the web's own origin. Express gives each service its own host, so two listener rules
 * on the shared listener send the api paths of the web's host to the api's target group.
 */
function routeApiPathsOnWebOrigin(
	scope: Construct,
	web: ExpressService,
	api: ExpressService,
	firstPriority: number,
): void {
	for (let index = 0; index * PATHS_PER_RULE < API_PATHS_ON_WEB_ORIGIN.length; index++) {
		const paths = API_PATHS_ON_WEB_ORIGIN.slice(index * PATHS_PER_RULE, (index + 1) * PATHS_PER_RULE);
		new elbv2.CfnListenerRule(scope, `ApiRoute${index}`, {
			listenerArn: web.listenerArn,
			priority: firstPriority + index,
			conditions: [
				{ field: 'host-header', hostHeaderConfig: { values: [web.host] } },
				{ field: 'path-pattern', pathPatternConfig: { values: paths.map((path) => `${path}*`) } },
			],
			actions: [{ type: 'forward', targetGroupArn: api.targetGroupArn }],
		});
	}
}
