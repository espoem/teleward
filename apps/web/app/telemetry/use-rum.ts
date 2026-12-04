import { useEffect, useRef } from 'react';
import { useMatches } from 'react-router';
import { loadRumConfig } from './rum-config';

let started: Promise<unknown> | undefined;

/** Resolves when the browser has nothing better to do, so the OTel bundle never competes with the first paint. */
const whenIdle = () =>
	new Promise<void>((resolve) =>
		typeof requestIdleCallback === 'function' ? requestIdleCallback(() => resolve()) : setTimeout(resolve, 1),
	);

/**
 * Starts RUM once per page load, on the client, if this load is sampled. The OTel code is a separate chunk that a
 * page with sampling off (tests, Lighthouse) never downloads. A bad setting or a failed start disables RUM and never
 * breaks the page.
 */
function startRumOnce(route: string): void {
	if (started) return;
	started = (async () => {
		const config = loadRumConfig();
		if (config.sampleRate <= 0) return;
		await whenIdle();
		const { startRum } = await import('./rum');
		return startRum({ ...config, route });
	})().catch(() => {
		console.warn('Real-user monitoring did not start.');
	});
}

/** Calls `startRumOnce` with the route the page loaded on; later navigations do not rename the page load. */
export function useRum(): void {
	const landingRoute = useRef(useMatches().at(-1)?.id ?? 'root');
	useEffect(() => startRumOnce(landingRoute.current), []);
}
