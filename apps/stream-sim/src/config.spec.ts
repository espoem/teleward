import { loadSimConfig } from './config.js';

const token = 'x'.repeat(32);

describe('loadSimConfig', () => {
	it('defaults to one Bed on the local gateway, with ffmpeg in a container', () => {
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token })).toEqual({
			gatewayUrl: 'ws://127.0.0.1:8090',
			ingestToken: token,
			streamIds: ['bed-1'],
			engine: 'docker',
			ffmpegMode: 'container',
		});
	});

	it('reads a list of Beds and trims them', () => {
		expect(loadSimConfig({ MEDIA_INGEST_TOKEN: token, STREAM_IDS: 'bed-1, bed-2 ,bed-3' }).streamIds).toEqual([
			'bed-1',
			'bed-2',
			'bed-3',
		]);
	});

	it.each([
		['no secret', { MEDIA_INGEST_TOKEN: undefined }, 'MEDIA_INGEST_TOKEN'],
		['a short secret', { MEDIA_INGEST_TOKEN: 'x'.repeat(31) }, 'MEDIA_INGEST_TOKEN'],
		['no Streams', { STREAM_IDS: '' }, 'STREAM_IDS'],
		['an empty id in the list', { STREAM_IDS: 'bed-1,,bed-2' }, 'STREAM_IDS'],
		['an id with a newline inside', { STREAM_IDS: 'bed\n-1' }, 'STREAM_IDS'],
		['an uppercase id', { STREAM_IDS: 'Bed-1' }, 'STREAM_IDS'],
		['17 Streams', { STREAM_IDS: Array.from({ length: 17 }, (_, i) => `bed-${i}`).join(',') }, 'STREAM_IDS'],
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
});
