import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { BEARER_SUBPROTOCOL_PREFIX, VIEWER_SUBPROTOCOL } from '@teleward/media-protocol';
import * as z from 'zod/mini';

/** A compact JWT: three base64url segments. The classes exclude `.`, so the pattern is linear on any input. */
const CompactJwt = z.string().check(z.maxLength(8192), z.regex(/^[\w-]+\.[\w-]+\.[\w-]+$/));
const BearerHeader = z.string().check(z.maxLength(1024), z.regex(/^Bearer [\w.~+/-]+=*$/i));

/** The access token a viewer offered as a `teleward.bearer.<jwt>` subprotocol, or undefined unless it is well formed. */
export function viewerTokenOf(request: IncomingMessage): string | undefined {
	const header = request.headers['sec-websocket-protocol'];
	if (typeof header !== 'string') return undefined;
	const offered = header.split(',').map((part) => part.trim());
	if (!offered.includes(VIEWER_SUBPROTOCOL)) return undefined;
	const bearers = offered.filter((protocol) => protocol.startsWith(BEARER_SUBPROTOCOL_PREFIX));
	if (bearers.length !== 1) return undefined;
	const parsed = CompactJwt.safeParse(bearers[0]!.slice(BEARER_SUBPROTOCOL_PREFIX.length));
	return parsed.success ? parsed.data : undefined;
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
