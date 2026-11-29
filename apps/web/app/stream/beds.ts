/**
 * The one Bed the dashboard shows until the Monitoring slices list a Station's Beds. Its Stream id is the id
 * stream-sim publishes under (`STREAM_IDS`, default `bed-1`).
 */
export const DEMO_BED = { streamId: 'bed-1', number: 1 } as const;
