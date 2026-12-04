import * as lambda from 'aws-cdk-lib/aws-lambda';
import { describe, expect, it } from 'vitest';
import { ACCEPTED, registerNag } from '../lib/nag.ts';
import { buildApp } from '../lib/teleward-app.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const ADOT = 'arn:aws:lambda:eu-north-1:901920570463:layer:aws-otel-nodejs-amd64-ver-1-30-2:1';

function build() {
	const app = buildApp(
		{ imageTag: SHA, adotLayerArn: ADOT },
		{ code: { functions: lambda.Code.fromInline('x'), preToken: lambda.Code.fromInline('x') } },
	);
	registerNag(app);
	return app;
}

describe('cdk-nag AwsSolutions', () => {
	// Two synths with the full rule pack take 30 s and more on a busy machine, so the default 5 s is far too short.
	it('finds nothing unacknowledged in any stack', { timeout: 180_000 }, () => {
		expect(() => build().synth()).not.toThrow();
	});

	it('gives every acknowledged rule a reason of a full sentence', () => {
		for (const rules of Object.values(ACCEPTED)) {
			for (const rule of rules) expect(rule.reason.length).toBeGreaterThan(40);
		}
	});

	it('is a gate: a rule that is not acknowledged would fail the synth', { timeout: 180_000 }, () => {
		const saved = ACCEPTED['teleward-demo']!.splice(0);
		try {
			expect(() => build().synth()).toThrow(/AwsSolutions/);
		} finally {
			ACCEPTED['teleward-demo']!.push(...saved);
		}
	});
});
