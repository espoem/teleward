// Idempotent Cognito bootstrap for the local floci stack: `pnpm identity:bootstrap`.
// Creates the user pool, groups, SMART on FHIR resource server, SPA app client, a pre-token-generation Lambda
// that maps groups to SMART scopes, and one seeded user per role (clinicians enrolled with TOTP). It writes the
// git-excluded `.env.local` at the repository root. See docs/adr/0003-identity-and-token-handling.md.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { parseEnv } from 'node:util';
import * as cognito from '@aws-sdk/client-cognito-identity-provider';
import * as lambda from '@aws-sdk/client-lambda';
import { strToU8, zipSync } from 'fflate';
import * as otpauth from 'otpauth';
import * as z from 'zod/mini';
import { assertLocalEndpoint } from './endpoint-guard.ts';
import { writePrivateFile } from './private-file.ts';
import { acquireLock } from './run-lock.ts';
import { hasPreTokenTrigger, poolUpdateInput } from './user-pool-update.ts';
import {
	DEFAULT_RESOURCE_SERVER as RESOURCE_SERVER,
	ROLES,
	SMART_SCOPES,
	type Role,
} from '../packages/domain/src/identity/scopes.ts';

const Env = z.object({
	AWS_ENDPOINT_URL: z.prefault(z.url(), 'http://localhost:4566'),
	AWS_DEFAULT_REGION: z.prefault(z.string(), 'eu-north-1'),
	WEB_ORIGIN: z.prefault(z.url(), 'http://localhost:5173'),
	// Local development only: the floci stack is not reachable from outside the machine.
	ALLOW_REMOTE_COGNITO: z.optional(z.string()),
	TELEWARD_LOCAL_PASSWORD: z.prefault(z.string().check(z.minLength(8)), 'TelewardLocal1!'),
});
const env = z.parse(Env, process.env);
const remote = env.ALLOW_REMOTE_COGNITO === '1';
assertLocalEndpoint(env.AWS_ENDPOINT_URL, remote);

const POOL_NAME = 'teleward-local';
const SPA_CLIENT_NAME = 'teleward-spa';
// Test-only client for admin password auth (bootstrap TOTP enrollment, e2e MFA checks). It has no OAuth flows.
const TEST_CLIENT_NAME = 'teleward-test';
const LAMBDA_NAME = 'teleward-pre-token';
// Station membership is a Cognito group named `station-<slug>`, carried in the access token's `cognito:groups`
// claim. The local clinicians belong to the one demo Station of the dashboard; the patient belongs to none.
const STATION_GROUP = 'station-icu-1';
const ENV_FILE = new URL('../.env.local', import.meta.url);
// One run at a time: two runs would each create a pool and leave `.env.local` pointing at one of them.
const LOCK_FILE = new URL('../.env.local.lock', import.meta.url);

const REQUIRES_MFA: Record<Role, boolean> = { doctor: true, nurse: true, patient: false };

// floci takes any credentials. A remote endpoint gets the real ones from the default provider chain.
const clientConfig = {
	region: env.AWS_DEFAULT_REGION,
	endpoint: env.AWS_ENDPOINT_URL,
	...(remote ? {} : { credentials: { accessKeyId: 'test', secretAccessKey: 'test' } }),
};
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

const stripTypes = (url: string) => stripTypeScriptTypes(readFileSync(new URL(url, import.meta.url), 'utf8'));

