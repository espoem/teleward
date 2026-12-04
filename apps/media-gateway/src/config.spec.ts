import { configWarnings, loadGatewayConfig } from './config.js';

const token = 'x'.repeat(32);

describe('loadGatewayConfig', () => {
	it('defaults to loopback, and to pings well under the 60 s ALB idle timeout', () => {
		expect(loadGatewayConfig({ MEDIA_INGEST_TOKEN: token })).toEqual({
			port: 8090,
			host: '127.0.0.1',
			ingestToken: token,
			pingIntervalMs: 25_000,
			maxViewers: 200,
			maxViewerBufferedBytes: 8 * 1024 * 1024,
			upgradesPerMinute: 120,
			trustProxyHops: 0,
			apiUrl: 'http://127.0.0.1:3000',
			apiTimeoutMs: 3000,
			consultationCheckMs: 10_000,
			maxUploads: 8,
			maxUploadChunkBytes: 256 * 1024,
			maxUploadBytesPerSecond: 375_000,
			uploadFirstBytesMs: 10_000,
			uploadCloseGraceMs: 2000,
			uploadMaxFragmentsPerSecond: 3,
			uploadMaxSeconds: 14_400,
			transcoderShutdownMs: 5000,
			prepullImage: true,
			uploadFirstFragmentMs: 20_000,
			uploadStallMs: 10_000,
			ffmpegMode: 'container',
			containerEngine: 'docker',
		});
	});

	it('reads the api and upload settings', () => {
		expect(
			loadGatewayConfig({
				MEDIA_INGEST_TOKEN: token,
				MEDIA_API_URL: 'https://api.example.org',
				MEDIA_MAX_UPLOADS: '2',
				MEDIA_MAX_UPLOAD_KBPS: '800',
				FFMPEG_MODE: 'binary',
				CONTAINER_ENGINE: 'podman',
			}),
		).toMatchObject({
			apiUrl: 'https://api.example.org',
			maxUploads: 2,
			maxUploadBytesPerSecond: 100_000,
			ffmpegMode: 'binary',
			containerEngine: 'podman',
		});
	});

	it('has bounded defaults and reads the pacing, deadline and shutdown settings', () => {
		expect(loadGatewayConfig({ MEDIA_INGEST_TOKEN: token })).toMatchObject({
			uploadFirstBytesMs: 10_000,
			uploadMaxFragmentsPerSecond: 3,
			uploadMaxSeconds: 14_400,
			transcoderShutdownMs: 5000,
			prepullImage: true,
		});
		expect(
			loadGatewayConfig({
				MEDIA_INGEST_TOKEN: token,
				MEDIA_UPLOAD_FIRST_BYTES_MS: '2000',
				MEDIA_UPLOAD_MAX_FRAGMENTS_PER_SECOND: '2',
				MEDIA_UPLOAD_MAX_SECONDS: '600',
				MEDIA_SHUTDOWN_TRANSCODER_MS: '1000',
				MEDIA_PREPULL_IMAGE: 'false',
			}),
		).toMatchObject({
			uploadFirstBytesMs: 2000,
			uploadMaxFragmentsPerSecond: 2,
			uploadMaxSeconds: 600,
			transcoderShutdownMs: 1000,
			prepullImage: false,
		});
	});

	it.each([
		['MEDIA_UPLOAD_FIRST_BYTES_MS', '0'],
		['MEDIA_UPLOAD_MAX_FRAGMENTS_PER_SECOND', '0'],
		['MEDIA_UPLOAD_MAX_FRAGMENTS_PER_SECOND', '26'],
		['MEDIA_UPLOAD_MAX_SECONDS', '86401'],
		['MEDIA_SHUTDOWN_TRANSCODER_MS', '60001'],
		['MEDIA_PREPULL_IMAGE', 'maybe'],
	])('refuses %s=%s', (variable, value) => {
		expect(() => loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, [variable]: value })).toThrow(variable);
	});

	it('lets http reach a Service name only when the deployment opts in', () => {
		const url = 'http://api:3000';
		expect(() => loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, MEDIA_API_URL: url })).toThrow('MEDIA_API_URL');
		expect(
			loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, MEDIA_API_URL: url, MEDIA_API_ALLOW_SERVICE_HTTP: 'true' }).apiUrl,
		).toBe(url);
		// The opt-in does not open dotted hosts: those need https.
		expect(() =>
			loadGatewayConfig({
				MEDIA_INGEST_TOKEN: token,
				MEDIA_API_URL: 'http://api.example.org',
				MEDIA_API_ALLOW_SERVICE_HTTP: 'true',
			}),
		).toThrow('MEDIA_API_URL');
	});

	it.each([
		'http://api.example.org',
		'http://user:pass@127.0.0.1:3000',
		'https://user:pass@api.example.org',
		'ftp://127.0.0.1',
		'api.example.org',
		'http://127.0.0.1.evil.example',
		'http://localhost.evil.example',
		'',
		' http://127.0.0.1:3000',
	])('refuses the api URL %j: a token must not cross a network in clear', (url) => {
		expect(() => loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, MEDIA_API_URL: url })).toThrow('MEDIA_API_URL');
	});

	it.each([
		['MEDIA_MAX_UPLOADS', '0'],
		['MEDIA_MAX_UPLOADS', '65'],
		['MEDIA_MAX_UPLOAD_CHUNK_BYTES', '1023'],
		['MEDIA_MAX_UPLOAD_CHUNK_BYTES', '4194305'],
		['MEDIA_MAX_UPLOAD_KBPS', '63'],
		['MEDIA_MAX_UPLOAD_KBPS', 'Infinity'],
		['MEDIA_CONSULTATION_CHECK_MS', '0'],
		['MEDIA_UPLOAD_FIRST_FRAGMENT_MS', '-1'],
		['FFMPEG_MODE', 'host'],
		['CONTAINER_ENGINE', 'lxc'],
	])('refuses %s=%s', (name, value) => {
		expect(() => loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, [name]: value })).toThrow(name);
	});

	it.each([
		['no ingest token', {}, 'MEDIA_INGEST_TOKEN'],
		['a short ingest token', { MEDIA_INGEST_TOKEN: 'x'.repeat(31) }, 'MEDIA_INGEST_TOKEN'],
		['an oversized ingest token', { MEDIA_INGEST_TOKEN: 'x'.repeat(257) }, 'MEDIA_INGEST_TOKEN'],
		[
			'a ping interval of 60 s',
			{ MEDIA_INGEST_TOKEN: token, MEDIA_PING_INTERVAL_MS: '60000' },
			'MEDIA_PING_INTERVAL_MS',
		],
		['a ping interval of 0', { MEDIA_INGEST_TOKEN: token, MEDIA_PING_INTERVAL_MS: '0' }, 'MEDIA_PING_INTERVAL_MS'],
		[
			'a fractional ping interval',
			{ MEDIA_INGEST_TOKEN: token, MEDIA_PING_INTERVAL_MS: '1000.5' },
			'MEDIA_PING_INTERVAL_MS',
		],
		[
			'a ping interval that is not a number',
			{ MEDIA_INGEST_TOKEN: token, MEDIA_PING_INTERVAL_MS: 'soon' },
			'MEDIA_PING_INTERVAL_MS',
		],
		['a whitespace-only ingest token', { MEDIA_INGEST_TOKEN: ' '.repeat(40) }, 'MEDIA_INGEST_TOKEN'],
		[
			'an ingest token with a space inside',
			{ MEDIA_INGEST_TOKEN: `${'x'.repeat(20)} ${'x'.repeat(20)}` },
			'MEDIA_INGEST_TOKEN',
		],
		['an ingest token with a newline', { MEDIA_INGEST_TOKEN: `${token}\n` }, 'MEDIA_INGEST_TOKEN'],
		['an ingest token with a control character', { MEDIA_INGEST_TOKEN: `${token}\u0001` }, 'MEDIA_INGEST_TOKEN'],
		['an ingest token with a non-ASCII character', { MEDIA_INGEST_TOKEN: `${token}\u00e9` }, 'MEDIA_INGEST_TOKEN'],
		['an empty host', { MEDIA_INGEST_TOKEN: token, HOST: '' }, 'HOST'],
		['a whitespace-only host', { MEDIA_INGEST_TOKEN: token, HOST: ' ' }, 'HOST'],
		['a host with a newline', { MEDIA_INGEST_TOKEN: token, HOST: '127.0.0.1\n' }, 'HOST'],
		['a host with a control character', { MEDIA_INGEST_TOKEN: token, HOST: '127.0.0.1\u0000' }, 'HOST'],
		['a host with a scheme', { MEDIA_INGEST_TOKEN: token, HOST: 'http://127.0.0.1' }, 'HOST'],
		['a host with a space', { MEDIA_INGEST_TOKEN: token, HOST: 'my host' }, 'HOST'],
		['an oversized host', { MEDIA_INGEST_TOKEN: token, HOST: 'a'.repeat(254) }, 'HOST'],
		['no upgrades allowed', { MEDIA_INGEST_TOKEN: token, MEDIA_UPGRADES_PER_MINUTE: '0' }, 'MEDIA_UPGRADES_PER_MINUTE'],
		['a negative proxy count', { MEDIA_INGEST_TOKEN: token, MEDIA_TRUST_PROXY: '-1' }, 'MEDIA_TRUST_PROXY'],
		['too many proxies', { MEDIA_INGEST_TOKEN: token, MEDIA_TRUST_PROXY: '9' }, 'MEDIA_TRUST_PROXY'],
		['port 0', { MEDIA_INGEST_TOKEN: token, PORT: '0' }, 'PORT'],
		['port 65536', { MEDIA_INGEST_TOKEN: token, PORT: '65536' }, 'PORT'],
		['no viewers allowed', { MEDIA_INGEST_TOKEN: token, MEDIA_MAX_VIEWERS: '0' }, 'MEDIA_MAX_VIEWERS'],
	])('rejects %s', (_name, env, variable) => {
		expect(() => loadGatewayConfig(env)).toThrow(variable);
	});

	it.each(['0.0.0.0', '::1', 'localhost', 'media-gateway.internal'])('accepts the host %s', (host) => {
		expect(loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, HOST: host }).host).toBe(host);
	});

	it('accepts the largest ping interval under 60 s', () => {
		expect(loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, MEDIA_PING_INTERVAL_MS: '59999' }).pingIntervalMs).toBe(
			59_999,
		);
	});
});

const load = (extra: Record<string, string> = {}) => loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, ...extra });

describe('configWarnings', () => {
	it('warns in production when no proxy is trusted', () => {
		expect(configWarnings(load(), { NODE_ENV: 'production' })).toEqual([expect.stringContaining('MEDIA_TRUST_PROXY')]);
	});

	it.each([
		['production with one trusted proxy', { NODE_ENV: 'production' }, { MEDIA_TRUST_PROXY: '1' }],
		['development', { NODE_ENV: 'development' }, {}],
		['no NODE_ENV', {}, {}],
	])('stays quiet in %s', (_name, env, extra) => {
		expect(configWarnings(load(extra), env)).toEqual([]);
	});
});
