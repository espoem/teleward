import { type RouteConfig, index, route } from '@react-router/dev/routes';

export default [
	index('routes/home.tsx'),
	route('auth/callback', 'routes/callback.tsx'),
	route('signed-in', 'routes/signed-in.tsx', [
		index('routes/stations.tsx'),
		route('patients', 'routes/patients.tsx'),
		route('alerts', 'routes/alerts.tsx'),
	]),
] satisfies RouteConfig;
