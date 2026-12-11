import { forwardToApi } from '~/api-proxy.server';
import { directoryEnv } from '~/directory/env.server';

// The api paths of `~/api-paths`: the browser calls them on this origin and the server forwards them to the api.
// Not an ALB rule, because Express moves the api between two target groups on every deployment (docs/adr/0016).
export const loader = ({ request }: { request: Request }) => forwardToApi(request, directoryEnv.apiUrl);
export const action = loader;
