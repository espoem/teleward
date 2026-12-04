// Idempotent Cognito bootstrap for the local floci stack: `pnpm identity:bootstrap`.
// Creates the user pool, groups, SMART on FHIR resource server, SPA app client, a pre-token-generation Lambda
// that maps groups to SMART scopes, and one seeded user per role (clinicians enrolled with TOTP). It writes the
// git-excluded `.env.local` at the repository root. See docs/adr/0003-identity-and-token-handling.md.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import * as cognito from '@aws-sdk/client-cognito-identity-provider';
import * as lambda from '@aws-sdk/client-lambda';
import { strToU8, zipSync } from 'fflate';
import * as otpauth from 'otpauth';
import * as z from 'zod/mini';
import { assertLocalEndpoint } from './endpoint-guard.ts';
import { preTokenGenerationFiles } from './pre-token-bundle.ts';
import { writePrivateFile } from './private-file.ts';
import { acquireLock } from './run-lock.ts';
import {
	currentPreTokenTrigger,
	hasPreTokenTrigger,
	poolUpdateInput,
	type PreTokenTrigger,
} from './user-pool-update.ts';
import {
	cognitoScopeName,
	DEFAULT_RESOURCE_SERVER as RESOURCE_SERVER,
	requestableScope,
	ROLES,
	SMART_SCOPES,
	type Role,
} from '../packages/domain/src/identity/scopes.ts';

const Env = z.object({
	// Unset on a real account (the SDK then uses the regional endpoints); floci's address otherwise.
	AWS_ENDPOINT_URL: z.optional(z.url()),
	AWS_DEFAULT_REGION: z.prefault(z.string(), 'eu-north-1'),
	WEB_ORIGIN: z.prefault(z.url(), 'http://localhost:5173'),
	// Local development only: the floci stack is not reachable from outside the machine.
	ALLOW_REMOTE_COGNITO: z.optional(z.string()),
	// A pool the CDK stack created (docs/runbooks/production.md): the bootstrap then only seeds users and TOTP into it.
	COGNITO_USER_POOL_ID: z.optional(z.string().check(z.regex(/^[a-z0-9-]+_[A-Za-z0-9]+$/))),
	// The pool's hosted-login domain prefix, for the OAuth endpoints written to .env.local on a real pool.
	COGNITO_DOMAIN: z.optional(z.string().check(z.regex(/^[a-z0-9-]{1,63}$/))),
	TELEWARD_LOCAL_PASSWORD: z.prefault(z.string().check(z.minLength(8)), 'TelewardLocal1!'),
});
const env = z.parse(Env, process.env);
const remote = env.ALLOW_REMOTE_COGNITO === '1';
// An existing pool is real Cognito: the run must be deliberate, and without an endpoint override it cannot be floci.
if (env.COGNITO_USER_POOL_ID && !remote)
	throw new Error('COGNITO_USER_POOL_ID names a real pool; set ALLOW_REMOTE_COGNITO=1');
const endpoint = env.AWS_ENDPOINT_URL ?? (remote ? undefined : 'http://localhost:4566');
assertLocalEndpoint(endpoint ?? '', remote);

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

// Every seeded user is enrolled: a real pool has MFA REQUIRED (CDK, ADR 0016), which Cognito cannot set per group.
const REQUIRES_MFA: Record<Role, boolean> = { doctor: true, nurse: true, patient: true };

// floci takes any credentials. A remote endpoint gets the real ones from the default provider chain.
const clientConfig = {
	region: env.AWS_DEFAULT_REGION,
	...(endpoint ? { endpoint } : {}),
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

/** The Lambda: scripts/pre-token-generation.ts and the shared scopes module, as ES modules. */
function preTokenGenerationZip(): Uint8Array {
	const files = preTokenGenerationFiles();
	return zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, strToU8(content)])));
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
async function attachPreTokenTrigger(poolId: string, trigger: PreTokenTrigger): Promise<void> {
	for (const attempt of [1, 2]) {
		try {
			await setPreTokenTrigger(poolId, trigger);
			const { UserPool } = await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }));
			if (hasPreTokenTrigger(required(UserPool, 'user pool'), trigger)) return;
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
async function repairMissingTrigger(poolId: string, trigger: PreTokenTrigger): Promise<void> {
	const { UserPool } = await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }));
	if (hasPreTokenTrigger(required(UserPool, 'user pool'), trigger)) return;
	console.warn(
		`Pool ${poolId} has no pre-token-generation trigger (an earlier run stopped while it was detached, or the pool is new). Attaching it first.`,
	);
	await attachPreTokenTrigger(poolId, trigger);
}

/**
 * Sets the pool's trigger. UpdateUserPool resets unspecified settings on real Cognito, so the call restates the
 * pool as DescribeUserPool returns it (see user-pool-update.ts).
 */
async function setPreTokenTrigger(poolId: string, trigger: PreTokenTrigger | undefined): Promise<void> {
	const { UserPool } = await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }));
	await idp.send(new cognito.UpdateUserPoolCommand(poolUpdateInput(poolId, required(UserPool, 'user pool'), trigger)));
}

