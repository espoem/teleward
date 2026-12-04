import {
	AggregationTemporality,
	InMemoryMetricExporter,
	MeterProvider,
	PeriodicExportingMetricReader,
	type HistogramMetricData,
} from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { MetricWithAttribution } from 'web-vitals/attribution';
import { describe, expect, it } from 'vitest';
import { createVitalsRecorder } from './vitals-recorder';
import { ROUTE_ATTRIBUTE, WEB_VITALS } from './web-vitals';

function setup(route = 'routes/directory/detail') {
	const metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
	const reader = new PeriodicExportingMetricReader({ exporter: metricExporter, exportIntervalMillis: 3_600_000 });
	const meterProvider = new MeterProvider({ readers: [reader] });
	const spanExporter = new InMemorySpanExporter();
	const tracerProvider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })] });
	const record = createVitalsRecorder({
		meter: meterProvider.getMeter('test'),
		tracer: tracerProvider.getTracer('test'),
		route,
	});
	const histograms = async () => {
		await meterProvider.forceFlush();
		return metricExporter
			.getMetrics()
			.flatMap((batch) => batch.scopeMetrics.flatMap((scope) => scope.metrics))
			.filter((metric): metric is HistogramMetricData => 'dataPoints' in metric);
	};
	const spans = async () => {
		await tracerProvider.forceFlush();
		return spanExporter.getFinishedSpans();
	};
	return { record, histograms, spans };
}

const lcp = {
	name: 'LCP',
	value: 2100,
	rating: 'good',
	delta: 2100,
	id: 'v6-1',
	entries: [],
	navigationType: 'navigate',
	navigationId: 0,
	attribution: {
		target: '#patient-name-secret',
		url: 'https://example.invalid/hero.jpg?token=secret',
		timeToFirstByte: 120,
		resourceLoadDelay: 30,
		resourceLoadDuration: 400,
		elementRenderDelay: 50,
	},
} as unknown as MetricWithAttribution;

describe('createVitalsRecorder', () => {
	it('records one histogram point per report, labelled with the route only', async () => {
		const { record, histograms } = setup();
		record(lcp);
		const [metric] = await histograms();
		expect(metric!.descriptor.name).toBe('teleward.web_vital.lcp');
		expect(metric!.dataPoints).toHaveLength(1);
		const point = metric!.dataPoints[0]!;
		expect(point.attributes).toEqual({ [ROUTE_ATTRIBUTE]: 'routes/directory/detail' });
		expect(point.value.sum).toBe(2100);
		expect(point.value.count).toBe(1);
	});

	it.each(Object.entries(WEB_VITALS))('buckets %s with its own boundaries', async (name, vital) => {
		const { record, histograms } = setup();
		record({ ...lcp, name, value: vital.boundaries[0]! } as unknown as MetricWithAttribution);
		const [metric] = await histograms();
		expect(metric!.dataPoints[0]!.value.buckets.boundaries).toEqual([...vital.boundaries]);
	});

	it('keeps CLS values between 0 and 1 apart (the default boundaries would put all of them in one bucket)', async () => {
		const { record, histograms } = setup();
		for (const value of [0.02, 0.08, 0.3]) {
			record({ ...lcp, name: 'CLS', value, attribution: {} } as unknown as MetricWithAttribution);
		}
		const [metric] = await histograms();
		const { counts } = metric!.dataPoints[0]!.value.buckets;
		expect(counts.filter((count) => count > 0).length).toBe(3);
	});

	it('puts the rating and the attribution phases on a span, and never a selector or a URL', async () => {
		const { record, spans } = setup();
		record(lcp);
		const [span] = await spans();
		expect(span!.name).toBe('web_vital LCP');
		expect(span!.attributes).toMatchObject({
			'web_vital.rating': 'good',
			'web_vital.value': 2100,
			[ROUTE_ATTRIBUTE]: 'routes/directory/detail',
			'web_vital.attribution.resourceLoadDuration': 400,
		});
		expect(JSON.stringify(span!.attributes)).not.toMatch(/secret|hero\.jpg|patient-name/);
	});

	it('drops attribution values that are not numbers or short strings', async () => {
		const { record, spans } = setup();
		record({
			...lcp,
			name: 'INP',
			attribution: {
				inputDelay: Number.NaN,
				processingDuration: 'x'.repeat(33),
				interactionType: 'pointer',
				loadState: {},
			},
		} as unknown as MetricWithAttribution);
		const attributes = (await spans())[0]!.attributes;
		expect(Object.keys(attributes).filter((key) => key.startsWith('web_vital.attribution.'))).toEqual([
			'web_vital.attribution.interactionType',
		]);
	});
});
