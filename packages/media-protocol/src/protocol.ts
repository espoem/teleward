// The wire contract between the media-gateway, the stream-sim producer and the web viewer.
// A Stream is one Bed's camera. Producers push fragmented MP4 as binary WebSocket messages to
// `/ingest/<streamId>`; viewers read it from `/streams/<streamId>`. Control messages are JSON text frames.
import * as z from 'zod/mini';

/** The WebSocket subprotocol a viewer must offer; the gateway selects it. */
export const VIEWER_SUBPROTOCOL = 'teleward.media.v1';

/**
 * A browser WebSocket cannot set headers, and a URL would leak the token into logs, so the viewer's access token
 * travels as a second offered subprotocol: `teleward.bearer.<jwt>`. The gateway never selects it.
 */
export const BEARER_SUBPROTOCOL_PREFIX = 'teleward.bearer.';

/**
 * A viewer or an uploader that is part of a trace offers its W3C `traceparent` the same way, as
 * `teleward.traceparent.<traceparent>` (the value is made of token characters only). The gateway never selects it and
 * continues the trace from it with a span of its own.
 */
export const TRACEPARENT_SUBPROTOCOL_PREFIX = 'teleward.traceparent.';

/** Stream ids are lowercase slugs, for example `bed-1`. Anchored, with one quantified class: linear on any input. */
export const StreamId = z.string().check(z.regex(/^[a-z0-9][a-z0-9-]{0,62}$/));
export type StreamId = z.infer<typeof StreamId>;

export type StreamRole = 'ingest' | 'viewer';

/**
 * One encoding of a Stream. The grid warms 360p for every Bed; Focus swaps one Bed to 720p. A closed set, so an
 * unknown rendition is a 404 at the gateway and never reaches a map key.
 */
export const Rendition = z.enum(['360p', '720p']);
export type Rendition = z.infer<typeof Rendition>;

/** The Rendition a path without a rendition segment names, so the paths without a rendition keep working. */
export const DEFAULT_RENDITION: Rendition = '360p';

const PATH_PREFIX: Record<StreamRole, string> = { ingest: '/ingest/', viewer: '/streams/' };

/** `/streams/bed-1` is 360p; any other Rendition adds a segment: `/streams/bed-1/720p`. One spelling per Rendition. */
export const streamPath = (role: StreamRole, streamId: StreamId, rendition: Rendition = DEFAULT_RENDITION): string =>
	`${PATH_PREFIX[role]}${streamId}${rendition === DEFAULT_RENDITION ? '' : `/${rendition}`}`;

/** The role, Stream id and Rendition a request path names, or `undefined` for any other path. */
export function parseStreamPath(
	pathname: string,
): { role: StreamRole; streamId: StreamId; rendition: Rendition } | undefined {
	for (const role of ['ingest', 'viewer'] as const) {
		const prefix = PATH_PREFIX[role];
		if (!pathname.startsWith(prefix)) continue;
		const rest = pathname.slice(prefix.length);
		const slash = rest.indexOf('/');
		const streamId = StreamId.safeParse(slash < 0 ? rest : rest.slice(0, slash));
		if (!streamId.success) return undefined;
		if (slash < 0) return { role, streamId: streamId.data, rendition: DEFAULT_RENDITION };
		// The default Rendition has no segment, so `/360p` is not a second spelling of it.
		const rendition = Rendition.safeParse(rest.slice(slash + 1));
		if (!rendition.success || rendition.data === DEFAULT_RENDITION) return undefined;
		return { role, streamId: streamId.data, rendition: rendition.data };
	}
	return undefined;
}

/** The H.264 codec string a Stream carries, taken from its init segment (`avc1.<profile><constraints><level>`). */
export const AvcCodec = z.string().check(z.regex(/^avc1\.[0-9A-F]{6}$/));
export type AvcCodec = z.infer<typeof AvcCodec>;

/**
 * Control messages from the gateway to a viewer. Binary messages carry media: after a `stream` message the next
 * binary message is the init segment, then fragments in order. Each fragment starts at a keyframe.
 */
export const ViewerMessage = z.discriminatedUnion('type', [
	/** A producer is live: reset the player for this codec, then append the binary messages that follow. */
	z.object({ type: z.literal('stream'), codec: AvcCodec }),
	/** No producer is live for this Stream. The gateway keeps the socket open and sends `stream` when one returns. */
	z.object({ type: z.literal('offline') }),
]);
export type ViewerMessage = z.infer<typeof ViewerMessage>;

