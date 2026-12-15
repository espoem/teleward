import {
	buildLocalUpEnv,
	detectContainerEngine,
	missingBuildArtifacts,
	resolveApiPort,
	waitForHealth,
} from './local-up.ts';

describe('local-up', () => {
	it('auto-detects podman on macOS and docker on Linux unless overridden', () => {
		expect(detectContainerEngine('darwin')).toBe('podman');
		expect(detectContainerEngine('linux')).toBe('docker');
		expect(detectContainerEngine('darwin', 'docker')).toBe('docker');
		expect(detectContainerEngine('linux', 'podman')).toBe('podman');
	});

	it('falls back from port 3000 to 3010 when 3000 is busy', async () => {
		await expect(resolveApiPort(async (p) => p === 3000)).resolves.toBe(3000);
		await expect(resolveApiPort(async (p) => p === 3010)).resolves.toBe(3010);
		await expect(resolveApiPort(async () => false)).rejects.toThrow(/3000.*3010/);
	});

	it('wires api, media-gateway, stream-sim, and web env consistently', () => {
		const envs = buildLocalUpEnv({
			apiPort: 3010,
			mediaPort: 8090,
			engine: 'podman',
			ingestToken: 'test-ingest-token-placeholder-000000000000',
			triageSecret: 'test-triage-secret-placeholder-0000000000',
			baseEnv: {},
		});

		expect(envs.api['PORT']).toBe('3010');
		expect(envs.api['AUTO_MIGRATE']).toBe('true');
		expect(envs.api['TRIAGE_PROPOSAL_SECRET']).toBe('test-triage-secret-placeholder-0000000000');
		expect(envs.mediaGateway['CONTAINER_ENGINE']).toBe('podman');
		expect(envs.mediaGateway['MEDIA_API_URL']).toBe('http://127.0.0.1:3010');
		expect(envs.streamSim['CONTAINER_ENGINE']).toBe('podman');
		expect(envs.streamSim['GATEWAY_URL']).toBe('ws://127.0.0.1:8090');
		expect(envs.streamSim['STREAM_IDS']).toBe('bed-1,bed-2,bed-3,bed-4');
		expect(envs.streamSim['RENDITIONS']).toBe('360p,720p');
		expect(envs.streamSim['STREAM_SIM_DISTINCT']).toBe('true');
		expect(envs.web['DIRECTORY_API_URL']).toBe('http://localhost:3010');
		expect(envs.web['VITE_MEDIA_GATEWAY_URL']).toBe('ws://127.0.0.1:8090');
	});

	it('detects only missing dist entrypoints', () => {
		const present = new Set(['/repo/packages/runtime/dist/lifecycle.js', '/repo/apps/api/dist/main.js']);
		expect(missingBuildArtifacts('/repo', (p) => present.has(p))).toEqual(['media-gateway', 'stream-sim']);
	});

	it('polls waitForHealth until 200 and times out otherwise', async () => {
		let calls = 0;
		const recoveringFetch = (async () => {
			calls += 1;
			return new Response(null, { status: calls < 2 ? 503 : 200 });
		}) as typeof fetch;

		await expect(waitForHealth('http://127.0.0.1:3010/health', 500, 10, recoveringFetch)).resolves.toBeUndefined();
		expect(calls).toBe(2);

		const failingFetch = (async () => new Response(null, { status: 503 })) as typeof fetch;
		await expect(waitForHealth('http://127.0.0.1:3010/health', 40, 10, failingFetch)).rejects.toThrow(
			/Timed out waiting for/,
		);
	});
});
