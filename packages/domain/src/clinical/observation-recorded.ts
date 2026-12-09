// Clinical: the fact that an Observation was stored. Monitoring reacts to it in the same transaction (it judges the
// reading against the Thresholds); the event is not published to the outbox, so no new CloudEvent type exists.
import { createDomainEvent, type DomainEvent } from '../shared/domain-event.js';
import type { Observation } from './records.js';

export type ObservationRecordedData = {
	observationId: string;
	patientId: string;
	code: string;
	value: string;
	unit: string | null;
	effectiveAt: string;
};

export type ObservationRecorded = DomainEvent<'clinical.observation.recorded', ObservationRecordedData>;

export const observationRecorded = (observation: Observation, clock?: () => Date): ObservationRecorded =>
	createDomainEvent(
		'clinical.observation.recorded',
		{
			observationId: observation.id,
			patientId: observation.patientId,
			code: observation.code,
			value: observation.value,
			unit: observation.unit,
			effectiveAt: observation.effectiveAt.toISOString(),
		},
		clock,
	);
