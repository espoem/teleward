import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import * as z from 'zod/mini';

/** One exported span, flattened from the OTLP/JSON `resourceSpans` tree. */
export interface ReceivedSpan {
	service: string;
	traceId: string;
	spanId: string;
	parentSpanId: string | undefined;
	name: string;
	/** The API's `SpanKind` (internal 0 ... consumer 4); OTLP numbers its kinds from 1 and `kind` here is shifted back. */
	kind: number;
	attributes: Record<string, unknown>;
}

const KeyValue = z.looseObject({ key: z.string(), value: z.looseObject({}) });
const Payload = z.looseObject({
	resourceSpans: z.array(
		z.looseObject({
			resource: z.optional(z.looseObject({ attributes: z.optional(z.array(KeyValue)) })),
			scopeSpans: z.array(
				z.looseObject({
					spans: z.array(
						z.looseObject({
							traceId: z.string(),
							spanId: z.string(),
							parentSpanId: z.optional(z.string()),
							name: z.string(),
							kind: z.optional(z.number()),
							attributes: z.optional(z.array(KeyValue)),
						}),
					),
				}),
			),
		}),
	),
});

/** The JSON form of an OTLP `AnyValue` holds one of these keys. */
const plain = (value: Record<string, unknown>): unknown =>
	value['stringValue'] ?? value['intValue'] ?? value['boolValue'] ?? value['doubleValue'];

export interface OtlpReceiver {
	/** `http://127.0.0.1:<port>`: the value of OTEL_EXPORTER_OTLP_ENDPOINT. */
	endpoint: string;
	spans(): ReceivedSpan[];
	stop(): Promise<void>;
}

/** A local OTLP/HTTP (JSON) trace collector: the stand-in for the Grafana LGTM collector in a seam test. */
export async function startOtlpReceiver(): Promise<OtlpReceiver> {
	const received: ReceivedSpan[] = [];
	const server: Server = createServer(async (req, res) => {
		const text = (await buffer(req)).toString('utf8');
		let json: unknown;
		try {
			json = JSON.parse(text);
		} catch {
			json = undefined;
		}
		const parsed = Payload.safeParse(json);
		res.setHeader('content-type', 'application/json');
		res.statusCode = parsed.success && req.url?.endsWith('/v1/traces') ? 200 : 400;
		res.end('{}');
		if (!parsed.success || res.statusCode !== 200) return;
		for (const resource of parsed.data.resourceSpans) {
			const service = String(
				plain(resource.resource?.attributes?.find((a) => a.key === 'service.name')?.value ?? {}) ?? '',
			);
			for (const scope of resource.scopeSpans) {
				for (const span of scope.spans) {
					received.push({
						service,
						traceId: span.traceId,
						spanId: span.spanId,
						parentSpanId: span.parentSpanId || undefined,
						name: span.name,
						kind: (span.kind ?? 1) - 1,
						attributes: Object.fromEntries((span.attributes ?? []).map((a) => [a.key, plain(a.value)])),
					});
				}
			}
		}
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		spans: () => received,
		stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}
