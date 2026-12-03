import type { Metric } from 'web-vitals';

export type VitalName = Metric['name'];

interface VitalDefinition {
	/** The OTel instrument name; Prometheus shows it as `teleward_web_vital_<name>[_milliseconds]_bucket`. */
	instrument: string;
	unit: 'ms' | '1';
	description: string;
	/**
	 * Histogram bucket boundaries. Each includes the "good" and "poor" thresholds of the metric (web.dev), so a p75
	 * read from the buckets never hides which side of a threshold it is on. The default OTel boundaries (0 to 10 000) are
	 * useless for CLS, which lives between 0 and 1.
	 */
	boundaries: number[];
}

export const WEB_VITALS = {
	LCP: {
		instrument: 'teleward.web_vital.lcp',
		unit: 'ms',
		description: 'Largest Contentful Paint of a page load.',
		boundaries: [250, 500, 1000, 1500, 2000, 2500, 3000, 4000, 6000, 10_000],
	},
	INP: {
		instrument: 'teleward.web_vital.inp',
		unit: 'ms',
		description: 'Interaction to Next Paint of a page load.',
		boundaries: [50, 100, 150, 200, 300, 400, 500, 750, 1000, 2000],
	},
	CLS: {
		instrument: 'teleward.web_vital.cls',
		unit: '1',
		description: 'Cumulative Layout Shift of a page load.',
		boundaries: [0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.5, 1],
	},
	TTFB: {
		instrument: 'teleward.web_vital.ttfb',
		unit: 'ms',
		description: 'Time to First Byte of a page load.',
		boundaries: [100, 200, 400, 800, 1200, 1800, 3000, 5000],
	},
	FCP: {
		instrument: 'teleward.web_vital.fcp',
		unit: 'ms',
		description: 'First Contentful Paint of a page load.',
		boundaries: [250, 500, 1000, 1800, 2400, 3000, 5000],
	},
} as const satisfies Record<VitalName, VitalDefinition>;

/** The metric attribute that names the page: a React Router route id, never a URL. */
export const ROUTE_ATTRIBUTE = 'teleward.route';
