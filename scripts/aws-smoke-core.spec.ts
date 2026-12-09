import type { UserPoolType } from '@aws-sdk/client-cognito-identity-provider';
import { describe, expect, it } from 'vitest';
import { AlertCloudEvent } from '../packages/monitoring-protocol/src/index.ts';
import {
	changedFields,
	judgeDeadLetters,
	judgeHealth,
	judgeMfa,
	judgeNotifierLog,
	judgeRumRouting,
	pipelineEvents,
	poolSnapshot,
	StackOutputs,
} from './aws-smoke-core.ts';

const IDS = { valid: '11111111-1111-4111-8111-111111111111', poison: '22222222-2222-4222-8222-222222222222' };
const OUTPUTS = {
	WebUrl: 'https://ab-12cd.ecs.eu-north-1.on.aws',
	ApiUrl: 'https://ef-34gh.ecs.eu-north-1.on.aws',
	MediaGatewayUrl: 'https://ij-56kl.ecs.eu-north-1.on.aws',
	UserPoolId: 'eu-north-1_AbCdEf123',
	CognitoDomain: 'teleward-demo-111111111111',
	EventBusName: 'teleward-demo',
	AlertQueueUrl: 'https://sqs.eu-north-1.amazonaws.com/111111111111/teleward-demo-queue',
	AlertDeadLetterQueueUrl: 'https://sqs.eu-north-1.amazonaws.com/111111111111/teleward-demo-dlq',
	AlertNotifierLogGroup: '/teleward/teleward-demo/alert-notifier',
};

describe('StackOutputs', () => {
	it('accepts the outputs of a deployed stack', () => expect(StackOutputs.safeParse(OUTPUTS).success).toBe(true));

	it.each([
		['an http url', { WebUrl: 'http://ab-12cd.ecs.eu-north-1.on.aws' }],
		['a pool of another region', { UserPoolId: 'us-east-1_AbCdEf123' }],
		['a bus without the prefix', { EventBusName: 'default' }],
		['a domain with a slash', { CognitoDomain: 'a/b' }],
		['an empty queue url', { AlertQueueUrl: '' }],
	])('rejects %s', (_name, patch) => expect(StackOutputs.safeParse({ ...OUTPUTS, ...patch }).success).toBe(false));

	it('rejects a missing output', () => {
		const { ApiUrl: _gone, ...rest } = OUTPUTS;
		expect(StackOutputs.safeParse(rest).success).toBe(false);
	});
});

describe('pipelineEvents', () => {
	const events = pipelineEvents(new Date('2026-12-04T13:00:00Z'), IDS);

	it('makes a valid event the notifier schema accepts, with the id the check looks for', () => {
		const parsed = AlertCloudEvent.safeParse(JSON.parse(events.valid.detail));
		expect(parsed.success).toBe(true);
		expect(parsed.data?.id).toBe(IDS.valid);
		expect(events.valid.detailType).toBe('monitoring.alert.raised');
	});

	it('makes a poison event the notifier schema rejects, under a detail type the rule matches', () => {
		expect(AlertCloudEvent.safeParse(JSON.parse(events.poison.detail)).success).toBe(false);
		expect(events.poison.detailType.startsWith('monitoring.alert.')).toBe(true);
	});
});

describe('judgeDeadLetters', () => {
	const events = pipelineEvents(new Date(), IDS);

	it('passes when only the poison event is parked', () => {
		expect(judgeDeadLetters([events.poison.detail], events)).toEqual({ ok: true, problems: [] });
	});

	it('fails when the poison event never arrives', () => {
		expect(judgeDeadLetters([], events).problems).toEqual(['the poison event never reached the dead-letter queue']);
	});

	it('fails when the valid event is parked too', () => {
		const verdict = judgeDeadLetters([events.poison.detail, events.valid.detail], events);
		expect(verdict.ok).toBe(false);
		expect(verdict.problems).toHaveLength(1);
	});
});

describe('judgeRumRouting and judgeHealth', () => {
	it('accepts the api problem answer', () => {
		expect(judgeRumRouting({ status: 415, contentType: 'application/problem+json; charset=utf-8' })).toEqual([]);
	});

	it.each([
		[{ status: 404, contentType: 'text/html' }],
		[{ status: 200, contentType: 'text/html' }],
		[{ status: 415, contentType: 'text/html' }],
		[{ status: 415, contentType: null }],
	])('rejects the web app answering %j', (response) => expect(judgeRumRouting(response).length).toBeGreaterThan(0));

	it('reads the health body', () => {
		expect(judgeHealth('api', { status: 200, body: '{"status":"ok"}' })).toEqual([]);
		expect(judgeHealth('api', { status: 503, body: '{"status":"closing"}' })).toHaveLength(1);
		expect(judgeHealth('api', { status: 200, body: '<html>' })).toHaveLength(1);
	});
});

