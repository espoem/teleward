// Run first, as `node --import @teleward/runtime/lifecycle --import ./dist/telemetry.js dist/main.js`. ES modules are all
// loaded and linked before any of them runs, so only a separate preload with no dependencies of its own registers
// SIGTERM and SIGINT before the heavy modules (OpenTelemetry, express, pg, ws, jose) finish loading. A signal that arrives
// early is remembered and answered as soon as main.ts has something to drain; the process then exits 0 instead of 143.
let requested = false;
const listeners: (() => void)[] = [];

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
	process.on(signal, () => {
		if (requested) return;
		requested = true;
		for (const listener of listeners) listener();
	});
}

/** Runs `listener` once a stop signal arrives, or at once when one already has. */
export function onStopRequested(listener: () => void): void {
	if (requested) listener();
	else listeners.push(listener);
}
