import { ROUTE_IDS } from '@teleward/monitoring-protocol';
import type { RouteConfigEntry } from '@react-router/dev/routes';
import { describe, expect, it } from 'vitest';
import routes from '../routes';
import { WEB_VITALS } from './web-vitals';
import { WEB_VITAL_BOUNDARIES } from '@teleward/monitoring-protocol';

/** The id React Router gives a route: its file below `app/`, without the extension. */
const idOf = (entry: RouteConfigEntry) => entry.file.replace(/\.[jt]sx?$/, '');

// The api proxy answers for the api and never renders a page, so no Web Vital names it.
const isPage = (entry: RouteConfigEntry) => entry.file !== 'routes/api-proxy.tsx';

function ids(entries: readonly RouteConfigEntry[]): string[] {
	return entries.filter(isPage).flatMap((entry) => [idOf(entry), ...ids(entry.children ?? [])]);
}

describe('the route ids the api accepts', () => {
	it('are root plus every route of routes.ts, so a new route fails here until the list knows it', async () => {
		const configured = await routes;
		expect([...ids(configured), 'root'].toSorted()).toEqual([...ROUTE_IDS].toSorted());
	});
});

describe('the Web Vital instruments', () => {
	it('record with the bounds the api accepts', () => {
		expect(Object.fromEntries(Object.values(WEB_VITALS).map((v) => [v.instrument, [...v.boundaries]]))).toEqual(
			Object.fromEntries(Object.entries(WEB_VITAL_BOUNDARIES).map(([k, v]) => [k, [...v]])),
		);
	});
});
