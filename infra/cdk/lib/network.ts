import { Tags } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';

/**
 * Two public subnets and no NAT gateway (docs/adr/0016). A NAT gateway costs about 0.045 USD an hour plus data, more
 * than the three Fargate tasks together. The tasks get public addresses so they can pull from ECR and reach Cognito and
 * SSM; the Express-managed security groups only admit the load balancer. The database is reachable from the Lambda
 * functions, which run outside the VPC, so its security group is the one open door (see `Database`).
 */
export class Network extends Construct {
	readonly vpc: ec2.Vpc;

	constructor(scope: Construct, id: string) {
		super(scope, id);
		this.vpc = new ec2.Vpc(this, 'Vpc', {
			maxAzs: 2,
			natGateways: 0,
			subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 }],
			restrictDefaultSecurityGroup: true,
		});
		Tags.of(this.vpc).add('Name', 'teleward');
	}

	get publicSubnetIds(): string[] {
		return this.vpc.publicSubnets.map((subnet) => subnet.subnetId);
	}
}
