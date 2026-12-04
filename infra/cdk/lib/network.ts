import { Tags } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';

/** Where the Lambda functions that need the database run, and the groups that let them reach it and AWS (ADR 0016). */
export interface FunctionNetwork {
	vpc: ec2.IVpc;
	vpcSubnets: ec2.SubnetSelection;
	securityGroups: ec2.ISecurityGroup[];
}

/**
 * Two public subnets for the load balancer and the Fargate tasks, two isolated subnets for the database and the Lambda
 * functions that use it, and no NAT gateway (docs/adr/0016). A NAT gateway costs 0.045 USD an hour plus data, more
 * than the three Fargate tasks together. The tasks get public addresses so they can pull from ECR and reach Cognito
 * and SSM; the Express-managed security groups only admit the load balancer. An isolated subnet has no route to the
 * internet at all, which is why the database cannot be reached from outside, and why the VPC Lambda functions get two
 * interface endpoints (SSM for the database password, X-Ray for ADOT) in one availability zone instead of a NAT.
 */
export class Network extends Construct {
	readonly vpc: ec2.Vpc;
	/** The one subnet the Lambda functions and the two interface endpoints share, so the endpoints bill for one zone. */
	readonly functionSubnet: ec2.ISubnet;
	readonly functionSecurityGroup: ec2.SecurityGroup;
	/** Added to every Express service: the database admits it on 5432. */
	readonly taskSecurityGroup: ec2.SecurityGroup;

	constructor(scope: Construct, id: string) {
		super(scope, id);
		this.vpc = new ec2.Vpc(this, 'Vpc', {
			maxAzs: 2,
			natGateways: 0,
			subnetConfiguration: [
				{ name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
				{ name: 'isolated', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
			],
			restrictDefaultSecurityGroup: true,
		});
		Tags.of(this.vpc).add('Name', 'teleward');
		const [functionSubnet] = this.vpc.isolatedSubnets;
		if (!functionSubnet) throw new Error('The VPC has no isolated subnet');
		this.functionSubnet = functionSubnet;

		this.taskSecurityGroup = new ec2.SecurityGroup(this, 'TaskSecurityGroup', {
			vpc: this.vpc,
			description: 'teleward Express tasks: outbound only; the database admits this group on 5432',
		});
		this.functionSecurityGroup = new ec2.SecurityGroup(this, 'FunctionSecurityGroup', {
			vpc: this.vpc,
			description: 'teleward VPC Lambda functions: outbound to the database and the two endpoints only',
			allowAllOutbound: false,
		});
		const endpointSecurityGroup = new ec2.SecurityGroup(this, 'EndpointSecurityGroup', {
			vpc: this.vpc,
			description: 'teleward interface endpoints: 443 from the VPC Lambda functions',
			allowAllOutbound: false,
		});
		endpointSecurityGroup.addIngressRule(this.functionSecurityGroup, ec2.Port.tcp(443), 'Lambda to the endpoints');
		this.functionSecurityGroup.addEgressRule(endpointSecurityGroup, ec2.Port.tcp(443), 'the two endpoints');
		for (const [name, service] of [
			['Ssm', ec2.InterfaceVpcEndpointAwsService.SSM],
			['Xray', ec2.InterfaceVpcEndpointAwsService.XRAY],
		] as const) {
			this.vpc.addInterfaceEndpoint(`${name}Endpoint`, {
				service,
				subnets: { subnets: [this.functionSubnet] },
				securityGroups: [endpointSecurityGroup],
				privateDnsEnabled: true,
			});
		}
	}

	get publicSubnetIds(): string[] {
		return this.vpc.publicSubnets.map((subnet) => subnet.subnetId);
	}

	/** Passed to a `lambda.Function` that reads the database. */
	get functionNetwork(): FunctionNetwork {
		return {
			vpc: this.vpc,
			vpcSubnets: { subnets: [this.functionSubnet] },
			securityGroups: [this.functionSecurityGroup],
		};
	}
}
