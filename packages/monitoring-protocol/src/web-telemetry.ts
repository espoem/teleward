// What the browser reports and the api accepts, in one place: the web app records with these instruments and bounds,
// and the api's RUM endpoint admits nothing else. A change here moves both sides at once.

/** The explicit histogram bounds of each Web Vital instrument. Each includes the web.dev "good" and "poor" thresholds. */
export const WEB_VITAL_BOUNDARIES = {
	'teleward.web_vital.lcp': [250, 500, 1000, 1500, 2000, 2500, 3000, 4000, 6000, 10_000],
	'teleward.web_vital.inp': [50, 100, 150, 200, 300, 400, 500, 750, 1000, 2000],
	'teleward.web_vital.cls': [0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.5, 1],
	'teleward.web_vital.ttfb': [100, 200, 400, 800, 1200, 1800, 3000, 5000],
	'teleward.web_vital.fcp': [250, 500, 1000, 1800, 2400, 3000, 5000],
} as const;

export type WebVitalInstrument = keyof typeof WEB_VITAL_BOUNDARIES;

export const WEB_VITAL_INSTRUMENTS = Object.keys(WEB_VITAL_BOUNDARIES) as [WebVitalInstrument, ...WebVitalInstrument[]];

/**
 * The React Router route ids of apps/web/app/routes.ts: `root` and `routes/<file without extension>`. The metric
 * label `teleward.route` is one of these or `other`, so its cardinality is fixed. `apps/web` has a test that fails
 * when this list and `routes.ts` differ.
 */
export const ROUTE_IDS = [
	'root',
	'routes/home',
	'routes/callback',
	'routes/signed-in',
	'routes/stations',
	'routes/patients',
	'routes/alerts',
	'routes/schedule',
	'routes/appointment',
	'routes/consultation',
	'routes/directory/index',
	'routes/directory/detail',
	'routes/sitemap',
	'routes/sitemap-file',
	'routes/robots',
] as const;

/** The one metric label: a route id from `ROUTE_IDS` (or `other`), never a URL. */
export const ROUTE_ATTRIBUTE = 'teleward.route';

/** The label value for a route the api does not know. */
export const OTHER_ROUTE = 'other';

const KNOWN_ROUTES: ReadonlySet<string> = new Set(ROUTE_IDS);

/** A reported route id as the label to store: itself when known, `other` otherwise. */
export function routeLabel(reported: string): string {
	return KNOWN_ROUTES.has(reported) ? reported : OTHER_ROUTE;
}
