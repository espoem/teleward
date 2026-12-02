import { presentToPatient } from './rest-routes.js';

const mine = '0192e5a0-7a00-7000-8000-0000000000aa';
const theirs = '0192e5a0-7a00-7000-8000-0000000000bb';
const entry = (appointmentId: string) => ({
	appointmentId,
	patientId: crypto.randomUUID(),
	patientName: 'Secret Name',
	urgency: 3,
	arrivedAt: '2026-12-03T09:00:00.000Z',
});

describe('presentToPatient', () => {
	it("reduces a queue to the patient's own position", () => {
		const event = { seq: 4, eventType: 'queue', payload: { stationId: 'icu-1', queue: [entry(theirs), entry(mine)] } };
		expect(presentToPatient(mine, event)).toEqual({ event: 'position', data: { appointmentId: mine, position: 2 } });
	});

	it('says nothing when the patient is not in the queue or the event is about someone else', () => {
		const queue = { seq: 4, eventType: 'queue', payload: { stationId: 'icu-1', queue: [entry(theirs)] } };
		expect(presentToPatient(mine, queue)).toBeUndefined();
		const called = {
			seq: 5,
			eventType: 'called',
			payload: { appointmentId: theirs, encounterId: crypto.randomUUID() },
		};
		expect(presentToPatient(mine, called)).toBeUndefined();
		expect(presentToPatient(mine, { seq: 6, eventType: 'left', payload: { appointmentId: theirs } })).toBeUndefined();
		expect(presentToPatient(mine, { seq: 7, eventType: 'unknown', payload: {} })).toBeUndefined();
	});

	it("carries nothing but the patient's own ids", () => {
		const encounterId = crypto.randomUUID();
		const called = presentToPatient(mine, {
			seq: 8,
			eventType: 'called',
			payload: { appointmentId: mine, patientId: 'p', encounterId, stationId: 'icu-1', calledAt: 'x' },
		});
		expect(called).toEqual({ event: 'called', data: { appointmentId: mine, encounterId } });
	});
});
