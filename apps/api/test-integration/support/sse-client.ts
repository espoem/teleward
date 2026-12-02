import { createParser, type EventSourceMessage } from 'eventsource-parser';

export interface SseStream {
	status: number;
	headers: Headers;
	/** Every message received so far, in order. */
	events: EventSourceMessage[];
	/** Every comment line (heartbeats) received so far. */
	comments: string[];
	/** Resolves with the messages once `count` have arrived, or rejects after `timeoutMs`. */
	until(count: number, timeoutMs?: number): Promise<EventSourceMessage[]>;
	close(): void;
}

/** A fetch-based SSE client: the token travels in the Authorization header, as the dashboard sends it. */
export async function openStream(base: string, stationId: string, headers: Record<string, string>): Promise<SseStream> {
	return openStreamAt(base, `/stations/${stationId}/events`, headers);
}

/** The same client for any stream path, such as a WaitingRoom. */
export async function openStreamAt(base: string, path: string, headers: Record<string, string>): Promise<SseStream> {
	const controller = new AbortController();
	const response = await fetch(`${base}${path}`, { headers, signal: controller.signal });
	const events: EventSourceMessage[] = [];
	const comments: string[] = [];
	const parser = createParser({
		onEvent: (event) => events.push(event),
		onComment: (comment) => comments.push(comment),
	});
	if (response.ok && response.body) {
		const decoder = new TextDecoder();
		void (async () => {
			try {
				for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
					parser.feed(decoder.decode(chunk, { stream: true }));
				}
			} catch {
				// The test closed the stream.
			}
		})();
	}
	return {
		status: response.status,
		headers: response.headers,
		events,
		comments,
		async until(count, timeoutMs = 8000) {
			const deadline = Date.now() + timeoutMs;
			while (events.length < count) {
				if (Date.now() > deadline) throw new Error(`timed out: ${events.length} of ${count} events arrived`);
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			return events.slice(0, count);
		},
		close: () => controller.abort(),
	};
}
