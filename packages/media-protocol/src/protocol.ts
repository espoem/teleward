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

/** The Rendition a path without a rendition segment names, so the ticket 10 paths keep working. */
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
