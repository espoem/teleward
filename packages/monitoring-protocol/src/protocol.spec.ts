import { AlertCloudEvent, decodeWardEvent, parseEventId, StationId, wardEventsPath } from './protocol.js';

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
		[
			'a traceparent with uppercase hex',
			{ ...event, traceparent: '00-0AF7651916CD43DD8448EB211C80319C-B7AD6B7169203331-01' },
		],
		[
			'a traceparent with a trailing newline',
			{ ...event, traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\n' },
		],
	])('refuses %s', (_name, value) => expect(AlertCloudEvent.safeParse(value).success).toBe(false));
});
