import { Stack, type StackProps } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';

export interface GuardrailsStackProps extends StackProps {
	/** The monthly limit of the account's teleward spend, in US dollars. */
	budgetUsd: number;
}

/**
 * The cost guardrail that outlives every deployment: one monthly budget over the resources tagged `project=teleward`
 * and an SNS topic that receives its alarms. It carries no `expires-at` tag, so the nightly teardown never selects it
 * and `scripts/aws-teardown.ts` refuses its name. There is no e-mail subscription (the alarm is email-free): the budget
 * state is visible in the Billing console and through `aws budgets describe-budget`, and anything may subscribe to the
 * topic later. Deployed once by the owner (docs/runbooks/production.md), not by the deploy workflow.
 */
export class GuardrailsStack extends Stack {
	readonly topic: sns.Topic;

	constructor(scope: Construct, id: string, props: GuardrailsStackProps) {
		super(scope, id, props);
		this.topic = new sns.Topic(this, 'BudgetAlarms', { topicName: 'teleward-budget-alarms', enforceSSL: true });
		this.topic.addToResourcePolicy(
			new iam.PolicyStatement({
				sid: 'BudgetsMayPublish',
				principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
				actions: ['sns:Publish'],
				resources: [this.topic.topicArn],
				conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
			}),
		);
		const notification = (
			type: 'ACTUAL' | 'FORECASTED',
			threshold: number,
		): budgets.CfnBudget.NotificationWithSubscribersProperty => ({
			notification: {
				notificationType: type,
				comparisonOperator: 'GREATER_THAN',
				thresholdType: 'PERCENTAGE',
				threshold,
			},
			subscribers: [{ subscriptionType: 'SNS', address: this.topic.topicArn }],
		});
		new budgets.CfnBudget(this, 'MonthlyBudget', {
			budget: {
				budgetName: 'teleward-monthly',
				budgetType: 'COST',
				timeUnit: 'MONTHLY',
				budgetLimit: { amount: props.budgetUsd, unit: 'USD' },
				costFilters: { TagKeyValue: ['user:project$teleward'] },
			},
			notificationsWithSubscribers: [
				notification('ACTUAL', 50),
				notification('ACTUAL', 80),
				notification('FORECASTED', 100),
			],
		});
	}
}
