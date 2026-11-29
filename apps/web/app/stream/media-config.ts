import * as z from 'zod/mini';

/** The media-gateway's WebSocket origin. Plain `ws:` is for the local stack only; deployments set a `wss:` URL. */
const MediaEnv = z.object({
	VITE_MEDIA_GATEWAY_URL: z.prefault(z.url({ protocol: /^wss?$/ }), 'ws://localhost:8090'),
});

export const mediaGatewayUrl = (): string => z.parse(MediaEnv, import.meta.env).VITE_MEDIA_GATEWAY_URL;
