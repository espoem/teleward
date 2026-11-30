import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as events from 'aws-cdk-lib/aws-events';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { DirectoryConsumer } from '../lib/directory-consumer.js';

function synth(withBus: boolean) {
	// No context lookups and no asset bundling: synthesis never calls AWS.
	const stack = new Stack(new App(), 'Test', { env: { account: '111111111111', region: 'eu-north-1' } });
	const consumer = new DirectoryConsumer(stack, 'Consumer', {
		code: lambda.Code.fromInline('exports.handler = async () => ({ batchItemFailures: [] })'),
		environment: { DATABASE_URL: 'postgres://placeholder' },
		...(withBus ? { eventBus: new events.EventBus(stack, 'Bus') } : {}),
	});
	expect(consumer.queue).toBeDefined();
	return Template.fromStack(stack);
}

describe('DirectoryConsumer synth', () => {
	const template = synth(true);

	it('creates a queue that redrives to a dead-letter queue', () => {
		expect(() => {
			template.resourceCountIs('AWS::SQS::Queue', 2);
			template.hasResourceProperties('AWS::SQS::Queue', {
				RedrivePolicy: { maxReceiveCount: 5, deadLetterTargetArn: Match.anyValue() },
				VisibilityTimeout: 180,
			});
		}).not.toThrow();
	});

	it('maps the queue to the function and reports batch item failures', () => {
		expect(() => {
			template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
				FunctionResponseTypes: ['ReportBatchItemFailures'],
				BatchSize: 10,
			});
		}).not.toThrow();
	});

	it('runs the consumer on Node 24 with a timeout that fits the visibility timeout', () => {
		expect(() => {
			template.hasResourceProperties('AWS::Lambda::Function', {
				Runtime: 'nodejs24.x',
				Timeout: 30,
				Handler: 'directory-consumer/handler.handler',
			});
		}).not.toThrow();
	});

	it('routes provider.upserted from the bus into the queue', () => {
		expect(() => {
			template.hasResourceProperties('AWS::Events::Rule', {
				EventPattern: { 'detail-type': ['cz.espoem.proxyloom.provider.upserted.v1'] },
			});
		}).not.toThrow();
	});

	it('refuses plain HTTP on both queues', () => {
		const queuePolicies = Object.values(template.findResources('AWS::SQS::QueuePolicy'));
		expect(JSON.stringify(queuePolicies)).toContain('aws:SecureTransport');
	});

	it('works without an event bus', () => {
		expect(() => {
			synth(false).resourceCountIs('AWS::Events::Rule', 0);
		}).not.toThrow();
	});
});
