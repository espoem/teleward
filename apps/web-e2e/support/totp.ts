import { setTimeout as sleep } from 'node:timers/promises';
import { Secret, TOTP } from 'otpauth';

// Real Cognito accepts each TOTP code once: a second hosted sign-in with the code of a window already spent goes back
// to the code form (probe of 2026-12-11, docs/runbooks/identity.md). A code also needs time left to travel through a
// request before its window closes.
const MIN_REMAINING_MS = 3_000;
const lastWindow = new Map<string, number>();

/**
 * A TOTP code from a window no sign-in has spent. The first code for a secret in this process waits for the next
 * window, because the bootstrap or an earlier worker may have spent the current one; later codes wait only when this
 * process spent the current window already.
 */
export async function unusedTotpCode(secret: string): Promise<string> {
	const totp = new TOTP({ secret: Secret.fromBase32(secret) });
	const earliest = (lastWindow.get(secret) ?? totp.counter()) + 1;
	let now = Date.now();
	while (totp.counter({ timestamp: now }) < earliest || totp.remaining({ timestamp: now }) < MIN_REMAINING_MS) {
		await sleep(totp.remaining({ timestamp: now }) + 50);
		now = Date.now();
	}
	lastWindow.set(secret, totp.counter({ timestamp: now }));
	return totp.generate({ timestamp: now });
}