/** The Lambda: scripts/pre-token-generation.ts and the shared scopes module, types stripped, as ES modules. */
function preTokenGenerationZip(): Uint8Array {
	const handler = stripTypes('./pre-token-generation.ts').replace(
		/'\.\.\/packages\/domain\/src\/identity\/scopes\.ts'/,
		"'./scopes.mjs'",
	);
	return zipSync({
		'index.mjs': strToU8(handler),
		'scopes.mjs': strToU8(stripTypes('../packages/domain/src/identity/scopes.ts')),
	});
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

/** Attaches the trigger, reads it back, and retries once. A pool without it would issue unfiltered scopes. */
async function attachPreTokenTrigger(poolId: string, preTokenArn: string): Promise<void> {
	for (const attempt of [1, 2]) {
		try {
			await setPreTokenTrigger(poolId, preTokenArn);
			const { UserPool } = await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }));
			if (UserPool?.LambdaConfig?.PreTokenGeneration === preTokenArn) return;
		} catch (error) {
			if (attempt === 2) console.error('Attaching the pre-token trigger failed:', error);
		}
	}
	console.error(
		`FATAL: pool ${poolId} has no pre-token-generation trigger and would issue unfiltered scopes. Rerun the bootstrap.`,
	);
	process.exit(1);
}

/**
 * First step of every run on an existing pool: a run that was killed while the trigger was detached (SIGKILL cannot
 * be caught) leaves a pool that issues unfiltered scopes. Find that and attach the trigger before anything else.
 */
async function repairMissingTrigger(poolId: string, preTokenArn: string): Promise<void> {
	const { UserPool } = await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }));
	if (hasPreTokenTrigger(required(UserPool, 'user pool'), preTokenArn)) return;
	console.warn(
		`Pool ${poolId} has no pre-token-generation trigger (an earlier run stopped while it was detached, or the pool is new). Attaching it first.`,
	);
	await attachPreTokenTrigger(poolId, preTokenArn);
}

/**
 * Sets the pool's trigger. UpdateUserPool resets unspecified settings on real Cognito, so the call restates the
 * pool as DescribeUserPool returns it (see user-pool-update.ts).
 */
async function setPreTokenTrigger(poolId: string, preTokenArn: string | undefined): Promise<void> {
	const { UserPool } = await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }));
	await idp.send(
		new cognito.UpdateUserPoolCommand(poolUpdateInput(poolId, required(UserPool, 'user pool'), preTokenArn)),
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
	await ignoring('GroupExistsException', () =>
		idp.send(new cognito.CreateGroupCommand({ UserPoolId: poolId, GroupName: STATION_GROUP })),
	);
	const resourceServer = { UserPoolId: poolId, Identifier: RESOURCE_SERVER, Name: 'teleward SMART on FHIR' };
	const scopes = [...SMART_SCOPES, 'openid'].map((ScopeName) => ({
		ScopeName,
		ScopeDescription: `SMART on FHIR scope ${ScopeName}`,
	}));
	const existing = await ignoring('ResourceNotFoundException', () =>
		idp.send(new cognito.DescribeResourceServerCommand({ UserPoolId: poolId, Identifier: RESOURCE_SERVER })),
	);
	await idp.send(
		existing
			? new cognito.UpdateResourceServerCommand({ ...resourceServer, Scopes: scopes })
			: new cognito.CreateResourceServerCommand({ ...resourceServer, Scopes: scopes }),
	);
}

async function ensureAppClient(
	poolId: string,
	ClientName: string,
	settings: Omit<cognito.CreateUserPoolClientCommandInput, 'UserPoolId' | 'ClientName'>,
): Promise<string> {
	const input = { UserPoolId: poolId, ClientName, ...settings };
	const clients = await idp.send(new cognito.ListUserPoolClientsCommand({ UserPoolId: poolId, MaxResults: 60 }));
	const existing = clients.UserPoolClients?.find((client) => client.ClientName === ClientName)?.ClientId;
	if (existing) {
		await idp.send(new cognito.UpdateUserPoolClientCommand({ ...input, ClientId: existing }));
		return existing;
	}
	const created = await idp.send(new cognito.CreateUserPoolClientCommand({ ...input, GenerateSecret: false }));
	return required(created.UserPoolClient?.ClientId, 'app client id');
}

