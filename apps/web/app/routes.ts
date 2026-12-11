import { type RouteConfig, index, route } from '@react-router/dev/routes';
import { API_PATHS } from './api-paths';

export default [
	index('routes/home.tsx'),
	route('auth/callback', 'routes/callback.tsx'),
	route('signed-in', 'routes/signed-in.tsx', [
		index('routes/stations.tsx'),
		route('patients', 'routes/patients.tsx'),
		route('alerts', 'routes/alerts.tsx'),
		route('schedule', 'routes/schedule.tsx'),
		route('appointments/:id', 'routes/appointment.tsx'),
		route('consultations/:encounterId', 'routes/consultation.tsx'),
	]),
	route(':lang/directory', 'routes/directory/index.tsx'),
	route(':lang/directory/:id', 'routes/directory/detail.tsx'),
	route('sitemap.xml', 'routes/sitemap.tsx'),
	route('sitemap/:page', 'routes/sitemap-file.tsx'),
	route('robots.txt', 'routes/robots.tsx'),
	...API_PATHS.map((path) => route(`${path.slice(1)}/*`, 'routes/api-proxy.tsx', { id: `api-proxy${path}` })),
] satisfies RouteConfig;
