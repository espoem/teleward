import { Annotations, Duration, RemovalPolicy, SecretValue } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import { Construct } from 'constructs';

export const DATABASE_NAME = 'teleward';
export const DATABASE_USER = 'teleward';

export interface DatabaseProps {
	vpc: ec2.IVpc;
	/** SSM SecureString holding the master password. CloudFormation cannot create a SecureString, so the owner does (runbook). */
	passwordParameterName: string;
}

/**
 * RDS PostgreSQL 18.7 on `db.t4g.micro`, single-AZ, 20 GiB gp3 (the minimum). Deletion protection is off and the
 * deletion policy is Delete: the one snapshot comes from `scripts/aws-teardown.ts`, which names it, waits for it and only
 * then deletes the stack (a second, CloudFormation-made final snapshot would be untracked and billed). Deleting the
 * stack by hand takes no snapshot. The password is an `ssm-secure` dynamic reference, so there is no Secrets Manager secret.
 *
 * Public on purpose: the notifier Lambda runs outside the VPC (a VPC Lambda has no egress without NAT or interface
 * endpoints, and ADOT needs egress). TLS is forced by the engine default (`rds.force_ssl`), the password is 32+
 * random characters, and the database lives at most `MAX_TTL_HOURS` hours. docs/adr/0016 has the costed alternative.
 */
export class Database extends Construct {
	readonly instance: rds.DatabaseInstance;
	readonly securityGroup: ec2.SecurityGroup;

	constructor(scope: Construct, id: string, props: DatabaseProps) {
		super(scope, id);
		this.securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
			vpc: props.vpc,
			description: 'teleward PostgreSQL: 5432 from the tasks and the Lambda functions (TLS and password only)',
			allowAllOutbound: false,
		});
		this.securityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(5432), 'TLS-only PostgreSQL, see ADR 0016');
		this.instance = new rds.DatabaseInstance(this, 'Instance', {
			engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.of('18.7', '18') }),
			instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
			vpc: props.vpc,
			vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
			publiclyAccessible: true,
			securityGroups: [this.securityGroup],
			multiAz: false,
			allocatedStorage: 20,
			storageType: rds.StorageType.GP3,
			storageEncrypted: true,
			databaseName: DATABASE_NAME,
			credentials: rds.Credentials.fromPassword(DATABASE_USER, SecretValue.ssmSecure(props.passwordParameterName)),
			deletionProtection: false,
			removalPolicy: RemovalPolicy.DESTROY,
			deleteAutomatedBackups: true,
			// No point-in-time recovery for a demo that lives hours; the teardown snapshot is the backup.
			backupRetention: Duration.days(0),
			autoMinorVersionUpgrade: false,
			enablePerformanceInsights: false,
			cloudwatchLogsExports: [],
		});
		const notes = Annotations.of(this);
		notes.acknowledgeWarning(
			'CloudFormation-Validate::E9006',
			'The bundled CloudFormation schema of aws-cdk-lib 2.278 lists PostgreSQL up to 18.6; RDS in eu-north-1 offers 18.7 (owner decision 2026-11-28). The runbook pre-flight checks it with describe-db-engine-versions.',
		);
		notes.acknowledgeWarning(
			'CloudFormation-Validate::W2508',
			'The Lambda functions run outside the VPC; TLS and a 32+ character password protect the port (ADR 0016).',
		);
		notes.acknowledgeWarning(
			'CloudFormation-Validate::W9011',
			'Public on purpose, see the class comment and ADR 0016.',
		);
	}
}
