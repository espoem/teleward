/** Who is acting, as the interface layer read it from the verified access token. Never from a request body. */
export type Actor =
	| { kind: 'patient'; patientId: string }
	| { kind: 'clinician'; stations: ReadonlySet<string>; subject: string | undefined };

/** A clinician works only the Appointments of their own Stations. */
export const mayWorkStation = (actor: Actor, stationId: string): boolean =>
	actor.kind === 'clinician' && actor.stations.has(stationId);

/** A patient sees only their own Appointments, a clinician those of their Stations. */
export const mayRead = (actor: Actor, appointment: { patientId: string; stationId: string }): boolean =>
	actor.kind === 'patient' ? actor.patientId === appointment.patientId : actor.stations.has(appointment.stationId);
