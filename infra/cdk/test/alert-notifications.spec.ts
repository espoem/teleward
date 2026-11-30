import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as events from 'aws-cdk-lib/aws-events';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { AlertNotifications } from '../lib/alert-notifications.js';

function synth() {
	// No context lookups and no asset bundling: synthesis never calls AWS.
	const stack = new Stack(new App(), 'Test', { env: { account: '111111111111', region: 'eu-north-1' } });
	const alerts = new AlertNotifications(stack, 'Alerts', {
		code: lambda.Code.fromInline('exports.handler = async () => ({ batchItemFailures: [] })'),
		environment: { DATABASE_URL: 'postgres://placeholder' },
		eventBus: new events.EventBus(stack, 'Bus'),
	});
	return { stack, alerts, template: Template.fromStack(stack) };
}

describe('AlertNotifications synth', () => {
	const { stack, alerts, template } = synth();
	const resolve = (value: unknown): unknown => stack.resolve(value);
	/** The statements of every IAM policy attached to the function's role. */
	const roleStatements = () =>
		Object.values(template.findResources('AWS::IAM::Policy')).flatMap(
			(policy) =>
				(policy as { Properties: { PolicyDocument: { Statement: Record<string, unknown>[] } } }).Properties
					.PolicyDocument.Statement,
		);

	it('redrives the queue to a dead-letter queue after three receives', () => {
		expect(() => {
			template.resourceCountIs('AWS::SQS::Queue', 2);
			template.hasResourceProperties('AWS::SQS::Queue', {
				RedrivePolicy: { maxReceiveCount: 3, deadLetterTargetArn: Match.anyValue() },
				VisibilityTimeout: 180,
			});
		}).not.toThrow();
	});

	// F5: floci cannot run the event source mapping, so synthesis is the proof that it is wired as the notifier
	// needs. Verifying it on real AWS belongs to the deploy slice (ticket 17); see ADR 0009.
	it('maps this queue to this function, ten messages at a time, with ReportBatchItemFailures', () => {
		const mappings = Object.values(template.findResources('AWS::Lambda::EventSourceMapping'));
		expect(mappings).toHaveLength(1);
		expect((mappings[0] as { Properties: unknown }).Properties).toMatchObject({
			EventSourceArn: resolve(alerts.queue.queueArn),
			FunctionName: { Ref: stack.getLogicalId(alerts.handler.node.defaultChild as never) },
			FunctionResponseTypes: ['ReportBatchItemFailures'],
			BatchSize: 10,
			MaximumBatchingWindowInSeconds: 5,
		});
	});

	it('parks messages in the dead-letter queue, which keeps them for 14 days', () => {
		const queues = template.findResources('AWS::SQS::Queue');
		const main = Object.values(queues).find(
			(queue) =>
				(queue as { Properties: object }).Properties && 'RedrivePolicy' in (queue as { Properties: object }).Properties,
		);
		expect((main as { Properties: { RedrivePolicy: unknown } }).Properties.RedrivePolicy).toEqual({
			maxReceiveCount: 3,
			deadLetterTargetArn: resolve(alerts.deadLetterQueue.queueArn),
		});
		template.hasResourceProperties('AWS::SQS::Queue', { MessageRetentionPeriod: 14 * 24 * 3600 });
	});

	it('lets the function role read and delete from this queue only, and nothing else on SQS', () => {
		const sqsStatements = roleStatements().filter((statement) =>
			[statement['Action']].flat().some((action) => String(action).startsWith('sqs:')),
		);
		expect(sqsStatements).toHaveLength(1);
		const [statement] = sqsStatements as { Action: string[]; Resource: unknown; Effect: string }[];
		expect(statement!.Effect).toBe('Allow');
		expect(statement!.Action.toSorted()).toEqual(
			[
				'sqs:ChangeMessageVisibility',
				'sqs:DeleteMessage',
				'sqs:GetQueueAttributes',
				'sqs:GetQueueUrl',
				'sqs:ReceiveMessage',
			].toSorted(),
		);
		expect(statement!.Resource).toEqual(resolve(alerts.queue.queueArn));
		// It may not send to the queue, read the dead-letter queue, or use a wildcard resource.
		expect(JSON.stringify(roleStatements())).not.toContain('"Resource":"*"');
		expect(JSON.stringify(statement)).not.toContain(JSON.stringify(resolve(alerts.deadLetterQueue.queueArn)));
	});

	it('lets only this rule send to the queue', () => {
		const policy = Object.values(template.findResources('AWS::SQS::QueuePolicy')).find((candidate) =>
			JSON.stringify(candidate).includes('events.amazonaws.com'),
		);
		const statements = (policy as { Properties: { PolicyDocument: { Statement: Record<string, unknown>[] } } })
			.Properties.PolicyDocument.Statement;
		const send = statements.find((statement) => JSON.stringify(statement).includes('events.amazonaws.com'))!;
		expect(send).toMatchObject({
			Action: ['sqs:SendMessage', 'sqs:GetQueueAttributes', 'sqs:GetQueueUrl'],
			Principal: { Service: 'events.amazonaws.com' },
			Resource: resolve(alerts.queue.queueArn),
			Condition: { ArnEquals: { 'aws:SourceArn': resolve(alerts.rule.ruleArn) } },
		});
	});

	it('runs the notifier on Node 24 with a timeout that fits the visibility timeout', () => {
		expect(() => {
			template.hasResourceProperties('AWS::Lambda::Function', {
				Runtime: 'nodejs24.x',
				Timeout: 30,
				Handler: 'alert-notifier/handler.handler',
			});
		}).not.toThrow();
	});

	it('routes the monitoring alert events from the relay to the queue as the bare CloudEvent', () => {
		expect(() => {
			template.hasResourceProperties('AWS::Events::Rule', {
				EventPattern: { source: ['teleward.monitoring'], 'detail-type': [{ prefix: 'monitoring.alert.' }] },
				Targets: [Match.objectLike({ InputPath: '$.detail' })],
			});
		}).not.toThrow();
	});

	it('refuses plain HTTP on both queues', () => {
		const policies = JSON.stringify(Object.values(template.findResources('AWS::SQS::QueuePolicy')));
		expect(policies).toContain('aws:SecureTransport');
	});
});
