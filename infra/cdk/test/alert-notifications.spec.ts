import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as events from 'aws-cdk-lib/aws-events';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { AlertNotifications } from '../lib/alert-notifications.js';

const isRefTo = (queues: unknown, logicalId: string) =>
	(queues as { Ref?: string }[]).some((queue) => queue.Ref === logicalId);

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
		const main = queues[stack.getLogicalId(alerts.queue.node.defaultChild as never)]!;
		const dead = queues[stack.getLogicalId(alerts.deadLetterQueue.node.defaultChild as never)]!;
		expect(main.Properties['RedrivePolicy']).toEqual({
			maxReceiveCount: 3,
			deadLetterTargetArn: resolve(alerts.deadLetterQueue.queueArn),
		});
		// The retention is on the dead-letter queue itself, not on any queue that happens to match.
		expect(dead.Properties['MessageRetentionPeriod']).toBe(14 * 24 * 3600);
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
		const resources = roleStatements().flatMap((each) => [each['Resource']].flat());
		expect(resources.filter((resource) => resource === '*')).toEqual([]);
		expect([statement!.Resource].flat()).not.toContainEqual(resolve(alerts.deadLetterQueue.queueArn));
	});

	/** The statements of the queue policy attached to `queue`, parsed from the template. */
	const policyStatements = (queue: { node: { defaultChild?: unknown } }) => {
		const queueId = stack.getLogicalId(queue.node.defaultChild as never);
		const policies = Object.values(template.findResources('AWS::SQS::QueuePolicy')).filter(
			(policy) =>
				(policy.Properties['Queues'] as unknown[]).length === 1 && isRefTo(policy.Properties['Queues'], queueId),
		);
		expect(policies).toHaveLength(1);
		return policies[0]!.Properties['PolicyDocument'].Statement as Record<string, unknown>[];
	};

	it('lets only this rule send to the queue', () => {
		const statements = policyStatements(alerts.queue);
		const allows = statements.filter((statement) => statement['Effect'] === 'Allow');
		expect(allows).toEqual([
			{
				Action: ['sqs:SendMessage', 'sqs:GetQueueAttributes', 'sqs:GetQueueUrl'],
				Principal: { Service: 'events.amazonaws.com' },
				Effect: 'Allow',
				Resource: resolve(alerts.queue.queueArn),
				Condition: { ArnEquals: { 'aws:SourceArn': resolve(alerts.rule.ruleArn) } },
			},
		]);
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

	it.each([
		['the queue', (notifications: AlertNotifications) => notifications.queue],
		['the dead-letter queue', (notifications: AlertNotifications) => notifications.deadLetterQueue],
	])('refuses plain HTTP on %s', (_name, pick) => {
		const queue = pick(alerts);
		const denies = policyStatements(queue).filter((statement) => statement['Effect'] === 'Deny');
		expect(denies).toEqual([
			{
				Action: 'sqs:*',
				Effect: 'Deny',
				Principal: { AWS: '*' },
				Resource: resolve(queue.queueArn),
				Condition: { Bool: { 'aws:SecureTransport': 'false' } },
			},
		]);
	});
});
