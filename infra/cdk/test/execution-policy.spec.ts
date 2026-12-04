import { Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { executionPolicies } from '../../../scripts/aws-oidc-policy.ts';
import { buildApp } from '../lib/teleward-app.ts';

// Review F11: the one permitted deploy must not be the test of the execution policy. CloudFormation acts with that
// policy, so every resource type the stacks declare needs the actions that create, change and delete it. The table
// below is the list of what CloudFormation calls per type (service authorization reference); a type missing from it
// fails the test, so a new resource cannot reach a deploy without someone naming its actions.
const ACTIONS: Record<string, string[]> = {
	'AWS::Cognito::UserPool': [
		'cognito-idp:CreateUserPool',
		'cognito-idp:UpdateUserPool',
		'cognito-idp:DeleteUserPool',
		'cognito-idp:DescribeUserPool',
		'cognito-idp:SetUserPoolMfaConfig',
		'cognito-idp:GetUserPoolMfaConfig',
		'cognito-idp:TagResource',
	],
	'AWS::Cognito::UserPoolClient': [
		'cognito-idp:CreateUserPoolClient',
		'cognito-idp:UpdateUserPoolClient',
		'cognito-idp:DeleteUserPoolClient',
		'cognito-idp:DescribeUserPoolClient',
	],
	'AWS::Cognito::UserPoolDomain': [
		'cognito-idp:CreateUserPoolDomain',
		'cognito-idp:DeleteUserPoolDomain',
		'cognito-idp:DescribeUserPoolDomain',
	],
	'AWS::Cognito::UserPoolGroup': [
		'cognito-idp:CreateGroup',
		'cognito-idp:UpdateGroup',
		'cognito-idp:DeleteGroup',
		'cognito-idp:GetGroup',
	],
	'AWS::Cognito::UserPoolResourceServer': [
		'cognito-idp:CreateResourceServer',
		'cognito-idp:UpdateResourceServer',
		'cognito-idp:DeleteResourceServer',
		'cognito-idp:DescribeResourceServer',
	],
	'AWS::EC2::VPC': [
		'ec2:CreateVpc',
		'ec2:DeleteVpc',
		'ec2:ModifyVpcAttribute',
		'ec2:DescribeVpcs',
		'ec2:DescribeVpcAttribute',
		'ec2:CreateTags',
	],
	'AWS::EC2::InternetGateway': [
		'ec2:CreateInternetGateway',
		'ec2:DeleteInternetGateway',
		'ec2:DescribeInternetGateways',
	],
	'AWS::EC2::VPCGatewayAttachment': ['ec2:AttachInternetGateway', 'ec2:DetachInternetGateway'],
	'AWS::EC2::Subnet': [
		'ec2:CreateSubnet',
		'ec2:DeleteSubnet',
		'ec2:ModifySubnetAttribute',
		'ec2:DescribeSubnets',
		'ec2:DescribeAvailabilityZones',
	],
	'AWS::EC2::RouteTable': ['ec2:CreateRouteTable', 'ec2:DeleteRouteTable', 'ec2:DescribeRouteTables'],
	'AWS::EC2::Route': ['ec2:CreateRoute', 'ec2:DeleteRoute'],
	'AWS::EC2::SubnetRouteTableAssociation': ['ec2:AssociateRouteTable', 'ec2:DisassociateRouteTable'],
	'AWS::EC2::SecurityGroup': [
		'ec2:CreateSecurityGroup',
		'ec2:DeleteSecurityGroup',
		'ec2:DescribeSecurityGroups',
		'ec2:AuthorizeSecurityGroupEgress',
		'ec2:RevokeSecurityGroupEgress',
	],
	'AWS::EC2::SecurityGroupIngress': [
		'ec2:AuthorizeSecurityGroupIngress',
		'ec2:RevokeSecurityGroupIngress',
		'ec2:DescribeSecurityGroupRules',
	],
	'AWS::EC2::SecurityGroupEgress': ['ec2:AuthorizeSecurityGroupEgress', 'ec2:RevokeSecurityGroupEgress'],
	'AWS::EC2::VPCEndpoint': [
		'ec2:CreateVpcEndpoint',
		'ec2:DeleteVpcEndpoints',
		'ec2:ModifyVpcEndpoint',
		'ec2:DescribeVpcEndpoints',
		'ec2:DescribeVpcEndpointServices',
		'ec2:DescribePrefixLists',
	],
	'AWS::ECR::Repository': [
		'ecr:CreateRepository',
		'ecr:DeleteRepository',
		'ecr:BatchDeleteImage',
		'ecr:ListImages',
		'ecr:DescribeRepositories',
		'ecr:PutLifecyclePolicy',
		'ecr:PutImageTagMutability',
		'ecr:PutImageScanningConfiguration',
		'ecr:TagResource',
	],
	'AWS::ECS::Cluster': ['ecs:CreateCluster', 'ecs:DeleteCluster', 'ecs:DescribeClusters', 'ecs:TagResource'],
	'AWS::ECS::ExpressGatewayService': [
		'ecs:CreateExpressGatewayService',
		'ecs:UpdateExpressGatewayService',
		'ecs:DeleteExpressGatewayService',
		'ecs:DescribeExpressGatewayService',
		'iam:PassRole',
		'iam:CreateServiceLinkedRole',
	],
	'AWS::ElasticLoadBalancingV2::ListenerRule': [
		'elasticloadbalancing:CreateRule',
		'elasticloadbalancing:DeleteRule',
		'elasticloadbalancing:ModifyRule',
		'elasticloadbalancing:DescribeRules',
		'elasticloadbalancing:DescribeListeners',
		'elasticloadbalancing:AddTags',
	],
	'AWS::Events::EventBus': [
		'events:CreateEventBus',
		'events:DeleteEventBus',
		'events:DescribeEventBus',
		'events:TagResource',
	],
	'AWS::Events::Rule': [
		'events:PutRule',
		'events:DeleteRule',
		'events:DescribeRule',
		'events:PutTargets',
		'events:RemoveTargets',
		'events:TagResource',
	],
	'AWS::IAM::Role': [
		'iam:CreateRole',
		'iam:DeleteRole',
		'iam:GetRole',
		'iam:TagRole',
		'iam:UpdateAssumeRolePolicy',
		'iam:AttachRolePolicy',
		'iam:DetachRolePolicy',
		'iam:PutRolePermissionsBoundary',
		'iam:ListAttachedRolePolicies',
	],
	'AWS::IAM::Policy': ['iam:PutRolePolicy', 'iam:DeleteRolePolicy', 'iam:GetRolePolicy'],
	'AWS::Lambda::Function': [
		'lambda:CreateFunction',
		'lambda:DeleteFunction',
		'lambda:GetFunction',
		'lambda:UpdateFunctionCode',
		'lambda:UpdateFunctionConfiguration',
		'lambda:TagResource',
		'lambda:ListTags',
		'lambda:GetLayerVersion',
		'iam:PassRole',
		'ec2:DescribeSubnets',
		'ec2:DescribeSecurityGroups',
		'ec2:DescribeVpcs',
	],
	'AWS::Lambda::Permission': ['lambda:AddPermission', 'lambda:RemovePermission'],
	'AWS::Lambda::EventSourceMapping': [
		'lambda:CreateEventSourceMapping',
		'lambda:UpdateEventSourceMapping',
		'lambda:DeleteEventSourceMapping',
		'lambda:GetEventSourceMapping',
	],
	'AWS::Logs::LogGroup': [
		'logs:CreateLogGroup',
		'logs:DeleteLogGroup',
		'logs:PutRetentionPolicy',
		'logs:DeleteRetentionPolicy',
		'logs:DescribeLogGroups',
		'logs:TagResource',
	],
	'AWS::RDS::DBInstance': [
		'rds:CreateDBInstance',
		'rds:DeleteDBInstance',
		'rds:ModifyDBInstance',
		'rds:DescribeDBInstances',
		'rds:AddTagsToResource',
		'kms:CreateGrant',
		'kms:DescribeKey',
		'ec2:DescribeAccountAttributes',
	],
	'AWS::RDS::DBSubnetGroup': [
		'rds:CreateDBSubnetGroup',
		'rds:DeleteDBSubnetGroup',
		'rds:ModifyDBSubnetGroup',
		'rds:DescribeDBSubnetGroups',
		'rds:AddTagsToResource',
	],
	'AWS::SQS::Queue': [
		'sqs:CreateQueue',
		'sqs:DeleteQueue',
		'sqs:GetQueueAttributes',
		'sqs:SetQueueAttributes',
		'sqs:GetQueueUrl',
		'sqs:TagQueue',
	],
	'AWS::SQS::QueuePolicy': ['sqs:SetQueueAttributes', 'sqs:GetQueueAttributes'],
	// A Lambda-backed custom resource: CloudFormation invokes the function it names.
	'Custom::VpcRestrictDefaultSG': ['lambda:InvokeFunction'],
};

function synthesizedTypes(): Map<string, Set<string>> {
	const app = buildApp(
		{ imageTag: '0123456789abcdef0123456789abcdef01234567' },
		{
			code: {
				functions: lambda.Code.fromInline('exports.handler = async () => ({})'),
				preToken: lambda.Code.fromInline('exports.handler = async (event) => event'),
			},
		},
	);
	const types = new Map<string, Set<string>>();
	for (const stack of app.node.children.filter((child) => 'templateOptions' in child)) {
		const template = Template.fromStack(stack as never).toJSON() as { Resources: Record<string, { Type: string }> };
		for (const resource of Object.values(template.Resources))
			types.set(resource.Type, (types.get(resource.Type) ?? new Set()).add(stack.node.id));
	}
	return types;
}

describe('the CDK execution policy against the synthesized templates', () => {
	const granted = new Set(
		executionPolicies('111111111111')
			.flatMap((policy) => policy.document.Statement)
			.filter((statement) => statement.Effect === 'Allow')
			.flatMap((statement) => statement.Action ?? []),
	);
	const types = synthesizedTypes();

	it('has a table entry for every resource type the stacks declare, so a new type cannot slip in unchecked', () => {
		const unknown = [...types.keys()].filter((type) => !(type in ACTIONS) && type !== 'AWS::CDK::Metadata');
		expect(unknown).toEqual([]);
	});

	it('grants every action CloudFormation needs for those types', () => {
		const missing = [...types.keys()].flatMap((type) =>
			(ACTIONS[type] ?? []).filter((action) => !granted.has(action)).map((action) => `${type}: ${action}`),
		);
		expect(missing).toEqual([]);
	});

	it('has no table entry that no template uses (a stale row hides what a type really needs)', () => {
		expect(Object.keys(ACTIONS).filter((type) => !types.has(type))).toEqual([]);
	});
});
