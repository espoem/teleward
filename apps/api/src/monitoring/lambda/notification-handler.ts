export interface SqsRecord {
	messageId: string;
	body: string;
}

export interface SqsEvent {
	Records: SqsRecord[];
}

export interface BatchItemFailure {
	itemIdentifier: string;
}

export interface BatchResponse {
	batchItemFailures: BatchItemFailure[];
}

const processed = new Set<string>();

export function resetProcessedEvents(): void {
	processed.clear();
}

export function isProcessed(eventId: string): boolean {
	return processed.has(eventId);
}

export async function handleNotification(record: SqsRecord): Promise<void> {
	let body: unknown;
	try {
		body = JSON.parse(record.body);
	} catch {
		throw new Error('poison message: body is not JSON');
	}
	const eventId = extractEventId(body);
	if (!eventId) throw new Error('poison message: missing event id');
	if (processed.has(eventId)) return; // idempotent: duplicate delivery
	// Simulate notification delivery (log only; no external call in tests).
	processed.add(eventId);
}

export async function handler(event: SqsEvent): Promise<BatchResponse> {
	const failures: BatchItemFailure[] = [];
	for (const record of event.Records ?? []) {
		try {
			await handleNotification(record);
		} catch {
			failures.push({ itemIdentifier: record.messageId });
		}
	}
	return { batchItemFailures: failures };
}

function extractEventId(body: unknown): string | null {
	if (typeof body !== 'object' || body === null) return null;
	const candidate = body as Record<string, unknown>;
	// EventBridge event: id at top level; CloudEvent: id at top level; nested detail may carry id.
	if (typeof candidate.id === 'string' && candidate.id.length > 0) return candidate.id;
	const detail = candidate.detail;
	if (typeof detail === 'object' && detail !== null) {
		const d = detail as Record<string, unknown>;
		if (typeof d.id === 'string' && d.id.length > 0) return d.id;
	}
	return null;
}
