import {
	AlertAcknowledgedPayload,
	AlertCloudEvent,
	AlertRaisedPayload,
	decodeWardEvent,
	parseEventId,
	SpanId,
	StationId,
	TraceId,
	wardEventsPath,
} from './protocol.js';

const ids = {
	a: '0198b9a0-0000-7000-8000-000000000001',
	p: '0198b9a0-0000-7000-8000-000000000002',
	o: '0198b9a0-0000-7000-8000-000000000003',
};
const at = '2026-11-30T08:00:00.000Z';

describe('StationId', () => {
	it.each([['icu-1'], ['a'], ['0'], ['a'.repeat(64)]])('accepts %s', (id) => {
		expect(StationId.safeParse(id).success).toBe(true);
	});
	it.each([
		[''],
		['-icu'],
		['ICU-1'],
		['icu_1'],
		['icu-1\n'],
		['icu\x011'],
		['icu\x851'],
		['icu\x7f'],
		[' '],
		['a'.repeat(65)],
		['../x'],
	])('rejects %j', (id) => {
		expect(StationId.safeParse(id).success).toBe(false);
	});
	it('builds the stream path', () => expect(wardEventsPath('icu-1')).toBe('/stations/icu-1/events'));
});

describe('parseEventId', () => {
	it.each([
		['0', 0],
		['7', 7],
		['999999999999999', 999999999999999],
	])('reads %s', (text, seq) => expect(parseEventId(text)).toBe(seq));
	it.each([
		[''],
		[' '],
		['01'],
		['-1'],
		['1.5'],
		['1e3'],
		['0x10'],
		['7\n'],
		['\n7'],
		['9999999999999999'],
		['+1'],
		['abc'],
	])('refuses %j', (text) => expect(parseEventId(text)).toBeUndefined());
});

describe('decodeWardEvent', () => {
	const raised = {
		alertId: ids.a,
		stationId: 'icu-1',
		observationId: ids.o,
		severity: 'critical',
		code: 'Heart rate',
		value: '139',
		unit: null,
		createdAt: at,
	};
	it('decodes an Alert', () => {
		expect(decodeWardEvent({ id: '4', event: 'alert.raised', data: JSON.stringify(raised) })).toEqual({
			type: 'alert.raised',
			seq: 4,
			data: raised,
		});
	});
	it('decodes an Observation with no severity', () => {
		const data = {
			stationId: 'icu-1',
			observationId: ids.o,
			patientId: ids.p,
			code: 'x',
			value: '1',
			unit: null,
			effectiveAt: at,
		};
		expect(decodeWardEvent({ id: '1', event: 'observation', data: JSON.stringify(data) })?.type).toBe('observation');
	});
	it.each([
		['no id', { event: 'alert.raised', data: JSON.stringify(raised) }],
		['a bad id', { id: '04', event: 'alert.raised', data: JSON.stringify(raised) }],
		['an unknown event', { id: '4', event: 'reset', data: '{}' }],
		['invalid JSON', { id: '4', event: 'alert.raised', data: '{' }],
		['a mismatched payload', { id: '4', event: 'observation', data: JSON.stringify(raised) }],
		[
			'a severity of normal',
			{ id: '4', event: 'alert.raised', data: JSON.stringify({ ...raised, severity: 'normal' }) },
		],
		['a bad station', { id: '4', event: 'alert.raised', data: JSON.stringify({ ...raised, stationId: 'ICU' }) }],
	])('refuses %s', (_name, message) => expect(decodeWardEvent(message)).toBeUndefined());
});

