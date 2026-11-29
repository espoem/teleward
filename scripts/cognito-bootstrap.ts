// Idempotent Cognito bootstrap for the local floci stack: `pnpm identity:bootstrap`.
// Creates the user pool, groups, SMART on FHIR resource server, SPA app client, a pre-token-generation Lambda
// that maps groups to SMART scopes, and one seeded user per role (clinicians enrolled with TOTP). It writes the
// git-excluded `.env.local` at the repository root. See docs/adr/0003-identity-and-token-handling.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import * as cognito from '@aws-sdk/client-cognito-identity-provider';
import * as lambda from '@aws-sdk/client-lambda';
import { strToU8, zipSync } from 'fflate';
import * as otpauth from 'otpauth';
import * as z from 'zod/mini';

const Env = z.object({
	AWS_ENDPOINT_URL: z.prefault(z.url(), 'http://localhost:4566'),
	AWS_DEFAULT_REGION: z.prefault(z.string(), 'eu-north-1'),
	WEB_ORIGIN: z.prefault(z.url(), 'http://localhost:5173'),
	// Local development only: the floci stack is not reachable from outside the machine.
	TELEWARD_LOCAL_PASSWORD: z.prefault(z.string().check(z.minLength(8)), 'TelewardLocal1!'),
});
const env = z.parse(Env, process.env);

const POOL_NAME = 'teleward-local';
const CLIENT_NAME = 'teleward-spa';
const RESOURCE_SERVER = 'teleward';
const LAMBDA_NAME = 'teleward-pre-token';
const ENV_FILE = new URL('../.env.local', import.meta.url);

const SMART_SCOPES = ['patient/*.read', 'user/*.read', 'launch', 'openid', 'fhirUser'] as const;
const ROLES = ['doctor', 'nurse', 'patient'] as const;
type Role = (typeof ROLES)[number];
const REQUIRES_MFA: Record<Role, boolean> = { doctor: true, nurse: true, patient: false };
// Scopes in the access token per group. Clinicians read across patients (user/*), a patient reads only
// their own record (patient/*). Cognito cannot grant scopes per group, so a Lambda trigger does it.
const SCOPES_BY_ROLE: Record<Role, string> = {
	doctor: 'openid email user/*.read launch fhirUser',
	nurse: 'openid email user/*.read launch fhirUser',
	patient: 'openid email patient/*.read launch fhirUser',
};

const credentials = { accessKeyId: 'test', secretAccessKey: 'test' };
const clientConfig = { region: env.AWS_DEFAULT_REGION, endpoint: env.AWS_ENDPOINT_URL, credentials };
const idp = new cognito.CognitoIdentityProviderClient(clientConfig);
const fn = new lambda.LambdaClient(clientConfig);

const has = (error: unknown, name: string) => error instanceof Error && error.name === name;

async function ignoring<T>(names: string | string[], run: () => Promise<T>): Promise<T | undefined> {
	try {
		return await run();
	} catch (error) {
		if ([names].flat().some((name) => has(error, name))) return undefined;
		throw error;
	}
}

const required = <T>(value: T | undefined, what: string): T => {
	if (value === undefined) throw new Error(`Cognito returned no ${what}`);
	return value;
};

async function ensurePool(): Promise<string> {
	const pools = await idp.send(new cognito.ListUserPoolsCommand({ MaxResults: 60 }));
	const existing = pools.UserPools?.find((pool) => pool.Name === POOL_NAME)?.Id;
	if (existing) return existing;
	const created = await idp.send(
		new cognito.CreateUserPoolCommand({
			PoolName: POOL_NAME,
			UsernameAttributes: ['email'],
			AutoVerifiedAttributes: ['email'],
			MfaConfiguration: 'OPTIONAL',
			Policies: {
				PasswordPolicy: {
					MinimumLength: 8,
					RequireUppercase: true,
					RequireLowercase: true,
					RequireNumbers: true,
					RequireSymbols: true,
				},
			},
		}),
	);
	return required(created.UserPool?.Id, 'user pool id');
}

/** The Lambda that writes the SMART scopes into the token, as a zipped CommonJS handler. */
function preTokenGenerationZip(): Uint8Array {
	const source = `const scopes = ${JSON.stringify(SCOPES_BY_ROLE)};
exports.handler = async (event) => {
	const groups = event.request?.groupConfiguration?.groupsToOverride ?? [];
	const role = ['doctor', 'nurse', 'patient'].find((name) => groups.includes(name));
	if (role) event.response = { claimsOverrideDetails: { claimsToAddOrOverride: { scope: scopes[role] } } };
	return event;
};
`;
	return zipSync({ 'index.js': strToU8(source) });
}

