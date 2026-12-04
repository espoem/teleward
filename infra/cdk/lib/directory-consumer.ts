import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { FunctionNetwork } from './network.ts';

export interface DirectoryConsumerProps {
	/** The built consumer (apps/functions dist plus production node_modules). */
	code: lambda.Code;
	/** Environment for the function, including DATABASE_URL. The deploy ticket supplies it from a secret. */
	environment: Record<string, string>;
	/** Lambda layers, such as the ADOT layer (ticket 17). */
	layers?: lambda.ILayerVersion[];
	/** Run in the VPC that holds the database (ticket 17). Unset, the function runs outside any VPC. */
	network?: FunctionNetwork;
	/** Bus that receives provider.upserted from proxyloom. Optional: without it the queue is fed by another producer. */
	eventBus?: events.IEventBus;
	/** Receives per message before it goes to the dead-letter queue. */
	maxReceiveCount?: number;
}

const FUNCTION_TIMEOUT = Duration.seconds(30);

/**
 * provider.upserted: EventBridge rule, then SQS with a dead-letter queue, then the directory consumer Lambda.
 * The mapping reports batch item failures, so one poison message is retried alone and then parked in the DLQ.
 */
export class DirectoryConsumer extends Construct {
	readonly queue: sqs.Queue;
	readonly deadLetterQueue: sqs.Queue;
	readonly handler: lambda.Function;
	readonly rule: events.Rule | undefined;

	constructor(scope: Construct, id: string, props: DirectoryConsumerProps) {
		super(scope, id);
		this.deadLetterQueue = new sqs.Queue(this, 'DeadLetterQueue', {
			retentionPeriod: Duration.days(14),
			enforceSSL: true,
		});
		this.queue = new sqs.Queue(this, 'Queue', {
			// Longer than six function timeouts, as the Lambda SQS integration requires for retries.
			visibilityTimeout: Duration.seconds(FUNCTION_TIMEOUT.toSeconds() * 6),
			enforceSSL: true,
			deadLetterQueue: { queue: this.deadLetterQueue, maxReceiveCount: props.maxReceiveCount ?? 5 },
		});
		this.handler = new lambda.Function(this, 'Function', {
			runtime: lambda.Runtime.NODEJS_24_X,
			handler: 'directory-consumer/handler.handler',
			code: props.code,
			timeout: FUNCTION_TIMEOUT,
			memorySize: 256,
			environment: props.environment,
			...(props.layers ? { layers: props.layers } : {}),
			...props.network,
			// One day of logs, in a group of the stack: it goes with the stack and not on its own, forever.
			logGroup: new logs.LogGroup(this, 'Logs', {
				logGroupName: `/teleward/${Stack.of(this).stackName}/directory-consumer`,
				retention: logs.RetentionDays.ONE_DAY,
				removalPolicy: RemovalPolicy.DESTROY,
			}),
		});
		this.handler.addEventSource(
			new SqsEventSource(this.queue, {
				batchSize: 10,
				reportBatchItemFailures: true,
				maxBatchingWindow: Duration.seconds(5),
			}),
		);
		if (props.eventBus) {
			this.rule = new events.Rule(this, 'ProviderUpsertedRule', {
				eventBus: props.eventBus,
				// The producer puts the CloudEvent type in detail-type; the target delivers the CloudEvent itself (detail).
				eventPattern: { detailType: ['cz.espoem.proxyloom.provider.upserted.v1'] },
				targets: [new targets.SqsQueue(this.queue, { message: events.RuleTargetInput.fromEventPath('$.detail') })],
			});
		}
	}
}
