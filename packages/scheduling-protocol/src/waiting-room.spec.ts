import { decodePatientEvent, decodeStationEvent, QueueEntry, QueuePayload, MAX_QUEUE } from './waiting-room.js';
import * as z from 'zod/mini';

const id = () => crypto.randomUUID();
const entry = (): QueueEntry => ({
	appointmentId: id(),
	patientId: id(),
	patientName: 'Jana Nováková',
	urgency: 3,
	arrivedAt: '2026-12-03T09:00:00.000Z',
});
const message = (event: string, data: unknown, eventId = '7') => ({ id: eventId, event, data: JSON.stringify(data) });

describe('the clinician stream decoder', () => {
	it('decodes a queue, a call and a departure', () => {
		const queue = { stationId: 'icu-1', queue: [entry()] };
		expect(decodeStationEvent(message('queue', queue))).toEqual({ type: 'queue', seq: 7, data: queue });
		const called = {
			stationId: 'icu-1',
			appointmentId: id(),
			patientId: id(),
			encounterId: id(),
			calledAt: '2026-12-03T09:05:00.000Z',
		};
		expect(decodeStationEvent(message('called', called))?.type).toBe('called');
		expect(decodeStationEvent(message('left', { stationId: 'icu-1', appointmentId: id() }))?.type).toBe('left');
	});

	it.each([
		['an unknown type', message('position', { appointmentId: id(), position: 1 })],
		['no id', { event: 'queue', data: '{}' }],
		['a bad id', message('queue', { stationId: 'icu-1', queue: [] }, '01')],
		['broken JSON', { id: '1', event: 'queue', data: '{' }],
		['a bad station', message('queue', { stationId: 'ICU', queue: [] })],
		['an urgency of 6', message('queue', { stationId: 'icu-1', queue: [{ ...entry(), urgency: 6 }] })],
		[
			'a control character in a name',
			message('queue', { stationId: 'icu-1', queue: [{ ...entry(), patientName: 'a\nb' }] }),
		],
	])('drops %s', (_name, input) => {
		expect(decodeStationEvent(input)).toBeUndefined();
	});

	it('refuses a queue longer than the bound', () => {
		const queue = Array.from({ length: MAX_QUEUE + 1 }, entry);
		expect(z.safeParse(QueuePayload, { stationId: 'icu-1', queue }).success).toBe(false);
	});
});

describe('the patient stream decoder', () => {
	it('decodes a position, a call and a departure, and nothing about anyone else', () => {
		const appointmentId = id();
		expect(decodePatientEvent(message('position', { appointmentId, position: 2 }))).toEqual({
			type: 'position',
			seq: 7,
			data: { appointmentId, position: 2 },
		});
		expect(decodePatientEvent(message('called', { appointmentId, encounterId: id() }))?.type).toBe('called');
		expect(decodePatientEvent(message('left', { appointmentId }))?.type).toBe('left');
	});

	it.each([[0], [-1], [1.5], [MAX_QUEUE + 1], ['2']])('drops a position of %s', (position) => {
		expect(decodePatientEvent(message('position', { appointmentId: id(), position }))).toBeUndefined();
	});

	it('drops a clinician event', () => {
		expect(decodePatientEvent(message('queue', { stationId: 'icu-1', queue: [] }))).toBeUndefined();
	});
});
