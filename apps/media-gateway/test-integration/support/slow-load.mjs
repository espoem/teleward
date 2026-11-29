// Stands in for slow module loading (OpenTelemetry, ws, jose on a busy machine): it runs after the lifecycle preload
// and blocks the event loop, so a signal sent meanwhile can only be answered once main.js has started.
process.stdout.write('slow-load started\n');
const until = Date.now() + 600;
while (Date.now() < until) {
	// busy wait
}