async function ensurePreTokenLambda(poolId: string): Promise<string> {
	const zip = preTokenGenerationZip();
	const existing = await ignoring('ResourceNotFoundException', () =>
		fn.send(new lambda.GetFunctionCommand({ FunctionName: LAMBDA_NAME })),
	);
	let arn: string | undefined;
	if (existing) {
		arn = (await fn.send(new lambda.UpdateFunctionCodeCommand({ FunctionName: LAMBDA_NAME, ZipFile: zip })))
			.FunctionArn;
	} else {
		arn = (
			await fn.send(
				new lambda.CreateFunctionCommand({
					FunctionName: LAMBDA_NAME,
					Runtime: 'nodejs24.x',
					Handler: 'index.handler',
					Role: 'arn:aws:iam::000000000000:role/teleward-lambda',
					Code: { ZipFile: zip },
				}),
			)
		).FunctionArn;
	}
	await ignoring('ResourceConflictException', () =>
		fn.send(
			new lambda.AddPermissionCommand({
				FunctionName: LAMBDA_NAME,
				StatementId: 'cognito-invoke',
				Action: 'lambda:InvokeFunction',
				Principal: 'cognito-idp.amazonaws.com',
				SourceArn: `arn:aws:cognito-idp:${env.AWS_DEFAULT_REGION}:000000000000:userpool/${poolId}`,
			}),
		),
	);
	return required(arn, 'function arn');
}

/** Sets the pool's trigger. UpdateUserPool replaces unspecified settings on real Cognito, so it restates them. */
async function setPreTokenTrigger(poolId: string, preTokenArn: string | undefined): Promise<void> {
	await idp.send(
		new cognito.UpdateUserPoolCommand({
			UserPoolId: poolId,
			MfaConfiguration: 'OPTIONAL',
			AutoVerifiedAttributes: ['email'],
			LambdaConfig: preTokenArn ? { PreTokenGeneration: preTokenArn } : {},
		}),
	);
}

async function configurePool(poolId: string): Promise<void> {
	// Cognito MFA is per pool, not per group: OPTIONAL plus a TOTP device and preference on each clinician.
	await idp.send(
		new cognito.SetUserPoolMfaConfigCommand({
			UserPoolId: poolId,
			MfaConfiguration: 'OPTIONAL',
			SoftwareTokenMfaConfiguration: { Enabled: true },
		}),
	);
	for (const GroupName of ROLES) {
		await ignoring('GroupExistsException', () =>
			idp.send(new cognito.CreateGroupCommand({ UserPoolId: poolId, GroupName })),
		);
	}
	const resourceServer = { UserPoolId: poolId, Identifier: RESOURCE_SERVER, Name: 'teleward SMART on FHIR' };
	const scopes = SMART_SCOPES.map((ScopeName) => ({ ScopeName, ScopeDescription: `SMART on FHIR scope ${ScopeName}` }));
	const existing = await ignoring('ResourceNotFoundException', () =>
		idp.send(new cognito.DescribeResourceServerCommand({ UserPoolId: poolId, Identifier: RESOURCE_SERVER })),
	);
	await idp.send(
		existing
			? new cognito.UpdateResourceServerCommand({ ...resourceServer, Scopes: scopes })
			: new cognito.CreateResourceServerCommand({ ...resourceServer, Scopes: scopes }),
	);
}

