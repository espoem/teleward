import {
	EventBridgeClient,
	CreateEventBusCommand,
	PutRuleCommand,
	PutTargetsCommand,
} from '@aws-sdk/client-eventbridge';
import {
	SQSClient,
	CreateQueueCommand,
	GetQueueAttributesCommand,
	ReceiveMessageCommand,
	SetQueueAttributesCommand,
} from '@aws-sdk/client-sqs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDatabase, createDatabasePool, runMigrations } from '../src/infrastructure/persistence/database.js';
import { relayOutbox } from '../src/monitoring/outbox-relay.js';
import { handler, resetProcessedEvents } from '../src/monitoring/lambda/notification-handler.js';
import type pg from 'pg';

const endpoint = process.env.AWS_ENDPOINT_URL;

describe.skipIf(!endpoint)('outbox pipeline on floci', () => {
	let container: StartedPostgreSqlContainer;
	let pool: pg.Pool;
	let connectionUri: string;
	let eb: EventBridgeClient;
	let sqs: SQSClient;
	let busName: string;
	let queueUrl: string;
	let queueArn: string;
	let dlqUrl: string;

	beforeAll(async () => {
		container = await new PostgreSqlContainer('docker.io/library/postgres:18.7-alpine')
			.withDatabase('teleward')
			.withUsername('teleward')
			.withPassword('teleward_test_password')
			.start();
		connectionUri = container.getConnectionUri();
		await runMigrations(connectionUri);
		pool = createDatabasePool(connectionUri);

		eb = new EventBridgeClient({
			endpoint,
			region: 'eu-north-1',
			credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
		});
		sqs = new SQSClient({
			endpoint,
			region: 'eu-north-1',
			credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
		});

		busName = `teleward-bus-${Date.now()}`;
		await eb.send(new CreateEventBusCommand({ Name: busName }));

		// DLQ with maxReceiveCount 3 via redrive policy on the main queue.
		const dlq = await sqs.send(new CreateQueueCommand({ QueueName: `teleward-dlq-${Date.now()}` }));
		dlqUrl = dlq.QueueUrl!;
		const dlqAttrs = await sqs.send(new GetQueueAttributesCommand({ QueueUrl: dlqUrl, AttributeNames: ['QueueArn'] }));
		const dlqArn = dlqAttrs.Attributes!.QueueArn!;

		const main = await sqs.send(new CreateQueueCommand({ QueueName: `teleward-main-${Date.now()}` }));
		queueUrl = main.QueueUrl!;
		const mainAttrs = await sqs.send(
			new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['QueueArn'] }),
		);
		queueArn = mainAttrs.Attributes!.QueueArn!;

		await sqs.send(
			new SetQueueAttributesCommand({
				QueueUrl: queueUrl,
				Attributes: {
					RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: 3 }),
				},
			}),
		);

		// Allow EventBridge to send to the queue.
		await sqs.send(
			new SetQueueAttributesCommand({
				QueueUrl: queueUrl,
				Attributes: {
					Policy: JSON.stringify({
						Version: '2012-10-17',
						Statement: [
							{
								Effect: 'Allow',
								Principal: { Service: 'events.amazonaws.com' },
								Action: 'sqs:SendMessage',
								Resource: queueArn,
							},
						],
					}),
				},
			}),
		);

		const ruleName = `teleward-rule-${Date.now()}`;
		await eb.send(new PutRuleCommand({ Name: ruleName, EventBusName: busName, EventPattern: '{}', State: 'ENABLED' }));
		await eb.send(
			new PutTargetsCommand({
				Rule: ruleName,
				EventBusName: busName,
				Targets: [{ Id: 'sqs', Arn: queueArn }],
			}),
		);
	}, 180_000);

	afterAll(async () => {
		await pool?.end();
		await container?.stop();
	});

	it('relays an outbox row to SQS and the Lambda consumes it idempotently', async () => {
		// Seed an outbox row via direct insert.
		await pool.query(
			`INSERT INTO outbox (id, aggregate_type, aggregate_id, event_type, payload, created_at, attempts)
			 VALUES (gen_random_uuid(), 'alert', 'a1', 'monitoring.alert.raised', $1::jsonb, now(), 0)`,
			[
				JSON.stringify({
					specversion: '1.0',
					id: 'evt-1',
					source: '/teleward/alert',
					type: 'monitoring.alert.raised',
					time: new Date().toISOString(),
					data: { alertId: 'a1' },
				}),
			],
		);

		await relayOutbox(createDatabase(pool), { eventBusName: busName, client: eb });

		// Poll SQS.
		let messages: any[] = [];
		for (let i = 0; i < 20 && messages.length === 0; i++) {
			const res = await sqs.send(
				new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 2 }),
			);
			messages = res.Messages ?? [];
		}
		expect(messages.length).toBeGreaterThan(0);

		resetProcessedEvents();
		const sqsEvent = { Records: messages.map((m) => ({ messageId: m.MessageId!, body: m.Body! })) };
		const result = await handler(sqsEvent);
		expect(result.batchItemFailures).toHaveLength(0);

		// Duplicate delivery: same event again is a no-op.
		const result2 = await handler(sqsEvent);
		expect(result2.batchItemFailures).toHaveLength(0);
	}, 180_000);

	it('reports a poison message as a batch item failure', async () => {
		resetProcessedEvents();
		const poisonEvent = { Records: [{ messageId: 'poison-1', body: '{not json' }] };
		const result = await handler(poisonEvent as any);
		expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'poison-1' }]);
	});
});
