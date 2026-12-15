import { loadSimConfig } from './config.js';

const token = 'x'.repeat(32);

describe('loadSimConfig', () => {
	it('defaults to one Bed on the local gateway, with ffmpeg in a container', () => {
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token })).toEqual({
			gatewayUrl: 'ws://127.0.0.1:8090',
			ingestToken: token,
			streamIds: ['bed-1'],
			renditions: ['360p', '720p'],
			engine: 'docker',
			ffmpegMode: 'container',
			distinct: false,
		});
	});

	it('enables distinct streams when STREAM_SIM_DISTINCT=true', () => {
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token, STREAM_SIM_DISTINCT: 'true' }).distinct).toBe(true);
	});

	it('reads a list of Beds and trims them', () => {
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token, STREAM_IDS: 'bed-1, bed-2 ,bed-3' }).streamIds).toEqual([
			'bed-1',
			'bed-2',
			'bed-3',
		]);
	});

	it('reads the Renditions each Bed publishes, once each', () => {
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token, RENDITIONS: ' 720p ' }).renditions).toEqual(['720p']);
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token, RENDITIONS: '720p,720p' }).renditions).toEqual(['720p']);
	});

	it.each([
		['no secret', { MEDIA_INGEST_TOKEN: undefined }, 'MEDIA_INGEST_TOKEN'],
		['a short secret', { MEDIA_INGEST_TOKEN: 'x'.repeat(31) }, 'MEDIA_INGEST_TOKEN'],
		['no Streams', { STREAM_IDS: '' }, 'STREAM_IDS'],
		['an empty id in the list', { STREAM_IDS: 'bed-1,,bed-2' }, 'STREAM_IDS'],
		['an id with a newline inside', { STREAM_IDS: 'bed\n-1' }, 'STREAM_IDS'],
		['an uppercase id', { STREAM_IDS: 'Bed-1' }, 'STREAM_IDS'],
		['17 Streams', { STREAM_IDS: Array.from({ length: 17 }, (_, i) => `bed-${i}`).join(',') }, 'STREAM_IDS'],
		['no Renditions', { RENDITIONS: '' }, 'RENDITIONS'],
		['an unknown Rendition', { RENDITIONS: '360p,1080p' }, 'RENDITIONS'],
		['a Rendition with a newline', { RENDITIONS: '72\n0p' }, 'RENDITIONS'],
		['three Renditions', { RENDITIONS: '360p,720p,360p' }, 'RENDITIONS'],
		['an unknown engine', { CONTAINER_ENGINE: 'nerdctl' }, 'CONTAINER_ENGINE'],
		['an unknown ffmpeg mode', { FFMPEG_MODE: 'host' }, 'FFMPEG_MODE'],
		['a plain ws URL to a remote host', { GATEWAY_URL: 'ws://gateway.example.com' }, 'GATEWAY_URL'],
		['a plain ws URL that only starts like loopback', { GATEWAY_URL: 'ws://127.0.0.1.evil.example' }, 'GATEWAY_URL'],
		['a plain ws URL with loopback as userinfo', { GATEWAY_URL: 'ws://localhost@evil.example' }, 'GATEWAY_URL'],
		['an http URL', { GATEWAY_URL: 'http://127.0.0.1:8090' }, 'GATEWAY_URL'],
		['no URL', { GATEWAY_URL: 'gateway' }, 'GATEWAY_URL'],
	])('rejects %s', (_name, env, variable) => {
		expect(() => loadSimConfig({ MEDIA_INGEST_TOKEN: token, ...env })).toThrow(variable);
	});

	it.each(['wss://gateway.example.com', 'ws://localhost:8090', 'ws://[::1]:8090'])('accepts %s', (gatewayUrl) => {
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token, GATEWAY_URL: gatewayUrl }).gatewayUrl).toBe(gatewayUrl);
	});

	describe('the in-cluster ws switch', () => {
		it('accepts a Service host only when the switch is on', () => {
			expect(() => loadSimConfig({ MEDIA_INGEST_TOKEN: token, GATEWAY_URL: 'ws://media-gateway:8090' })).toThrow(
				'GATEWAY_URL',
			);
			expect(
				loadSimConfig({
					MEDIA_INGEST_TOKEN: token,
					GATEWAY_URL: 'ws://media-gateway:8090',
					SIM_ALLOW_CLUSTER_WS: '1',
				}).gatewayUrl,
			).toBe('ws://media-gateway:8090');
		});

		it.each([
			['userinfo', 'ws://user@media-gateway:8090'],
			['uppercase host', 'ws://Media-Gateway:8090'],
			['a non-loopback IP literal', 'ws://127.0.0.2:8091'],
			['a control character', 'ws://media-gateway\n.evil:8090'],
			['a whitespace-only host', 'ws:// :8090'],
		])('rejects %s even with the switch on', (_name, gatewayUrl) => {
			expect(() =>
				loadSimConfig({ MEDIA_INGEST_TOKEN: token, GATEWAY_URL: gatewayUrl, SIM_ALLOW_CLUSTER_WS: '1' }),
			).toThrow('GATEWAY_URL');
		});

		it('rejects an unknown switch value', () => {
			expect(() =>
				loadSimConfig({ MEDIA_INGEST_TOKEN: token, GATEWAY_URL: 'wss://example.com', SIM_ALLOW_CLUSTER_WS: 'true' }),
			).toThrow('SIM_ALLOW_CLUSTER_WS');
		});

		it('validates a hostile hostname in under 200 ms', () => {
			const hostile = `ws://${'a'.repeat(50_000)}@evil.example`;
			const start = performance.now();
			expect(() =>
				loadSimConfig({ MEDIA_INGEST_TOKEN: token, GATEWAY_URL: hostile, SIM_ALLOW_CLUSTER_WS: '1' }),
			).toThrow('GATEWAY_URL');
			expect(performance.now() - start).toBeLessThan(200);
		});
	});
});
