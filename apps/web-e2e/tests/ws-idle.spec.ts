import { expect, test } from '@playwright/test';
import { loadEnv, remote } from '../support/env.ts';
import { signInRequesting } from '../support/hosted-login.ts';

// The ALB in front of ECS Express closes a connection that carries no frame for 60 s and the timeout cannot be changed.
// The media gateway pings every 25 s (MEDIA_PING_INTERVAL_MS), so a viewer with no producer must stay connected well
// past one idle timeout. Runs only against a deployed stack (E2E_REMOTE=1, E2E_MEDIA_GATEWAY_URL).
const IDLE_MS = 75_000;
const { accounts } = loadEnv();
const doctor = accounts.find((account) => account.role === 'doctor')!;

test.skip(!remote || !process.env['E2E_MEDIA_GATEWAY_URL'], 'needs a deployed media gateway');
test.setTimeout(IDLE_MS + 60_000);

test('a viewer WebSocket survives the 60 s idle timeout of the load balancer', async ({ page }) => {
	const base = new URL(process.env['E2E_MEDIA_GATEWAY_URL'] ?? '');
	const token = await signInRequesting(doctor, 'openid teleward/user.*.read');
	await page.goto('about:blank');
	const outcome = await page.evaluate(
		async ({ url, token: jwt, idleMs }) => {
			const socket = new WebSocket(url, ['teleward.media.v1', `teleward.bearer.${jwt}`]);
			const opened = await new Promise<boolean>((resolve) => {
				socket.addEventListener('open', () => resolve(true));
				socket.addEventListener('error', () => resolve(false));
				socket.addEventListener('close', () => resolve(false));
			});
			if (!opened) return { opened, stillOpen: false, closeCode: undefined as number | undefined };
			let closeCode: number | undefined;
			socket.addEventListener('close', (event) => {
				closeCode = event.code;
			});
			await new Promise((resolve) => setTimeout(resolve, idleMs));
			const stillOpen = socket.readyState === WebSocket.OPEN;
			socket.close();
			return { opened, stillOpen, closeCode };
		},
		{ url: `wss://${base.host}/streams/bed-1`, token, idleMs: IDLE_MS },
	);
	expect(outcome.opened).toBe(true);
	expect(outcome.stillOpen).toBe(true);
	expect(outcome.closeCode).toBeUndefined();
});
