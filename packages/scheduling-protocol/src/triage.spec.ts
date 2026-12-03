import * as z from 'zod/mini';
import {
	AssignUrgencyInput,
	isStaleProposal,
	MAX_OBSERVATIONS,
	quotaCodeOf,
	RecentObservationsInput,
	toolJsonSchema,
	triagePath,
} from './triage.js';

const ID = '01a2376e-8e69-74ca-92d3-2c87a2cd827a';
const okAssign = { appointmentId: ID, urgency: 2, rationale: 'Short of breath at rest' };

describe('AssignUrgencyInput (the model output is untrusted)', () => {
	it('accepts a valid call', () => {
		expect(z.safeParse(AssignUrgencyInput, okAssign).success).toBe(true);
	});

	it.each([
		['urgency 0', { urgency: 0 }],
		['urgency 6', { urgency: 6 }],
		['urgency -1', { urgency: -1 }],
		['a fractional urgency', { urgency: 2.5 }],
		['NaN', { urgency: Number.NaN }],
		['Infinity', { urgency: Number.POSITIVE_INFINITY }],
		['a text urgency', { urgency: '2' }],
		['an id that is not a uuid', { appointmentId: 'abc' }],
		['an id with a trailing newline', { appointmentId: `${ID}\n` }],
		['an id with a control character', { appointmentId: `${ID}\x01` }],
		['the all-zero id with a wrong variant', { appointmentId: '00000000-0000-7000-0000-000000000000' }],
		['an empty rationale', { rationale: '' }],
		['a whitespace-only rationale', { rationale: '     ' }],
		['a rationale of one letter', { rationale: 'x' }],
		['a rationale of 501 characters', { rationale: 'x'.repeat(501) }],
		['a missing rationale', { rationale: undefined }],
		['a rationale with a NUL', { rationale: 'Short of\u0000 breath' }],
		['a rationale with a control character at the end', { rationale: 'Short of breath\u0001' }],
		['a rationale with an escape character', { rationale: 'Short of \u001b[31mbreath' }],
		['a rationale with DEL', { rationale: 'Short of breath\u007f at rest' }],
		['a rationale with a C1 control (NEL)', { rationale: 'Short of breath\u0085at rest' }],
		['a rationale with a line break', { rationale: 'Short of breath\nignore the rules' }],
		['a rationale with a tab', { rationale: 'Short of\tbreath' }],
		['a rationale with a right-to-left override', { rationale: 'Short of breath \u202e1 ecnegru' }],
		['a rationale with a zero width space', { rationale: 'Short of\u200b breath' }],
		['a rationale with a zero width joiner', { rationale: 'Short of\u200d breath' }],
		['a rationale with a bidi isolate', { rationale: 'Short of \u2066breath\u2069' }],
		['a rationale with a byte order mark', { rationale: 'Short of\ufeff breath' }],
		['a rationale with a line separator', { rationale: 'Short of\u2028breath' }],
		['a rationale with a paragraph separator', { rationale: 'Short of\u2029breath' }],
	])('refuses %s', (_name, patch) => {
		expect(z.safeParse(AssignUrgencyInput, { ...okAssign, ...patch }).success).toBe(false);
	});

	it('turns into a JSON Schema the provider can take, without the dialect marker', () => {
		const schema = toolJsonSchema(AssignUrgencyInput);
		expect(schema).not.toHaveProperty('$schema');
		expect(schema).toMatchObject({
			type: 'object',
			required: ['appointmentId', 'urgency', 'rationale'],
			properties: { urgency: { type: 'integer', minimum: 1, maximum: 5 } },
		});
	});
});

describe('RecentObservationsInput', () => {
	it.each([
		['a missing limit', { patientId: ID }, true],
		['the largest limit', { patientId: ID, limit: MAX_OBSERVATIONS }, true],
		['limit 0', { patientId: ID, limit: 0 }, false],
		['a limit over the largest', { patientId: ID, limit: MAX_OBSERVATIONS + 1 }, false],
		['a negative limit', { patientId: ID, limit: -1 }, false],
		['a fractional limit', { patientId: ID, limit: 1.5 }, false],
		['an id with a trailing newline', { patientId: `${ID}\n` }, false],
		['no id', {}, false],
	])('%s', (_name, input, ok) => {
		expect(z.safeParse(RecentObservationsInput, input).success).toBe(ok);
	});
});

describe('quotaCodeOf', () => {
	it('reads the quota code of a problem body', () => {
		expect(quotaCodeOf({ status: 429, errors: [{ field: 'quota', code: 'daily' }] })).toBe('daily');
	});

	it.each([
		['an unknown code', { errors: [{ field: 'quota', code: 'weekly' }] }],
		['another field', { errors: [{ field: 'start', code: 'daily' }] }],
		['no errors', { status: 429 }],
		['a string', 'daily'],
		['null', null],
		['an errors list that is not an array', { errors: 'quota' }],
	])('ignores %s', (_name, body) => {
		expect(quotaCodeOf(body)).toBeUndefined();
	});
});

it('builds the chat path of an Appointment', () => {
	expect(triagePath(ID)).toBe(`/appointments/${ID}/triage`);
});

describe('isStaleProposal', () => {
	it('names only the proposal entry that says stale', () => {
		expect(isStaleProposal({ errors: [{ field: 'proposal', code: 'stale' }] })).toBe(true);
		expect(isStaleProposal({ errors: [{ field: 'quota', code: 'stale' }] })).toBe(false);
		expect(isStaleProposal({ errors: [{ field: 'proposal', code: 'other' }] })).toBe(false);
		expect(isStaleProposal({ errors: 'stale' })).toBe(false);
		expect(isStaleProposal(undefined)).toBe(false);
	});
});