async function configurePool(poolId: string): Promise<void> {
	// Cognito MFA is per pool, not per group. A real pool keeps the REQUIRED ('ON') the CDK stack gave it, so a password
	// alone never signs anyone in; floci's hosted login ignores MFA, so the local pool stays OPTIONAL.
	await idp.send(
		new cognito.SetUserPoolMfaConfigCommand({
			UserPoolId: poolId,
			MfaConfiguration: remote ? 'ON' : 'OPTIONAL',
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
	const scopes = [...SMART_SCOPES, 'openid'].map((scope) => ({
		ScopeName: cognitoScopeName(scope),
		ScopeDescription: `SMART on FHIR scope ${scope}`,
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
		AllowedOAuthScopes: ['openid', 'email', ...SMART_SCOPES.map((scope) => requestableScope(scope, RESOURCE_SERVER))],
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
	// A pool with MFA required answers a user without a device with the MFA_SETUP challenge and no tokens; an optional
	// pool signs the user in, and the device is added with the access token.
	const setup = signedIn.ChallengeName === 'MFA_SETUP';
	const proof = setup
		? { Session: required(signedIn.Session, 'session for TOTP enrollment') }
		: { AccessToken: required(signedIn.AuthenticationResult?.AccessToken, 'access token for TOTP enrollment') };
	const associated = await idp.send(new cognito.AssociateSoftwareTokenCommand(proof));
	const secret = required(associated.SecretCode, 'TOTP secret');
	const UserCode = new otpauth.TOTP({ secret: otpauth.Secret.fromBase32(secret) }).generate();
	await idp.send(
		new cognito.VerifySoftwareTokenCommand({
			...(setup ? { Session: associated.Session } : proof),
			UserCode,
			FriendlyDeviceName: 'teleward-local',
		}),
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

/** Where the issuer and the hosted-login endpoints live: floci's single address, or the real regional hosts. */
function cognitoUrls(poolId: string): { issuer: string; oauthBase: string } {
	if (endpoint) {
		const base = endpoint.replace(/\/$/, '');
		return { issuer: `${base}/${poolId}`, oauthBase: `${base}/cognito-idp` };
	}
	if (!env.COGNITO_DOMAIN)
		throw new Error('COGNITO_DOMAIN is required for a real pool (the stack output CognitoDomain)');
	return {
		issuer: `https://cognito-idp.${env.AWS_DEFAULT_REGION}.amazonaws.com/${poolId}`,
		oauthBase: `https://${env.COGNITO_DOMAIN}.auth.${env.AWS_DEFAULT_REGION}.amazoncognito.com`,
	};
}

function renderEnv(poolId: string, clientId: string, testClientId: string, users: Record<Role, SeededUser>): string {
	const { issuer, oauthBase } = cognitoUrls(poolId);
	const lines = [
		'# Generated by scripts/cognito-bootstrap.ts. Git-ignored; holds the credentials of the seeded test users.',
		...(endpoint ? [`AWS_ENDPOINT_URL=${endpoint}`] : []),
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
let poolId: string;
let trigger: PreTokenTrigger;
let clientId: string;
let testClientId: string;
if (env.COGNITO_USER_POOL_ID) {
	// The CDK stack owns the pool, the groups, the clients and the trigger; this run only seeds users into it.
	poolId = env.COGNITO_USER_POOL_ID;
	const { UserPool } = await idp.send(new cognito.DescribeUserPoolCommand({ UserPoolId: poolId }));
	const attached = currentPreTokenTrigger(required(UserPool, 'user pool'));
	if (!attached) throw new Error(`Pool ${poolId} has no pre-token-generation trigger; deploy the stack first`);
	trigger = attached;
	const clients = (await idp.send(new cognito.ListUserPoolClientsCommand({ UserPoolId: poolId, MaxResults: 60 })))
		.UserPoolClients;
	const idOf = (name: string) =>
		required(clients?.find((client) => client.ClientName === name)?.ClientId, `app client ${name}`);
	clientId = idOf(SPA_CLIENT_NAME);
	testClientId = idOf(TEST_CLIENT_NAME);
} else {
	poolId = await ensurePool();
	trigger = { arn: await ensurePreTokenLambda(poolId), version: 'V1_0' };
	await repairMissingTrigger(poolId, trigger);
	await configurePool(poolId);
	clientId = await ensureSpaClient(poolId);
	testClientId = await ensureTestClient(poolId);
}
const users = {} as Record<Role, SeededUser>;
try {
	restoreTrigger = () => attachPreTokenTrigger(poolId, trigger);
	await setPreTokenTrigger(poolId, undefined);
	for (const role of ROLES) users[role] = await seedUser(poolId, testClientId, role, previous);
} finally {
	await attachPreTokenTrigger(poolId, trigger);
	restoreTrigger = undefined;
}
writePrivateFile(ENV_FILE, renderEnv(poolId, clientId, testClientId, users));
console.log(`Cognito bootstrap complete: pool ${poolId}, client ${clientId}. Wrote .env.local.`);
