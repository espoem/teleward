import { patientStreamId } from '@teleward/media-protocol';

/**
 * The Beds the Station grid shows until the Monitoring slices list a Station's Beds. Each Stream id is one stream-sim
 * publishes under: `STREAM_IDS=bed-1,bed-2,bed-3,bed-4` (the default is `bed-1` alone, so the other tiles show
 * Offline until the producer is started with all four).
 */
export const DEMO_BEDS = [
	{ streamId: 'bed-1', number: 1 },
	{ streamId: 'bed-2', number: 2 },
	{ streamId: 'bed-3', number: 3 },
	{ streamId: 'bed-4', number: 4 },
] as const;

/** The Station whose Observations and Alerts the dashboard follows until the Monitoring slices list Stations. */
export const DEMO_STATION_ID = 'icu-1';

/** The grid tile of one in-progress consultation. */
export const patientTileOf = (encounterId: string) => ({
	streamId: patientStreamId(encounterId),
	kind: 'patient' as const,
});
