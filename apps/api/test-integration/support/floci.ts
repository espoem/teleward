import { randomUUID } from 'node:crypto';
import {
	CreateEventBusCommand,
	EventBridgeClient,
	PutRuleCommand,
	PutTargetsCommand,
} from '@aws-sdk/client-eventbridge';
import {
	CreateQueueCommand,
	DeleteMessageBatchCommand,
	GetQueueAttributesCommand,
	ReceiveMessageCommand,
	SQSClient,
} from '@aws-sdk/client-sqs';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { EVENT_SOURCE } from '../../src/infrastructure/messaging/outbox-relay.js';

const REGION = 'eu-north-1';

export interface Floci {
	endpoint: string;
	eventBridge: EventBridgeClient;
	sqs: SQSClient;
	stop(): Promise<void>;
}

/** floci 2.5.0 in a container on a free port: a local stand-in for EventBridge and SQS. Never real AWS. */
export async function startFloci(): Promise<Floci> {
	const container: StartedTestContainer = await new GenericContainer('docker.io/floci/floci:2.5.0')
		.withEnvironment({ AWS_DEFAULT_REGION: REGION })
		.withExposedPorts(4566)
		.withWaitStrategy(Wait.forHttp('/_floci/health', 4566).forStatusCode(200))
		.start();
	const endpoint = `http://${container.getHost()}:${container.getMappedPort(4566)}`;
	const common = { region: REGION, endpoint, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } };
	return {
		endpoint,
		eventBridge: new EventBridgeClient(common),
		sqs: new SQSClient(common),
		stop: async () => {
			await container.stop();
		},
	};
}

export interface AlertPipeline {
	busName: string;
	queueUrl: string;
	deadLetterUrl: string;
}

/** The queue URLs floci returns name its own port 4566; the test reaches it on the mapped one. */
const reachable = (floci: Floci, url: string): string => new URL(new URL(url).pathname, floci.endpoint).toString();

/**
 * The alert path the CDK construct builds: a bus, a rule for the monitoring alert events, a queue that delivers the
 * CloudEvent (`$.detail`) and a dead-letter queue after three receives. Names carry a random suffix, so reruns and
 * parallel runs never collide.
 */
export async function provisionAlertPipeline(floci: Floci, visibilitySeconds = 1): Promise<AlertPipeline> {
	const suffix = randomUUID().slice(0, 8);
	const busName = `teleward-test-${suffix}`;
	await floci.eventBridge.send(new CreateEventBusCommand({ Name: busName }));

	const dlq = await floci.sqs.send(new CreateQueueCommand({ QueueName: `alerts-dlq-${suffix}` }));
	const deadLetterUrl = reachable(floci, dlq.QueueUrl!);
	const dlqArn = (
		await floci.sqs.send(new GetQueueAttributesCommand({ QueueUrl: deadLetterUrl, AttributeNames: ['QueueArn'] }))
	).Attributes!['QueueArn']!;
	const queue = await floci.sqs.send(
		new CreateQueueCommand({
			QueueName: `alerts-${suffix}`,
			Attributes: {
				VisibilityTimeout: String(visibilitySeconds),
				RedrivePolicy: JSON.stringify({ deadLetterTargetArn: dlqArn, maxReceiveCount: 3 }),
			},
		}),
	);
	const queueUrl = reachable(floci, queue.QueueUrl!);
	const queueArn = (
		await floci.sqs.send(new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['QueueArn'] }))
	).Attributes!['QueueArn']!;

	await floci.eventBridge.send(
		new PutRuleCommand({
			Name: 'alerts',
			EventBusName: busName,
			EventPattern: JSON.stringify({ source: [EVENT_SOURCE], 'detail-type': [{ prefix: 'monitoring.alert.' }] }),
		}),
	);
	await floci.eventBridge.send(
		new PutTargetsCommand({
			Rule: 'alerts',
			EventBusName: busName,
			Targets: [{ Id: 'queue', Arn: queueArn, InputPath: '$.detail' }],
		}),
	);
	return { busName, queueUrl, deadLetterUrl };
}

export interface Receipt {
	messageId: string;
	body: string;
	receiveCount: number;
}

/** Receives up to 10 messages, waiting up to `waitSeconds`. An empty answer is not the end: callers poll to a deadline. */
export async function receive(
	floci: Floci,
	queueUrl: string,
	waitSeconds = 1,
): Promise<(Receipt & { handle: string })[]> {
	const response = await floci.sqs.send(
		new ReceiveMessageCommand({
			QueueUrl: queueUrl,
			MaxNumberOfMessages: 10,
			WaitTimeSeconds: waitSeconds,
			MessageSystemAttributeNames: ['ApproximateReceiveCount'],
		}),
	);
	return (response.Messages ?? []).map((message) => ({
		messageId: message.MessageId!,
		body: message.Body!,
		receiveCount: Number(message.Attributes?.['ApproximateReceiveCount'] ?? 1),
		handle: message.ReceiptHandle!,
	}));
}

export async function acknowledge(floci: Floci, queueUrl: string, handles: string[]): Promise<void> {
	if (handles.length === 0) return;
	await floci.sqs.send(
		new DeleteMessageBatchCommand({
			QueueUrl: queueUrl,
			Entries: handles.map((handle, index) => ({ Id: String(index), ReceiptHandle: handle })),
		}),
	);
}

/**
 * What the Lambda SQS event source mapping does with `ReportBatchItemFailures`: hand a batch to the handler, delete
 * the messages it did not report, and leave the reported ones to reappear after the visibility timeout. Floci does
 * not run Lambda without the container socket, so this loop stands in for the mapping; the handler is the real one.
 */
export async function drain(
	floci: Floci,
	queueUrl: string,
	handler: (event: {
		Records: { messageId: string; body: string }[];
	}) => Promise<{ batchItemFailures: { itemIdentifier: string }[] }>,
): Promise<number> {
	const messages = await receive(floci, queueUrl);
	if (messages.length === 0) return 0;
	const result = await handler({ Records: messages.map(({ messageId, body }) => ({ messageId, body })) });
	const failed = new Set(result.batchItemFailures.map((failure) => failure.itemIdentifier));
	await acknowledge(
		floci,
		queueUrl,
		messages.filter((message) => !failed.has(message.messageId)).map((message) => message.handle),
	);
	return messages.length;
}

/** Polls until `check` holds or the deadline passes. Empty and late reads are normal on a queue. */
export async function eventually<T>(check: () => Promise<T | undefined>, what: string, timeoutMs = 30_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = await check();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`timed out waiting for ${what}`);
}
