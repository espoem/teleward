import type {
	Alert,
	AlertSeverity,
	DomainEvent,
	NewObservation,
	Observation,
	Thresholds,
	WardEventType,
} from '@teleward/domain';

// The application layer states what it needs from storage; the infrastructure layer implements it with Drizzle.

export interface MonitoringConfig {
	/** The Station every Observation belongs to until Beds map Patients to Stations. */
	stationId: string;
	thresholds: Thresholds;
}

export interface NewAlert {
	stationId: string;
	severity: AlertSeverity;
	observation: Pick<Observation, 'id' | 'code' | 'value' | 'unit'>;
}

/** What one transaction may do. Every method runs inside that transaction. */
export interface MonitoringTx {
	/** Stores the Observation (a Clinical record) in this transaction, so it commits with its Ward event and Alert. */
	insertObservation(values: NewObservation): Promise<Observation>;
	insertAlert(input: NewAlert): Promise<Alert>;
	/** Reads and locks one Alert of the given Stations (`FOR UPDATE`); an Alert of another Station does not exist here. */
	lockAlert(alertId: string, stations: ReadonlySet<string>): Promise<Alert | undefined>;
	saveAcknowledgement(alert: Alert): Promise<void>;
	/** Appends to the Station's numbered log and returns the sequence number. Writers of one Station queue up. */
	appendWardEvent(stationId: string, type: WardEventType, payload: unknown): Promise<number>;
	/** Appends a domain event to the outbox in this transaction. */
	raise(event: DomainEvent, aggregateId: string): Promise<void>;
}

export interface MonitoringStore {
	transaction<T>(work: (tx: MonitoringTx) => Promise<T>): Promise<T>;
	/** The newest Alerts of a Station, newest first. */
	listAlerts(stationId: string, limit: number): Promise<Alert[]>;
}
