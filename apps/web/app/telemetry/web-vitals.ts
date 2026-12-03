import { ROUTE_ATTRIBUTE, WEB_VITAL_BOUNDARIES } from '@teleward/monitoring-protocol';
import type { Metric } from 'web-vitals';

export { ROUTE_ATTRIBUTE };

export type VitalName = Metric['name'];

interface VitalDefinition {
	/** The OTel instrument name; Prometheus shows it as `teleward_web_vital_<name>[_milliseconds]_bucket`. */
	instrument: string;
	unit: 'ms' | '1';
	description: string;
	/**
	 * Histogram bucket boundaries, shared with the api (`@teleward/monitoring-protocol`), which accepts no others. Each includes the "good" and "poor" thresholds of the metric (web.dev), so a p75
	 * read from the buckets never hides which side of a threshold it is on. The default OTel boundaries (0 to 10 000) are
	 * useless for CLS, which lives between 0 and 1.
	 */
	boundaries: readonly number[];
}

export const WEB_VITALS = {
	LCP: {
		instrument: 'teleward.web_vital.lcp',
		unit: 'ms',
		description: 'Largest Contentful Paint of a page load.',
		boundaries: WEB_VITAL_BOUNDARIES['teleward.web_vital.lcp'],
	},
	INP: {
		instrument: 'teleward.web_vital.inp',
		unit: 'ms',
		description: 'Interaction to Next Paint of a page load.',
		boundaries: WEB_VITAL_BOUNDARIES['teleward.web_vital.inp'],
	},
	CLS: {
		instrument: 'teleward.web_vital.cls',
		unit: '1',
		description: 'Cumulative Layout Shift of a page load.',
		boundaries: WEB_VITAL_BOUNDARIES['teleward.web_vital.cls'],
	},
	TTFB: {
		instrument: 'teleward.web_vital.ttfb',
		unit: 'ms',
		description: 'Time to First Byte of a page load.',
		boundaries: WEB_VITAL_BOUNDARIES['teleward.web_vital.ttfb'],
	},
	FCP: {
		instrument: 'teleward.web_vital.fcp',
		unit: 'ms',
		description: 'First Contentful Paint of a page load.',
		boundaries: WEB_VITAL_BOUNDARIES['teleward.web_vital.fcp'],
	},
} as const satisfies Record<VitalName, VitalDefinition>;