async function ensureAppClient(poolId: string): Promise<string> {
	const settings = {
		UserPoolId: poolId,
		ClientName: CLIENT_NAME,
		// Public client: no secret. Admin password auth is for bootstrap and tests only; it needs IAM credentials.
		ExplicitAuthFlows: ['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
		AllowedOAuthFlows: ['code'],
		AllowedOAuthFlowsUserPoolClient: true,
		AllowedOAuthScopes: ['openid', 'email', ...SMART_SCOPES.map((scope) => `${RESOURCE_SERVER}/${scope}`)],
		CallbackURLs: [`${env.WEB_ORIGIN}/auth/callback`],
		LogoutURLs: [`${env.WEB_ORIGIN}/`],
		SupportedIdentityProviders: ['COGNITO'],
	} satisfies cognito.CreateUserPoolClientCommandInput;
	const clients = await idp.send(new cognito.ListUserPoolClientsCommand({ UserPoolId: poolId, MaxResults: 60 }));
	const existing = clients.UserPoolClients?.find((client) => client.ClientName === CLIENT_NAME)?.ClientId;
	if (existing) {
		await idp.send(new cognito.UpdateUserPoolClientCommand({ ...settings, ClientId: existing }));
		return existing;
	}
	const created = await idp.send(new cognito.CreateUserPoolClientCommand({ ...settings, GenerateSecret: false }));
	return required(created.UserPoolClient?.ClientId, 'app client id');
}

interface SeededUser {
	email: string;
	totpSecret: string | undefined;
}

/** Secrets of a previous run, so an enrolled TOTP device survives a rerun. */
function previousTotpSecrets(): Record<string, string | undefined> {
	try {
		return parseEnv(readFileSync(ENV_FILE, 'utf8'));
	} catch {
		return {};
	}
}

async function enrollTotp(poolId: string, clientId: string, email: string): Promise<string> {
	const signedIn = await idp.send(
		new cognito.AdminInitiateAuthCommand({
			UserPoolId: poolId,
			ClientId: clientId,
			AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
			AuthParameters: { USERNAME: email, PASSWORD: env.TELEWARD_LOCAL_PASSWORD },
		}),
	);
	const AccessToken = required(signedIn.AuthenticationResult?.AccessToken, 'access token for TOTP enrollment');
	const secret = required(
		(await idp.send(new cognito.AssociateSoftwareTokenCommand({ AccessToken }))).SecretCode,
		'TOTP secret',
	);
	const UserCode = new otpauth.TOTP({ secret: otpauth.Secret.fromBase32(secret) }).generate();
	await idp.send(
		new cognito.VerifySoftwareTokenCommand({ AccessToken, UserCode, FriendlyDeviceName: 'teleward-local' }),
	);
	await idp.send(
		new cognito.AdminSetUserMFAPreferenceCommand({
			UserPoolId: poolId,
			Username: email,
			SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
		}),
	);
	return secret;
}

async function seedUser(
	poolId: string,
	clientId: string,
	role: Role,
	previous: Record<string, string | undefined>,
): Promise<SeededUser> {
	const email = `${role}@teleward.local`;
	await ignoring(['UsernameExistsException', 'AliasExistsException'], () =>
		idp.send(
			new cognito.AdminCreateUserCommand({
				UserPoolId: poolId,
				Username: email,
				MessageAction: 'SUPPRESS',
				UserAttributes: [
					{ Name: 'email', Value: email },
					{ Name: 'email_verified', Value: 'true' },
				],
			}),
		),
	);
	await idp.send(
		new cognito.AdminSetUserPasswordCommand({
			UserPoolId: poolId,
			Username: email,
			Password: env.TELEWARD_LOCAL_PASSWORD,
			Permanent: true,
		}),
	);
	await idp.send(new cognito.AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: email, GroupName: role }));
	if (!REQUIRES_MFA[role]) return { email, totpSecret: undefined };

	const user = await idp.send(new cognito.AdminGetUserCommand({ UserPoolId: poolId, Username: email }));
	const kept = previous[`E2E_${role.toUpperCase()}_TOTP_SECRET`];
	if (kept && user.UserMFASettingList?.includes('SOFTWARE_TOKEN_MFA')) return { email, totpSecret: kept };
	if (user.UserMFASettingList?.includes('SOFTWARE_TOKEN_MFA')) {
		// Enrolled by a run whose secret is gone: switch the device off so it can be enrolled again.
		await idp.send(
			new cognito.AdminSetUserMFAPreferenceCommand({
				UserPoolId: poolId,
				Username: email,
				SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
			}),
		);
	}
	return { email, totpSecret: await enrollTotp(poolId, clientId, email) };
}

function renderEnv(poolId: string, clientId: string, users: Record<Role, SeededUser>): string {
	const base = env.AWS_ENDPOINT_URL.replace(/\/$/, '');
	const issuer = `${base}/${poolId}`;
	const oauthBase = `${base}/cognito-idp`;
	const lines = [
		'# Generated by scripts/cognito-bootstrap.ts for local development. Git-ignored; holds local-only credentials.',
		`AWS_ENDPOINT_URL=${env.AWS_ENDPOINT_URL}`,
		`AWS_DEFAULT_REGION=${env.AWS_DEFAULT_REGION}`,
		`COGNITO_USER_POOL_ID=${poolId}`,
		`COGNITO_ISSUER=${issuer}`,
		`COGNITO_CLIENT_ID=${clientId}`,
		`VITE_COGNITO_ISSUER=${issuer}`,
		`VITE_COGNITO_CLIENT_ID=${clientId}`,
		`VITE_COGNITO_AUTHORIZATION_ENDPOINT=${oauthBase}/oauth2/authorize`,
		`VITE_COGNITO_TOKEN_ENDPOINT=${oauthBase}/oauth2/token`,
		`VITE_COGNITO_LOGOUT_ENDPOINT=${oauthBase}/logout`,
	];
	for (const role of ROLES) {
		const prefix = `E2E_${role.toUpperCase()}`;
		lines.push(`${prefix}_EMAIL=${users[role].email}`, `${prefix}_PASSWORD=${env.TELEWARD_LOCAL_PASSWORD}`);
		if (users[role].totpSecret) lines.push(`${prefix}_TOTP_SECRET=${users[role].totpSecret}`);
	}
	return `${lines.join('\n')}\n`;
}

const previous = previousTotpSecrets();
const poolId = await ensurePool();
const preTokenArn = await ensurePreTokenLambda(poolId);
// The trigger replaces the token scope, which drops the `aws.cognito.signin.user.admin` scope that TOTP
// enrollment needs. Detach it while users are seeded, then attach it.
await setPreTokenTrigger(poolId, undefined);
await configurePool(poolId);
const clientId = await ensureAppClient(poolId);
const users = {} as Record<Role, SeededUser>;
for (const role of ROLES) users[role] = await seedUser(poolId, clientId, role, previous);
await setPreTokenTrigger(poolId, preTokenArn);
writeFileSync(ENV_FILE, renderEnv(poolId, clientId, users), { mode: 0o600 });
console.log(`Cognito bootstrap complete: pool ${poolId}, client ${clientId}. Wrote .env.local.`);
