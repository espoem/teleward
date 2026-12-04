import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import {
	cognitoScopeName,
	DEFAULT_RESOURCE_SERVER,
	requestableScope,
	ROLES,
	SMART_SCOPES,
} from '../../../packages/domain/src/identity/scopes.ts';

/** The Station group the demo clinicians belong to; keep in step with STATION_GROUP in scripts/cognito-bootstrap.ts. */
export const STATION_GROUP = 'station-icu-1';
export const SPA_CLIENT_NAME = 'teleward-spa';
/** Admin password auth for the bootstrap's TOTP enrolment and the deploy smoke. It has no OAuth flow. */
export const TEST_CLIENT_NAME = 'teleward-test';

export interface IdentityProps {
	/** The pre-token-generation handler (scripts/pre-token-generation.ts as `index.handler`, with `scopes.mjs`). */
	preTokenCode: lambda.Code;
	/** Hosted-UI domain prefix; unique per region, so the stack builds it from the account id. */
	domainPrefix: string;
	poolName: string;
	/** Where the web app is served; the SPA client's callback and logout URLs point at it. */
	webOrigin: string;
}

/**
 * The user pool the api and media-gateway verify tokens against (docs/adr/0003, docs/adr/0016). CDK owns the
 * infrastructure: Essentials tier (the V2 trigger needs it), TOTP for clinicians, the groups, the resource server and
 * the classic hosted login (the e2e scrapes it). `pnpm identity:bootstrap` with ALLOW_REMOTE_COGNITO=1 then seeds
 * users and enrols TOTP.
 */
export class Identity extends Construct {
	readonly userPool: cognito.UserPool;
	readonly spaClient: cognito.UserPoolClient;
	readonly testClient: cognito.UserPoolClient;
	readonly domain: cognito.UserPoolDomain;
	readonly preTokenFunction: lambda.Function;

	constructor(scope: Construct, id: string, props: IdentityProps) {
		super(scope, id);
		this.preTokenFunction = new lambda.Function(this, 'PreTokenGeneration', {
			runtime: lambda.Runtime.NODEJS_24_X,
			handler: 'index.handler',
			code: props.preTokenCode,
			timeout: Duration.seconds(5),
			memorySize: 128,
			logGroup: new logs.LogGroup(this, 'PreTokenLogs', {
				logGroupName: `/teleward/${Stack.of(this).stackName}/pre-token-generation`,
				retention: logs.RetentionDays.ONE_DAY,
				removalPolicy: RemovalPolicy.DESTROY,
			}),
		});
		this.userPool = new cognito.UserPool(this, 'UserPool', {
			userPoolName: props.poolName,
			featurePlan: cognito.FeaturePlan.ESSENTIALS,
			signInAliases: { email: true },
			autoVerify: { email: true },
			selfSignUpEnabled: false,
			// Cognito has no per-group MFA, so a pool-wide REQUIRED is the only setting under which a clinician cannot sign in
			// with a password alone. Every seeded user, patients included, is enrolled by the bootstrap (ADR 0003, 0016).
			mfa: cognito.Mfa.REQUIRED,
			mfaSecondFactor: { otp: true, sms: false },
			passwordPolicy: {
				minLength: 8,
				requireUppercase: true,
				requireLowercase: true,
				requireDigits: true,
				requireSymbols: true,
			},
			accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
			deletionProtection: false,
			removalPolicy: RemovalPolicy.DESTROY,
		});
		// V2_0: the V1 event cannot change the access token's scopes.
		this.userPool.addTrigger(
			cognito.UserPoolOperation.PRE_TOKEN_GENERATION_CONFIG,
			this.preTokenFunction,
			cognito.LambdaVersion.V2_0,
		);
		for (const groupName of [...ROLES, STATION_GROUP]) {
			new cognito.CfnUserPoolGroup(this, `Group-${groupName}`, { userPoolId: this.userPool.userPoolId, groupName });
		}
		const scopes = [...SMART_SCOPES, 'openid'].map(
			(smart) =>
				new cognito.ResourceServerScope({
					scopeName: cognitoScopeName(smart),
					scopeDescription: `SMART on FHIR scope ${smart}`,
				}),
		);
		const resourceServer = this.userPool.addResourceServer('ResourceServer', {
			identifier: DEFAULT_RESOURCE_SERVER,
			userPoolResourceServerName: 'teleward SMART on FHIR',
			scopes,
		});
		this.domain = this.userPool.addDomain('Domain', {
			cognitoDomain: { domainPrefix: props.domainPrefix },
			managedLoginVersion: cognito.ManagedLoginVersion.CLASSIC_HOSTED_UI,
		});
		this.spaClient = this.userPool.addClient('SpaClient', {
			userPoolClientName: SPA_CLIENT_NAME,
			generateSecret: false,
			authFlows: {},
			preventUserExistenceErrors: true,
			enableTokenRevocation: true,
			supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
			oAuth: {
				flows: { authorizationCodeGrant: true },
				scopes: [
					cognito.OAuthScope.OPENID,
					cognito.OAuthScope.EMAIL,
					...SMART_SCOPES.map((smart) => cognito.OAuthScope.custom(requestableScope(smart, DEFAULT_RESOURCE_SERVER))),
				],
				callbackUrls: [`${props.webOrigin}/auth/callback`],
				logoutUrls: [`${props.webOrigin}/`],
			},
		});
		// With no flows listed CloudFormation enables SRP and custom auth too; the browser client needs only the code flow.
		(this.spaClient.node.defaultChild as cognito.CfnUserPoolClient).explicitAuthFlows = ['ALLOW_REFRESH_TOKEN_AUTH'];
		this.spaClient.node.addDependency(resourceServer);
		this.testClient = this.userPool.addClient('TestClient', {
			userPoolClientName: TEST_CLIENT_NAME,
			generateSecret: false,
			authFlows: { adminUserPassword: true },
			disableOAuth: true,
			preventUserExistenceErrors: true,
		});
	}

	/** The issuer the api verifies: real Cognito's token issuer. */
	issuer(region: string): string {
		return `https://cognito-idp.${region}.amazonaws.com/${this.userPool.userPoolId}`;
	}
}