/** The public SPA client: authorization-code flow with PKCE only, no password flow. */
const ensureSpaClient = (poolId: string) =>
	ensureAppClient(poolId, SPA_CLIENT_NAME, {
		ExplicitAuthFlows: ['ALLOW_REFRESH_TOKEN_AUTH'],
		AllowedOAuthFlows: ['code'],
		AllowedOAuthFlowsUserPoolClient: true,
		AllowedOAuthScopes: ['openid', 'email', ...SMART_SCOPES.map((scope) => `${RESOURCE_SERVER}/${scope}`)],
		CallbackURLs: [`${env.WEB_ORIGIN}/auth/callback`],
		LogoutURLs: [`${env.WEB_ORIGIN}/`],
		SupportedIdentityProviders: ['COGNITO'],
	});

/** Admin password auth needs AWS credentials, so only a client that is not the browser's may allow it. */
const ensureTestClient = (poolId: string) =>
	ensureAppClient(poolId, TEST_CLIENT_NAME, {
		ExplicitAuthFlows: ['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
	});

interface SeededUser {
	email: string;
	totpSecret: string | undefined;
	/** The identity provider's stable user id (`sub`); the api links a patient's `sub` to a Patient record. */
	subject: string;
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
	if (role !== 'patient') {
		await idp.send(
			new cognito.AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: email, GroupName: STATION_GROUP }),
		);
	}
	const user = await idp.send(new cognito.AdminGetUserCommand({ UserPoolId: poolId, Username: email }));
	const subject = required(user.UserAttributes?.find((attribute) => attribute.Name === 'sub')?.Value, 'user sub');
	if (!REQUIRES_MFA[role]) return { email, totpSecret: undefined, subject };

	const kept = previous[`E2E_${role.toUpperCase()}_TOTP_SECRET`];
	if (kept && user.UserMFASettingList?.includes('SOFTWARE_TOKEN_MFA')) return { email, totpSecret: kept, subject };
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
	return { email, totpSecret: await enrollTotp(poolId, clientId, email), subject };
}

function renderEnv(poolId: string, clientId: string, testClientId: string, users: Record<Role, SeededUser>): string {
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
		`COGNITO_TEST_CLIENT_ID=${testClientId}`,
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
	// The patient's `sub`, for `pnpm scheduling:seed`: it links the account to the demo Patient in the api's database.
	lines.push(`E2E_PATIENT_SUB=${users.patient.subject}`);
	return `${lines.join('\n')}\n`;
}

// Released on every exit path, including an uncaught error and `process.exit`.
process.once('exit', acquireLock(LOCK_FILE));

// The trigger replaces the token scope, which drops the `aws.cognito.signin.user.admin` scope that TOTP
// enrollment needs. It is detached while users are seeded and attached again on every exit path: the `finally`
// below, and Ctrl-C or SIGTERM at any point (a SIGKILL cannot be caught; the next run attaches it again).
let restoreTrigger: (() => Promise<void>) | undefined;
for (const [signal, code] of [
	['SIGINT', 130],
	['SIGTERM', 143],
] as const) {
	process.once(signal, () => {
		console.error(`${signal}: stopping; the pre-token trigger is attached again first if it was detached.`);
		void (restoreTrigger?.() ?? Promise.resolve()).finally(() => process.exit(code));
	});
}

const previous = previousTotpSecrets();
const poolId = await ensurePool();
const preTokenArn = await ensurePreTokenLambda(poolId);
await repairMissingTrigger(poolId, preTokenArn);
await configurePool(poolId);
const clientId = await ensureSpaClient(poolId);
const testClientId = await ensureTestClient(poolId);
const users = {} as Record<Role, SeededUser>;
try {
	restoreTrigger = () => attachPreTokenTrigger(poolId, preTokenArn);
	await setPreTokenTrigger(poolId, undefined);
	for (const role of ROLES) users[role] = await seedUser(poolId, testClientId, role, previous);
} finally {
	await attachPreTokenTrigger(poolId, preTokenArn);
	restoreTrigger = undefined;
}
writePrivateFile(ENV_FILE, renderEnv(poolId, clientId, testClientId, users));
console.log(`Cognito bootstrap complete: pool ${poolId}, client ${clientId}. Wrote .env.local.`);