const TOTP = { MfaConfiguration: 'ON', SoftwareTokenMfaConfiguration: { Enabled: true } };

describe('poolSnapshot and changedFields (the pool snapshot comparison)', () => {
	const pool: UserPoolType = {
		Id: 'eu-north-1_x',
		Name: 'teleward-demo',
		MfaConfiguration: 'OPTIONAL',
		Policies: { PasswordPolicy: { MinimumLength: 12 } },
		AdminCreateUserConfig: { AllowAdminCreateUserOnly: true, UnusedAccountValidityDays: 7 },
		LambdaConfig: { PreTokenGenerationConfig: { LambdaArn: 'arn:pre', LambdaVersion: 'V2_0' } },
		UserPoolTier: 'ESSENTIALS',
	};

	it('is equal for a pool the update restated, whatever Cognito does with the retired field', () => {
		const after = { ...pool, AdminCreateUserConfig: { AllowAdminCreateUserOnly: true } };
		expect(changedFields(poolSnapshot(pool, TOTP), poolSnapshot(after, TOTP))).toEqual([]);
	});

	it('names every setting a bad update reset', () => {
		const reset: UserPoolType = {
			Id: 'eu-north-1_x',
			Name: 'teleward-demo',
			MfaConfiguration: 'OFF',
			LambdaConfig: {},
		};
		expect(changedFields(poolSnapshot(pool, TOTP), poolSnapshot(reset, TOTP))).toEqual([
			'AdminCreateUserConfig',
			'MfaConfiguration',
			'Policies',
			'PreTokenTrigger',
			'UserPoolTier',
		]);
	});

	it('notices a changed trigger version', () => {
		const v1: UserPoolType = { ...pool, LambdaConfig: { PreTokenGeneration: 'arn:pre' } };
		expect(changedFields(poolSnapshot(pool, TOTP), poolSnapshot(v1, TOTP))).toEqual(['PreTokenTrigger']);
	});
});

describe('the MFA the hosted login needs (MFA on the pool)', () => {
	it('accepts MFA required with TOTP on', () => expect(judgeMfa(TOTP)).toEqual([]));

	it.each([
		['optional MFA', { ...TOTP, MfaConfiguration: 'OPTIONAL' }, /OPTIONAL, expected ON/],
		['MFA off', { MfaConfiguration: 'OFF' }, /OFF, expected ON/],
		['TOTP off', { MfaConfiguration: 'ON', SoftwareTokenMfaConfiguration: { Enabled: false } }, /not enabled/],
		['no TOTP block', { MfaConfiguration: 'ON' }, /not enabled/],
	])('names %s', (_name, mfa, message) => expect(judgeMfa(mfa).join(' ')).toMatch(message));

	it('is part of the pool snapshot, so an update that reset it shows as a changed field', () => {
		const pool: UserPoolType = { Id: 'eu-north-1_x', Name: 'teleward-demo' };
		expect(changedFields(poolSnapshot(pool, TOTP), poolSnapshot(pool, { MfaConfiguration: 'OFF' }))).toEqual([
			'MfaConfig',
		]);
	});
});

describe('the notifier log line (positive proof of the alert pipeline)', () => {
	const applied = `alert notification {"messageId":"m1","eventId":"${IDS.valid}","outcome":"sent"}`;

	it('accepts the line of the valid event that says sent', () =>
		expect(judgeNotifierLog([applied], IDS.valid)).toEqual([]));

	it('fails when the notifier never logged the event, so a rule that matched nothing is caught', () => {
		expect(judgeNotifierLog([], IDS.valid)).toHaveLength(1);
		expect(judgeNotifierLog([applied.replace(IDS.valid, IDS.poison)], IDS.valid).join(' ')).toMatch(/never logged/);
	});

	it.each(['duplicate', 'stale'])('fails on the outcome %s', (outcome) =>
		expect(judgeNotifierLog([applied.replace('sent', outcome)], IDS.valid).join(' ')).toMatch(/did not apply/),
	);

	it('reads the line when the log format escaped its quotes (JSON logging)', () =>
		expect(
			judgeNotifierLog(
				[`{"message":"alert notification {\\"eventId\\":\\"${IDS.valid}\\",\\"outcome\\":\\"sent\\"}"}`],
				IDS.valid,
			),
		).toEqual([]));

	it('ignores a line that mentions the id but is not the notifier line', () =>
		expect(judgeNotifierLog([`something ${IDS.valid} "outcome":"sent"`], IDS.valid)).toHaveLength(1));
});
