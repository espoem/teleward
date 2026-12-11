import { Fn, Stack } from 'aws-cdk-lib';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import { RemovalPolicy } from 'aws-cdk-lib';
import { Construct } from 'constructs';

/** Express Mode's smallest task: 0.25 vCPU and 0.5 GiB, one task, no scaling out (ADR 0016, cost). */
const TASK_CPU = '256';
const TASK_MEMORY = '512';

export interface ExpressServiceProps {
	serviceName: string;
	clusterName: string;
	image: string;
	containerPort: number;
	/** Must answer 200 without a token; the ALB marks the task unhealthy otherwise. */
	healthCheckPath: string;
	environment: Record<string, string>;
	/** Environment variable name to the ARN of an SSM parameter (a SecureString). ECS resolves it at task start. */
	secrets: Record<string, string>;
	subnetIds: string[];
	/** Added to the groups Express manages; the database admits these. */
	securityGroupIds: string[];
	executionRole: iam.IRole;
	infrastructureRole: iam.IRole;
	taskRole?: iam.IRole;
}

/**
 * One ECS Express Mode service (`AWS::ECS::ExpressGatewayService`, L1 only in aws-cdk-lib 2.278). Express builds the
 * Fargate service, the target group, the security groups and a listener rule on the one ALB that every service with
 * the same VPC shares (up to 25 services). The ALB's 60 second idle timeout is not a setting of the Express service
 * (the Express documentation lists no load balancer attribute), and an attribute changed on the ALB itself would be
 * outside this stack and lost with the ALB, so the services keep their sockets busy instead: media-gateway pings every 25 s and the api writes an SSE heartbeat every
 * 15 s (docs/adr/0006, 0012).
 */
export class ExpressService extends Construct {
	readonly service: ecs.CfnExpressGatewayService;
	readonly logGroup: logs.LogGroup;

	constructor(scope: Construct, id: string, props: ExpressServiceProps) {
		super(scope, id);
		// Our own log group, so the teardown leaves none behind: Express would otherwise create and keep one.
		this.logGroup = new logs.LogGroup(this, 'Logs', {
			// Under /teleward/, the one prefix (besides the Lambda groups) that the teardown role may delete.
			logGroupName: `/teleward/${Stack.of(this).stackName}/${props.serviceName}`,
			retention: logs.RetentionDays.ONE_DAY,
			removalPolicy: RemovalPolicy.DESTROY,
		});
		this.service = new ecs.CfnExpressGatewayService(this, 'Service', {
			serviceName: props.serviceName,
			cluster: props.clusterName,
			cpu: TASK_CPU,
			memory: TASK_MEMORY,
			executionRoleArn: props.executionRole.roleArn,
			infrastructureRoleArn: props.infrastructureRole.roleArn,
			...(props.taskRole ? { taskRoleArn: props.taskRole.roleArn } : {}),
			healthCheckPath: props.healthCheckPath,
			networkConfiguration: { subnets: props.subnetIds, securityGroups: props.securityGroupIds },
			scalingTarget: { minTaskCount: 1, maxTaskCount: 1 },
			primaryContainer: {
				image: props.image,
				containerPort: props.containerPort,
				awsLogsConfiguration: { logGroup: this.logGroup.logGroupName, logStreamPrefix: 'ecs' },
				environment: Object.entries(props.environment).map(([name, value]) => ({ name, value })),
				secrets: Object.entries(props.secrets).map(([name, valueFrom]) => ({ name, valueFrom })),
			},
		});
	}

	/**
	 * The public host name of the service (no scheme). Express returns `Endpoint` as a URL
	 * (`https://te-<id>.ecs.eu-north-1.on.aws`, first deploy 2026-12-11); a listener rule's host-header refuses the
	 * scheme, and the media gateway URL puts its own (`wss://`).
	 */
	get host(): string {
		return Fn.select(1, Fn.split('https://', this.service.attrEndpoint));
	}

	get url(): string {
		return this.service.attrEndpoint;
	}

	/** The listener Express created for the shared ALB. */
	get listenerArn(): string {
		return this.service.attrEcsManagedResourceArnsIngressPathListenerArn;
	}

	/** The target group Express created for this service. */
	get targetGroupArn(): string {
		return Fn.select(0, this.service.attrEcsManagedResourceArnsIngressPathTargetGroupArns);
	}

	/**
	 * The resources Express created for this service, as CloudFormation attributes (comma-joinable). Express keeps some
	 * of them (shared ALB rules, target groups) when a service is deleted from outside CloudFormation, so the stack
	 * records them as outputs and `scripts/aws-teardown.ts` checks each one after the delete.
	 */
	get managed(): Record<
		'loadBalancers' | 'listenerRules' | 'targetGroups' | 'securityGroups' | 'logGroups' | 'certificates' | 'alarms',
		string
	> {
		const s = this.service;
		return {
			loadBalancers: s.attrEcsManagedResourceArnsIngressPathLoadBalancerArn,
			listenerRules: s.attrEcsManagedResourceArnsIngressPathListenerRuleArn,
			targetGroups: Fn.join(',', s.attrEcsManagedResourceArnsIngressPathTargetGroupArns),
			securityGroups: Fn.join(',', [
				Fn.join(',', s.attrEcsManagedResourceArnsServiceSecurityGroups),
				Fn.join(',', s.attrEcsManagedResourceArnsIngressPathLoadBalancerSecurityGroups),
			]),
			logGroups: Fn.join(',', s.attrEcsManagedResourceArnsLogGroups),
			certificates: s.attrEcsManagedResourceArnsIngressPathCertificateArn,
			alarms: Fn.join(',', s.attrEcsManagedResourceArnsMetricAlarms),
		};
	}
}