export const encodeViewerMessage = (message: ViewerMessage): string => JSON.stringify(message);

/** The message a text frame holds, or `undefined` when it is not a valid control message. */
export function decodeViewerMessage(text: string): ViewerMessage | undefined {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		return undefined;
	}
	const parsed = ViewerMessage.safeParse(json);
	return parsed.success ? parsed.data : undefined;
}

/** The MIME type for `MediaSource.isTypeSupported` and `addSourceBuffer`. */
export const mimeTypeOf = (codec: AvcCodec): string => `video/mp4; codecs="${codec}"`;

// The patient webcam path (ADR 0015). A consultation's Stream is not a Bed: its producer is the patient's browser, so it
// has its own paths, its own map in the gateway and its own authorization (the api decides who may touch an Encounter).

/** The WebSocket subprotocol a patient's browser offers on `/upload/<encounterId>`; the gateway selects it. */
export const UPLOAD_SUBPROTOCOL = 'teleward.upload.v1';

/**
 * An Encounter id in its one canonical spelling: lowercase RFC 9562 UUID with a version 1 to 8 and an RFC variant (the api
 * generates v7 ones), so the nil and max ids are refused. Anchored, one class per position: linear on any input.
 */
export const EncounterId = z
	.string()
	.check(z.regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/));
export type EncounterId = z.infer<typeof EncounterId>;

/** The viewer Stream id a clinician's grid tile carries for a consultation. Never a gateway path: see `watchPath`. */
export const PATIENT_STREAM_PREFIX = 'patient-';
export const patientStreamId = (encounterId: EncounterId): StreamId => `${PATIENT_STREAM_PREFIX}${encounterId}`;

/** The Encounter a `patient-<uuid>` Stream id names, or `undefined` for any other id (a Bed, or a malformed one). */
export function encounterOfStreamId(streamId: string): EncounterId | undefined {
	if (!streamId.startsWith(PATIENT_STREAM_PREFIX)) return undefined;
	const encounterId = EncounterId.safeParse(streamId.slice(PATIENT_STREAM_PREFIX.length));
	return encounterId.success ? encounterId.data : undefined;
}

export type ConsultationRole = 'upload' | 'watch';
const CONSULTATION_PREFIX: Record<ConsultationRole, string> = { upload: '/upload/', watch: '/watch/' };

/** `/upload/<encounterId>` for the patient's recorder, `/watch/<encounterId>` for the clinician's tile. */
export const consultationPath = (role: ConsultationRole, encounterId: EncounterId): string =>
	`${CONSULTATION_PREFIX[role]}${encounterId}`;

/** The role and Encounter a request path names, or `undefined` for any other path (including a trailing segment). */
export function parseConsultationPath(
	pathname: string,
): { role: ConsultationRole; encounterId: EncounterId } | undefined {
	for (const role of ['upload', 'watch'] as const) {
		const prefix = CONSULTATION_PREFIX[role];
		if (!pathname.startsWith(prefix)) continue;
		const encounterId = EncounterId.safeParse(pathname.slice(prefix.length));
		return encounterId.success ? { role, encounterId: encounterId.data } : undefined;
	}
	return undefined;
}

/** The gateway path a viewer opens for a Stream id: a Bed at its Rendition, or a patient webcam by its Encounter. */
export function viewerPathOf(streamId: StreamId, rendition: Rendition = DEFAULT_RENDITION): string {
	const encounterId = encounterOfStreamId(streamId);
	return encounterId ? consultationPath('watch', encounterId) : streamPath('viewer', streamId, rendition);
}

/**
 * WebSocket close codes the gateway sends on a consultation Stream. The browser cannot read an upgrade status, so a
 * refusal after the upgrade must be a close code the client can tell apart from a dropped network (1006).
 */
/** The Encounter is no longer in progress (or the caller no longer has access): stop sending, do not reconnect. */
export const CLOSE_CONSULTATION_ENDED = 4001;
/** The access token expired while the consultation went on. Sign in again; do not reconnect with the same token. */
export const CLOSE_SESSION_EXPIRED = 4002;
/**
 * A newer upload of the same Encounter took over (the patient shares from another tab or device), so this one is stale.
 * Its own code, never 1001 (going away): the client must not reconnect on it, or two tabs would replace each other forever.
 */
export const CLOSE_UPLOAD_REPLACED = 4003;
