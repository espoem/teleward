import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { BEARER_SUBPROTOCOL_PREFIX, TRACEPARENT_SUBPROTOCOL_PREFIX } from '@teleward/media-protocol';
import * as z from 'zod/mini';

/** A compact JWT: three base64url segments. The classes exclude `.`, so the pattern is linear on any input. */
const CompactJwt = z.string().check(z.maxLength(8192), z.regex(/^[\w-]+\.[\w-]+\.[\w-]+$/));
const BearerHeader = z.string().check(z.maxLength(1024), z.regex(/^Bearer [\x21-\x7e]+$/i));

/**
 * The access token a browser offered as a `teleward.bearer.<jwt>` subprotocol next to `protocol`, or undefined unless
 * it is well formed. A viewer offers the viewer subprotocol and an uploader the upload one, so a token meant for one
 * cannot open the other by accident.
 */
export function bearerTokenOf(request: IncomingMessage, protocol: string): string | undefined {
	const header = request.headers['sec-websocket-protocol'];
	if (typeof header !== 'string') return undefined;
	const offered = header.split(',').map((part) => part.trim());
	if (!offered.includes(protocol)) return undefined;
	const bearers = offered.filter((offer) => offer.startsWith(BEARER_SUBPROTOCOL_PREFIX));
	if (bearers.length !== 1) return undefined;
	const parsed = CompactJwt.safeParse(bearers[0]!.slice(BEARER_SUBPROTOCOL_PREFIX.length));
	return parsed.success ? parsed.data : undefined;
}

/**
 * The `traceparent` a client offered as a `teleward.traceparent.<value>` subprotocol, or undefined when it offered none
 * or more than one. The value is not checked here: `startConnectionSpan` validates it with the `Traceparent` schema.
 */
export function traceparentOf(request: IncomingMessage): string | undefined {
	const header = request.headers['sec-websocket-protocol'];
	if (typeof header !== 'string') return undefined;
	const offers = header
		.split(',')
		.map((part) => part.trim())
		.filter((offer) => offer.startsWith(TRACEPARENT_SUBPROTOCOL_PREFIX));
	return offers.length === 1 ? offers[0]!.slice(TRACEPARENT_SUBPROTOCOL_PREFIX.length) : undefined;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** True when the request carries the producer secret. Hashing first gives timingSafeEqual equal-length inputs. */
export function isProducer(request: IncomingMessage, ingestToken: string): boolean {
	const header = request.headers.authorization;
	if (typeof header !== 'string') return false;
	const parsed = BearerHeader.safeParse(header);
	if (!parsed.success) return false;
	return timingSafeEqual(digest(parsed.data.slice('Bearer '.length)), digest(ingestToken));
}
