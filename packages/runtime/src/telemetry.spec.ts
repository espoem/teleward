import { describe, expect, it } from 'vitest';
import { startNodeTelemetry } from './telemetry.js';

describe('startNodeTelemetry', () => {
	it('starts nothing without a collector endpoint', () => {
		expect(() => startNodeTelemetry('test', [], {})).not.toThrow();
	});

	it.each(['2', '-0.1', 'many'])('refuses the remote parent sample ratio %s before it starts the SDK', (ratio) => {
		expect(() =>
			startNodeTelemetry('test', [], {
				OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1',
				OTEL_REMOTE_PARENT_SAMPLE_RATIO: ratio,
			}),
		).toThrow(/Too|Invalid|expected|number/i);
	});
});
