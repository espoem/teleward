// The preload registers the signal handlers once, at import. Each test imports a fresh copy and emits a signal.
describe('lifecycle', () => {
	afterEach(() => {
		process.removeAllListeners('SIGTERM');
		process.removeAllListeners('SIGINT');
		vi.resetModules();
	});

	it('answers a listener registered before the signal, once, however many signals follow', async () => {
		const { onStopRequested } = await import('./lifecycle.js');
		const listener = vi.fn<() => void>();
		onStopRequested(listener);
		process.emit('SIGTERM');
		process.emit('SIGINT');
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it('answers at once a listener registered after the signal (a stop during start-up)', async () => {
		const { onStopRequested } = await import('./lifecycle.js');
		process.emit('SIGTERM');
		const listener = vi.fn<() => void>();
		onStopRequested(listener);
		expect(listener).toHaveBeenCalledTimes(1);
	});
});
