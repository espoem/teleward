import { loadGatewayConfig } from './config.js';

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
		});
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
		['port 0', { MEDIA_INGEST_TOKEN: token, PORT: '0' }, 'PORT'],
		['port 65536', { MEDIA_INGEST_TOKEN: token, PORT: '65536' }, 'PORT'],
		['no viewers allowed', { MEDIA_INGEST_TOKEN: token, MEDIA_MAX_VIEWERS: '0' }, 'MEDIA_MAX_VIEWERS'],
	])('rejects %s', (_name, env, variable) => {
		expect(() => loadGatewayConfig(env)).toThrow(variable);
	});

	it('accepts the largest ping interval under 60 s', () => {
		expect(loadGatewayConfig({ MEDIA_INGEST_TOKEN: token, MEDIA_PING_INTERVAL_MS: '59999' }).pingIntervalMs).toBe(
			59_999,
		);
	});
});