describe('AlertCloudEvent', () => {
	const event = {
		specversion: '1.0',
		id: '0198b9a0-0000-7000-8000-0000000000aa',
		source: '/teleward/monitoring',
		type: 'monitoring.alert.acknowledged',
		time: at,
		aggregateversion: 2,
		data: { alertId: ids.a, stationId: 'icu-1', acknowledgedBy: 'user-1', acknowledgedAt: at },
	};

	it('accepts an acknowledged event, with and without a traceparent', () => {
		expect(AlertCloudEvent.safeParse(event).success).toBe(true);
		const traced = { ...event, traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' };
		expect(AlertCloudEvent.safeParse(traced).success).toBe(true);
	});

	it.each([
		['a wrong specversion', { ...event, specversion: '0.3' }],
		['an id that is no uuid', { ...event, id: 'abc' }],
		['an id with a trailing newline', { ...event, id: `${event.id}\n` }],
		['an all-blank source', { ...event, source: '' }],
		['an unknown type', { ...event, type: 'monitoring.alert.deleted' }],
		['data of another type', { ...event, type: 'monitoring.alert.raised' }],
		['a bad time', { ...event, time: '2026-13-01T00:00:00Z' }],
		['no aggregate version', { ...event, aggregateversion: undefined }],
		['aggregate version 0', { ...event, aggregateversion: 0 }],
		['a negative aggregate version', { ...event, aggregateversion: -1 }],
		['a fractional aggregate version', { ...event, aggregateversion: 1.5 }],
		['an aggregate version over int4', { ...event, aggregateversion: 2_147_483_648 }],
		['an aggregate version as text', { ...event, aggregateversion: '2' }],
		['an acknowledger with a newline', { ...event, data: { ...event.data, acknowledgedBy: 'user\n1' } }],
		['an empty acknowledger', { ...event, data: { ...event.data, acknowledgedBy: '' } }],
		['an acknowledger over 128 characters', { ...event, data: { ...event.data, acknowledgedBy: 'a'.repeat(129) } }],
		[
			'a traceparent with uppercase hex',
			{ ...event, traceparent: '00-0AF7651916CD43DD8448EB211C80319C-B7AD6B7169203331-01' },
		],
		[
			'a traceparent with a trailing newline',
			{ ...event, traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\n' },
		],
		['a traceparent with an all-zero trace id', { ...event, traceparent: `00-${'0'.repeat(32)}-b7ad6b7169203331-01` }],
		[
			'a traceparent with an all-zero parent id',
			{ ...event, traceparent: `00-0af7651916cd43dd8448eb211c80319c-${'0'.repeat(16)}-01` },
		],
		[
			'a traceparent of version ff',
			{ ...event, traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'.replace('00-', 'ff-') },
		],
		['a traceparent that is blank', { ...event, traceparent: '   ' }],
		['an empty traceparent', { ...event, traceparent: '' }],
		[
			'a traceparent with a C1 control character',
			{ ...event, traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\u0085' },
		],
		[
			'a traceparent with a leading zero too many',
			{ ...event, traceparent: '000-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' },
		],
		[
			'a traceparent one character over',
			{ ...event, traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-011' },
		],
	])('refuses %s', (_name, value) => expect(AlertCloudEvent.safeParse(value).success).toBe(false));
});

describe('a hostile traceparent (D)', () => {
	it('is refused in linear time', () => {
		const base = {
			specversion: '1.0',
			id: '0198b9a0-0000-7000-8000-0000000000aa',
			source: '/teleward/monitoring',
			type: 'monitoring.alert.acknowledged',
			time: at,
			aggregateversion: 2,
			data: { alertId: ids.a, stationId: 'icu-1', acknowledgedBy: 'user-1', acknowledgedAt: at },
		};
		for (const traceparent of ['0'.repeat(50_000), `00-${'0'.repeat(50_000)}`, `${'0-'.repeat(25_000)}`]) {
			const started = performance.now();
			expect(AlertCloudEvent.safeParse({ ...base, traceparent }).success).toBe(false);
			expect(performance.now() - started).toBeLessThan(200);
		}
	});
});

describe('the bounds of an Alert event (F9)', () => {
	const raised = {
		alertId: ids.a,
		stationId: 'icu-1',
		observationId: ids.o,
		severity: 'critical',
		code: 'Heart rate',
		value: '150',
		unit: '/min',
		createdAt: at,
	};
	const envelope = (data: object) => ({
		specversion: '1.0',
		id: '0198b9a0-0000-7000-8000-0000000000aa',
		source: '/teleward/monitoring',
		type: 'monitoring.alert.raised',
		time: at,
		aggregateversion: 1,
		data,
	});
	const accepts = (data: object) => AlertCloudEvent.safeParse(envelope(data)).success;

	it.each([
		['the longest code', { code: 'c'.repeat(200) }],
		['the longest value', { value: '9'.repeat(32) }],
		['the longest unit', { unit: 'u'.repeat(50) }],
		['no unit', { unit: null }],
	])('accepts %s', (_name, change) => expect(accepts({ ...raised, ...change })).toBe(true));

	it.each([
		['a code over 200 characters', { code: 'c'.repeat(201) }],
		['an empty code', { code: '' }],
		['a code with a newline', { code: 'Heart\nrate' }],
		['a code with a C0 control', { code: 'Heart\x01rate' }],
		['a code with DEL', { code: 'Heart\x7frate' }],
		['a code with a C1 control', { code: 'Heart\x85rate' }],
		['a value over 32 characters', { value: '9'.repeat(33) }],
		['an empty value', { value: '' }],
		['a value with a control character', { value: '15\x000' }],
		['a unit over 50 characters', { unit: 'u'.repeat(51) }],
		['an empty unit', { unit: '' }],
		['a unit with a newline', { unit: '/min\n' }],
	])('refuses %s', (_name, change) => expect(accepts({ ...raised, ...change })).toBe(false));

	it('keeps the longest accepted Alert inside the 500 characters of a notification summary', () => {
		const longest = {
			...raised,
			stationId: 'a'.repeat(64),
			code: 'c'.repeat(200),
			value: '9'.repeat(32),
			unit: 'u'.repeat(50),
		};
		expect(accepts(longest)).toBe(true);
		// The wording of `summaryOf` in apps/functions: SEVERITY Alert at <station>: <code> <value> <unit>.
		const summary = `${longest.severity.toUpperCase()} Alert at ${longest.stationId}: ${longest.code} ${longest.value} ${longest.unit}`;
		expect(summary.length).toBeLessThan(500);
	});
});

const hostile = (unit: string) => [unit.repeat(50_000), `${unit.repeat(50_000)}\n`, `${unit.repeat(49_999)}\x01`];
const timed = (check: (value: string) => unknown, inputs: string[]) => {
	for (const input of inputs) {
		const started = performance.now();
		check(input);
		expect(performance.now() - started).toBeLessThan(200);
	}
};

// Checklist D: every regex that reads untrusted text finishes a 50k-character hostile input in under 200 ms.
describe('regex timing', () => {
	it('StationId', () => {
		timed(
			(value) => expect(StationId.safeParse(value).success).toBe(false),
			[...hostile('a'), ...hostile('a-'), '-'.repeat(50_000)],
		);
	});

	it('EventId (Last-Event-ID)', () => {
		timed((value) => expect(parseEventId(value)).toBeUndefined(), [...hostile('1'), '0'.repeat(50_000)]);
	});

	it('the reading: code, value and unit', () => {
		const raised = {
			alertId: ids.a,
			stationId: 'icu-1',
			observationId: ids.o,
			severity: 'critical',
			code: 'Heart rate',
			value: '150',
			unit: '/min',
			createdAt: at,
		};
		for (const field of ['code', 'value', 'unit'] as const) {
			timed(
				(value) => expect(AlertRaisedPayload.safeParse({ ...raised, [field]: value }).success).toBe(false),
				[...hostile('a'), ...hostile('\u00e9')],
			);
		}
	});

	it('acknowledgedBy', () => {
		timed(
			(value) =>
				expect(
					AlertAcknowledgedPayload.safeParse({
						alertId: ids.a,
						stationId: 'icu-1',
						acknowledgedBy: value,
						acknowledgedAt: at,
					}).success,
				).toBe(false),
			[...hostile('a'), ' '.repeat(50_000)],
		);
	});
});

describe('TraceId and SpanId', () => {
	it.each([
		[TraceId, 'a'.repeat(32), true],
		[TraceId, '0'.repeat(32), false],
		[TraceId, `${'a'.repeat(32)}\n`, false],
		[TraceId, 'A'.repeat(32), false],
		[TraceId, 'a'.repeat(31), false],
		[SpanId, 'b'.repeat(16), true],
		[SpanId, '0'.repeat(16), false],
		[SpanId, `${'b'.repeat(16)}\n`, false],
		[SpanId, 'b'.repeat(17), false],
	])('%#: %j is accepted: %s', (schema, value, accepted) => {
		expect(schema.safeParse(value).success).toBe(accepted);
	});
});
