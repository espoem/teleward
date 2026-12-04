import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { FunctionNetwork } from './network.ts';

export interface AlertNotificationsProps {
	/** The built functions (apps/functions dist plus production node_modules). */
	code: lambda.Code;
	/** Environment for the function, including DATABASE_URL. The deploy ticket supplies it from a secret. */
	environment: Record<string, string>;
	/** Lambda layers, such as the ADOT layer (ticket 17). */
	layers?: lambda.ILayerVersion[];
	/** Run in the VPC that holds the database (ticket 17). Unset, the function runs outside any VPC. */
	network?: FunctionNetwork;
	/** The bus the api's outbox relay publishes to (`EVENT_BUS_NAME`). */
	eventBus: events.IEventBus;
}

const FUNCTION_TIMEOUT = Duration.seconds(30);

/** The `source` the outbox relay sets on every event; keep in step with EVENT_SOURCE in apps/api. */
const EVENT_SOURCE = 'teleward.monitoring';

/**
 * monitoring.alert.raised and monitoring.alert.acknowledged: EventBridge rule, then SQS with a dead-letter queue
 * that takes a message after three receives, then the notifier Lambda. The mapping reports batch item failures, so
 * one poison message is retried alone and then parked. The notifier deduplicates on the CloudEvent id.
 */
export class AlertNotifications extends Construct {
	readonly queue: sqs.Queue;
	readonly deadLetterQueue: sqs.Queue;
	readonly handler: lambda.Function;
	/** The notifier's log group: the smoke reads its "alert notification" line to prove a valid event arrived. */
	readonly logGroup: logs.LogGroup;
	readonly rule: events.Rule;

	constructor(scope: Construct, id: string, props: AlertNotificationsProps) {
		super(scope, id);
		this.deadLetterQueue = new sqs.Queue(this, 'DeadLetterQueue', {
			retentionPeriod: Duration.days(14),
			enforceSSL: true,
		});
		this.queue = new sqs.Queue(this, 'Queue', {
			// Longer than six function timeouts, as the Lambda SQS integration requires for retries.
			visibilityTimeout: Duration.seconds(FUNCTION_TIMEOUT.toSeconds() * 6),
			enforceSSL: true,
			deadLetterQueue: { queue: this.deadLetterQueue, maxReceiveCount: 3 },
		});
		this.logGroup = new logs.LogGroup(this, 'Logs', {
			logGroupName: `/teleward/${Stack.of(this).stackName}/alert-notifier`,
			retention: logs.RetentionDays.ONE_DAY,
			removalPolicy: RemovalPolicy.DESTROY,
		});
		this.handler = new lambda.Function(this, 'Function', {
			runtime: lambda.Runtime.NODEJS_24_X,
			handler: 'alert-notifier/handler.handler',
			code: props.code,
			timeout: FUNCTION_TIMEOUT,
			memorySize: 256,
			environment: props.environment,
			...(props.layers ? { layers: props.layers } : {}),
			...props.network,
			// One day of logs, in a group of the stack: it goes with the stack and not on its own, forever.
			logGroup: this.logGroup,
		});
		this.handler.addEventSource(
			new SqsEventSource(this.queue, {
				batchSize: 10,
				reportBatchItemFailures: true,
				maxBatchingWindow: Duration.seconds(5),
			}),
		);
		this.rule = new events.Rule(this, 'AlertEventsRule', {
			eventBus: props.eventBus,
			eventPattern: { source: [EVENT_SOURCE], detailType: events.Match.prefix('monitoring.alert.') },
			// The relay puts the CloudEvent in `detail`; the queue gets the CloudEvent itself.
			targets: [new targets.SqsQueue(this.queue, { message: events.RuleTargetInput.fromEventPath('$.detail') })],
		});
	}
}
