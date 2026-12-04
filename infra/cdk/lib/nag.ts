import { Validations, type App, type Stack } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';

/** The AwsSolutions rules this deployment breaks on purpose, each with the reason. Applied per stack by `registerNag`. */
export const ACCEPTED: Record<string, { id: string; reason: string }[]> = {
	'teleward-demo': [
		{
			id: 'AwsSolutions-VPC7',
			reason:
				'A flow log is a billed CloudWatch ingest on a disposable one-hour VPC with no private subnet; the ALB and RDS logs are the audit trail.',
		},
		{
			id: 'AwsSolutions-EC23',
			reason:
				'The database sits in a public subnet because the account has no NAT gateway (ADR 0016: a NAT costs more per hour than the whole stack); it is protected by TLS, a 32-byte password and a security group that allows 5432 from anywhere, which is the trade-off the ADR records.',
		},
		{
			id: 'AwsSolutions-RDS3',
			reason: 'Single-AZ on purpose: a demo database that lives one to four hours; multi-AZ doubles the instance cost.',
		},
		{
			id: 'AwsSolutions-RDS10',
			reason: 'Deletion protection would block the teardown; it takes a snapshot first instead.',
		},
		{
			id: 'AwsSolutions-RDS11',
			reason:
				'The default port is not a control for a database whose security group and password are the control; a custom port needs a config change on every client for nothing.',
		},
		{
			id: 'AwsSolutions-RDS13',
			reason:
				'The teardown snapshots the instance explicitly; point-in-time backups of a one-hour database are not wanted.',
		},
		...[
			'service-role/AWSLambdaBasicExecutionRole',
			'CloudWatchLambdaApplicationSignalsExecutionRolePolicy',
			'service-role/AmazonECSTaskExecutionRolePolicy',
			'service-role/AmazonECSInfrastructureRoleforExpressGatewayServices',
		].map((policy) => ({
			id: `AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/${policy}]`,
			reason:
				'An AWS managed policy that AWS documents for this role (Lambda logging, Application Signals, ECS task execution, Express infrastructure); a hand-copied policy would drift from it.',
		})),
		{
			id: 'AwsSolutions-L1',
			reason:
				'nodejs24.x is the newest Lambda Node.js runtime the stack can use (cdk-nag compares against a list that may lag).',
		},
		{
			id: 'AwsSolutions-COG2',
			reason:
				'MFA is OPTIONAL pool-wide on purpose: Cognito has no per-group MFA, patients sign in without TOTP and clinicians are enrolled (ADR 0003).',
		},
		{
			id: 'AwsSolutions-COG8',
			reason: 'The Plus tier is not needed: the Essentials tier gives the V2_0 pre-token trigger that scopes require.',
		},
		{
			id: 'AwsSolutions-ECS4',
			reason:
				'Container Insights bills per metric on a one-hour cluster; the services ship OTLP traces and metrics through ADOT.',
		},
	],
};

/** Runs the AwsSolutions pack against every stack at synth; an unacknowledged finding fails the synth. */
export function registerNag(app: App): void {
	Validations.of(app).addPlugins(new AwsSolutionsChecks(app));
	for (const [name, rules] of Object.entries(ACCEPTED)) {
		const stack = app.node.tryFindChild(name) as Stack | undefined;
		if (!stack) continue;
		for (const rule of rules) Validations.of(stack).acknowledge(rule);
	}
}
