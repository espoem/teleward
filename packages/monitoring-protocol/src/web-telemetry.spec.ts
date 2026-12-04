import { OTHER_ROUTE, ROUTE_IDS, routeLabel, WEB_VITAL_BOUNDARIES, WEB_VITAL_INSTRUMENTS } from './web-telemetry.js';

describe('routeLabel', () => {
	it.each(ROUTE_IDS)('keeps the known route %s', (id) => expect(routeLabel(id)).toBe(id));

	it.each(['routes/atk0', 'routes/home ', 'ROUTES/home', '', 'routes/', '__proto__', 'constructor', 'toString'])(
		'maps %j to other',
		(id) => expect(routeLabel(id)).toBe(OTHER_ROUTE),
	);
});

describe('WEB_VITAL_BOUNDARIES', () => {
	it.each(WEB_VITAL_INSTRUMENTS)('%s has strictly increasing bounds', (name) => {
		const bounds = WEB_VITAL_BOUNDARIES[name];
		expect(bounds.length).toBeGreaterThan(0);
		for (let i = 1; i < bounds.length; i++) expect(bounds[i]).toBeGreaterThan(bounds[i - 1]!);
	});
});
