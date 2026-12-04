import {
	ConsultationAccess,
	consultationAccessPath,
	StationConsultations,
	stationConsultationsPath,
} from './consultation.js';

const id = '019b0f3c-3a2b-7c4d-8e5f-0123456789ab';

describe('consultation contract', () => {
	it('names the two routes', () => {
		expect(consultationAccessPath(id)).toBe(`/consultations/${id}/media-access`);
		expect(stationConsultationsPath('icu-1')).toBe('/stations/icu-1/consultations');
	});
	it('accepts the two roles and nothing else', () => {
		expect(ConsultationAccess.safeParse({ encounterId: id, role: 'patient' }).success).toBe(true);
		expect(ConsultationAccess.safeParse({ encounterId: id, role: 'clinician' }).success).toBe(true);
		for (const role of ['', 'admin', 'Patient', 'patient\n', null]) {
			expect(ConsultationAccess.safeParse({ encounterId: id, role }).success).toBe(false);
		}
	});
	it('bounds the list of a Station', () => {
		const row = { encounterId: id, appointmentId: id, startedAt: '2026-12-03T10:00:00.000Z' };
		expect(StationConsultations.safeParse({ stationId: 'icu-1', consultations: [row] }).success).toBe(true);
		expect(
			StationConsultations.safeParse({ stationId: 'icu-1', consultations: Array.from({ length: 201 }, () => row) })
				.success,
		).toBe(false);
		expect(StationConsultations.safeParse({ stationId: 'ICU 1', consultations: [] }).success).toBe(false);
	});
});
