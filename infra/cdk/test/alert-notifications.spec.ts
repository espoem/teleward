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
	expect(alerts.queue).toBeDefined();
	return Template.fromStack(stack);
}

describe('AlertNotifications synth', () => {
	const template = synth();

	it('redrives the queue to a dead-letter queue after three receives', () => {
		expect(() => {
			template.resourceCountIs('AWS::SQS::Queue', 2);
			template.hasResourceProperties('AWS::SQS::Queue', {
				RedrivePolicy: { maxReceiveCount: 3, deadLetterTargetArn: Match.anyValue() },
				VisibilityTimeout: 180,
			});
		}).not.toThrow();
	});

	it('maps the queue to the function with ReportBatchItemFailures', () => {
		expect(() => {
			template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
				FunctionResponseTypes: ['ReportBatchItemFailures'],
				BatchSize: 10,
			});
		}).not.toThrow();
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
