import * as z from 'zod/mini';

/** The media-gateway's WebSocket origin. Plain `ws:` is for the local stack only; deployments set a `wss:` URL. */
const MediaEnv = z.object({
	VITE_MEDIA_GATEWAY_URL: z.prefault(z.url({ protocol: /^wss?$/ }), 'ws://127.0.0.1:8090'),
	/** Reconnects of a dropped webcam upload before the patient sees "failed". Backoff doubles from 500 ms up to the delay cap. */
	VITE_WEBCAM_RECONNECT_ATTEMPTS: z.prefault(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(60)), 6),
	VITE_WEBCAM_RECONNECT_MAX_DELAY_MS: z.prefault(
		z.coerce.number().check(z.int(), z.minimum(500), z.maximum(60_000)),
		8000,
	),
});

export const mediaGatewayUrl = (): string => z.parse(MediaEnv, import.meta.env).VITE_MEDIA_GATEWAY_URL;

/** The webcam reconnect budget: 6 attempts capped at 8 s is about 30 s of lost network. */
export function webcamReconnect(): { attempts: number; maxDelayMs: number } {
	const env = z.parse(MediaEnv, import.meta.env);
	return { attempts: env.VITE_WEBCAM_RECONNECT_ATTEMPTS, maxDelayMs: env.VITE_WEBCAM_RECONNECT_MAX_DELAY_MS };
}
