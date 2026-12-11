/**
 * The api paths the browser calls on the web's own origin (no CORS). The web server forwards them to the api
 * (`routes/api-proxy.tsx`); the Helm HTTPRoute sends the same prefixes to the api before they reach the web.
 */
export const API_PATHS = ['/graphql', '/stations', '/appointments', '/fhir', '/rum'] as const;
