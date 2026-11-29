import type { AvcCodec } from '@teleward/media-protocol';
import { encodeViewerMessage } from '@teleward/media-protocol';
import { WebSocket } from 'ws';

/** Close code 1013 "try again later": the viewer was too slow, and reconnecting starts it at the live edge. */
const CLOSE_TOO_SLOW = 1013;

/**
 * One Stream: the producer that feeds it, the viewers that watch it, and the two things a late joiner needs: the
 * init segment and the last GOP. Fragments are whole GOPs that start at a keyframe (the producer contract in
 * fmp4.ts), so a viewer that joins between two fragments decodes from its first byte.
 */
export class LiveStream {
	readonly #viewers = new Set<WebSocket>();
	readonly #maxBufferedBytes: number;
	#producer: WebSocket | undefined;
	#init: { bytes: Buffer; codec: AvcCodec } | undefined;
	#lastGop: Buffer | undefined;

	constructor(maxBufferedBytes: number) {
		this.#maxBufferedBytes = maxBufferedBytes;
	}

	get isIdle(): boolean {
		return this.#viewers.size === 0 && this.#producer === undefined;
	}

	/** Sends the current state in one synchronous run, then joins the fan-out: no gap and no duplicate fragment. */
	addViewer(viewer: WebSocket): void {
		this.#viewers.add(viewer);
		if (this.#init) {
			this.#send(viewer, encodeViewerMessage({ type: 'stream', codec: this.#init.codec }));
			this.#send(viewer, this.#init.bytes);
			if (this.#lastGop) this.#send(viewer, this.#lastGop);
		} else {
			this.#send(viewer, encodeViewerMessage({ type: 'offline' }));
		}
	}

	removeViewer(viewer: WebSocket): void {
		this.#viewers.delete(viewer);
	}

	/** Makes `producer` the live source. A producer that was live is returned so the caller can close it. */
	attachProducer(producer: WebSocket): WebSocket | undefined {
		const replaced = this.#producer;
		this.#producer = producer;
		// The replaced producer's timeline ends here; its cached video must not reach a viewer that joins now.
		if (replaced) this.#reset();
		return replaced;
	}

	isProducer(socket: WebSocket): boolean {
		return this.#producer === socket;
	}

	/** Called when a producer's socket closed or sent bad media. A replaced producer is ignored. */
	detachProducer(producer: WebSocket): void {
		if (this.#producer !== producer) return;
		this.#producer = undefined;
		this.#reset();
	}

	/** A producer's init segment starts a new timeline: every viewer resets its player and appends it. */
	publishInit(init: { bytes: Buffer; codec: AvcCodec }): void {
		this.#init = init;
		this.#lastGop = undefined;
		for (const viewer of this.#viewers) {
			this.#send(viewer, encodeViewerMessage({ type: 'stream', codec: init.codec }));
			this.#send(viewer, init.bytes);
		}
	}

	publishFragment(fragment: Buffer): void {
		if (!this.#init) return;
		this.#lastGop = fragment;
		for (const viewer of this.#viewers) {
			if (viewer.bufferedAmount > this.#maxBufferedBytes) {
				viewer.close(CLOSE_TOO_SLOW, 'viewer too slow');
				this.#viewers.delete(viewer);
			} else {
				this.#send(viewer, fragment);
			}
		}
	}

	#reset(): void {
		this.#init = undefined;
		this.#lastGop = undefined;
		for (const viewer of this.#viewers) this.#send(viewer, encodeViewerMessage({ type: 'offline' }));
	}

	/**
	 * Sends to one viewer without letting its failure reach the producer's message handler or the other viewers. A
	 * socket that is not open, or whose send throws, is cut off; it reconnects at the live edge.
	 */
	#send(viewer: WebSocket, data: string | Buffer): void {
		try {
			if (viewer.readyState !== WebSocket.OPEN) throw new Error('viewer socket is not open');
			viewer.send(data);
		} catch {
			this.#viewers.delete(viewer);
			viewer.terminate();
		}
	}
}
