import type { Meter, Tracer } from '@opentelemetry/api';
import type { MetricWithAttribution } from 'web-vitals/attribution';
import { ROUTE_ATTRIBUTE, WEB_VITALS, type VitalName } from './web-vitals';

/**
 * The attribution fields that are numbers (phase durations in ms) or fixed enums. Selectors (`target`), URLs and
 * performance entries are left out: they are unbounded, may hold page content, and the api would have to scrub them.
 */
const ATTRIBUTION_FIELDS: Record<VitalName, readonly string[]> = {
	LCP: ['timeToFirstByte', 'resourceLoadDelay', 'resourceLoadDuration', 'elementRenderDelay'],
	INP: ['inputDelay', 'processingDuration', 'presentationDelay', 'interactionType', 'loadState'],
	CLS: ['loadState'],
	FCP: ['timeToFirstByte', 'firstByteToFCP', 'loadState'],
	TTFB: ['waitingDuration', 'cacheDuration', 'dnsDuration', 'connectionDuration', 'requestDuration'],
};

function attributionOf(metric: MetricWithAttribution): Record<string, number | string> {
	const source = metric.attribution as unknown as Record<string, unknown>;
	const picked: Record<string, number | string> = {};
	for (const field of ATTRIBUTION_FIELDS[metric.name]) {
		const value = source[field];
		if (typeof value === 'number' && Number.isFinite(value)) picked[`web_vital.attribution.${field}`] = value;
		else if (typeof value === 'string' && value.length <= 32) picked[`web_vital.attribution.${field}`] = value;
	}
	return picked;
}

/**
 * Turns Web Vitals reports into OTel data. The metric is one histogram point per page load, labelled with the route
 * only (the one label a p75 per route needs, and a bounded one). The span carries the rating, the navigation type and
 * the attribution phases, which are for reading one slow load, not for aggregating.
 */
export function createVitalsRecorder(options: { meter: Meter; tracer: Tracer; route: string }) {
	const histograms = Object.fromEntries(
		Object.entries(WEB_VITALS).map(([name, vital]) => [
			name,
			options.meter.createHistogram(vital.instrument, {
				unit: vital.unit,
				description: vital.description,
				advice: { explicitBucketBoundaries: [...vital.boundaries] },
			}),
		]),
	);
	return function record(metric: MetricWithAttribution): void {
		histograms[metric.name]!.record(metric.value, { [ROUTE_ATTRIBUTE]: options.route });
		options.tracer
			.startSpan(`web_vital ${metric.name}`, {
				attributes: {
					'web_vital.name': metric.name,
					'web_vital.value': metric.value,
					'web_vital.rating': metric.rating,
					'web_vital.navigation_type': metric.navigationType,
					[ROUTE_ATTRIBUTE]: options.route,
					...attributionOf(metric),
				},
			})
			.end();
	};
}
