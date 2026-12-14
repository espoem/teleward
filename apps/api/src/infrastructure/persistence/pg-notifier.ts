import type { Pool, PoolClient } from 'pg';

const CHANNEL_NAME = /^[a-z_][a-z0-9_]*$/;
const INITIAL_RECONNECT_MS = 200;
const MAX_RECONNECT_MS = 2000;

export interface PgNotifier {
	/**
	 * Subscribes `onNotify` to PostgreSQL `NOTIFY` messages on `channel` whose payload matches `scope` (or is empty).
	 * Shares one dedicated `PoolClient` across all channels and scopes, checking it out lazily on the first subscriber
	 * and releasing it when the last subscriber unsubscribes. Returns an idempotent unsubscribe function.
	 */
	subscribe(channel: string, scope: string, onNotify: () => void): () => void;
	/** Stops listening and releases the dedicated client. Part of graceful shutdown. */
	close(): Promise<void>;
}

/**
 * Multiplexes PostgreSQL `LISTEN/NOTIFY` over one dedicated `PoolClient` per API process so open SSE streams consume
 * O(1) database connections and 0 idle QPS. On connection loss it reconnects with bounded backoff, re-issues `LISTEN`,
 * and wakes all active subscribers to catch up any events committed while disconnected.
 */
export function createPgNotifier(pool: Pick<Pool, 'connect'>): PgNotifier {
	const channels = new Map<string, Map<string, Set<() => void>>>();
	const listened = new Set<string>();
	let totalSubscribers = 0;
	let client: PoolClient | undefined;
	let connecting: Promise<void> | undefined;
	let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	let reconnectDelayMs = INITIAL_RECONNECT_MS;
	let closed = false;

	const notifyScope = (channel: string, scope: string) => {
		const scopes = channels.get(channel);
		if (!scopes) return;
		const callbacks = scopes.get(scope);
		if (!callbacks) return;
		for (const callback of Array.from(callbacks)) callback();
	};

	const notifyChannel = (channel: string) => {
		const scopes = channels.get(channel);
		if (!scopes) return;
		for (const callbacks of Array.from(scopes.values())) {
			for (const callback of Array.from(callbacks)) callback();
		}
	};

	const onNotification = (msg: { channel: string; payload?: string }) => {
		if (msg.payload) notifyScope(msg.channel, msg.payload);
		else notifyChannel(msg.channel);
	};

	const releaseClient = async (broken = false): Promise<void> => {
		const active = client;
		client = undefined;
		listened.clear();
		if (!active) return;
		active.removeListener('notification', onNotification);
		active.removeListener('error', onClientError);
		active.removeListener('end', onClientEnd);
		if (!broken) {
			await active.query('UNLISTEN *').catch(() => undefined);
		}
		active.release(broken ? new Error('pg notifier connection lost') : undefined);
	};

	const scheduleReconnect = () => {
		if (closed || totalSubscribers === 0 || reconnectTimer !== undefined) return;
		const delay = reconnectDelayMs;
		reconnectDelayMs = Math.min(reconnectDelayMs * 2, MAX_RECONNECT_MS);
		reconnectTimer = setTimeout(() => {
			reconnectTimer = undefined;
			if (!closed && totalSubscribers > 0) void ensureConnected();
		}, delay);
	};

	const handleDisconnect = () => {
		void releaseClient(true);
		scheduleReconnect();
	};

	const onClientError = () => handleDisconnect();
	const onClientEnd = () => handleDisconnect();

	const listenOn = async (active: PoolClient, channel: string): Promise<void> => {
		if (listened.has(channel)) return;
		listened.add(channel);
		try {
			await active.query(`LISTEN ${channel}`);
			// Wake subscribers once LISTEN is armed so any event committed before LISTEN completed is drained.
			notifyChannel(channel);
		} catch {
			listened.delete(channel);
			if (client === active) handleDisconnect();
		}
	};

	const ensureConnected = (): Promise<void> => {
		if (connecting) return connecting;
		connecting = (async () => {
			try {
				const connected = await pool.connect();
				if (closed || totalSubscribers === 0) {
					connected.release();
					return;
				}
				client = connected;
				reconnectDelayMs = INITIAL_RECONNECT_MS;
				connected.on('notification', onNotification);
				connected.on('error', onClientError);
				connected.on('end', onClientEnd);
				for (const channel of Array.from(channels.keys())) {
					if (client !== connected) return;
					await listenOn(connected, channel);
				}
			} catch {
				scheduleReconnect();
			} finally {
				connecting = undefined;
			}
		})();
		return connecting;
	};

	return {
		subscribe(channel, scope, onNotify) {
			if (!CHANNEL_NAME.test(channel)) throw new Error(`Invalid LISTEN channel name: ${channel}`);
			let scopes = channels.get(channel);
			if (!scopes) {
				scopes = new Map();
				channels.set(channel, scopes);
			}
			let callbacks = scopes.get(scope);
			if (!callbacks) {
				callbacks = new Set();
				scopes.set(scope, callbacks);
			}
			callbacks.add(onNotify);
			totalSubscribers += 1;

			if (!closed) {
				if (client && !listened.has(channel)) {
					void listenOn(client, channel);
				} else if (!client && !connecting && reconnectTimer === undefined) {
					void ensureConnected();
				}
			}

			let active = true;
			return () => {
				if (!active) return;
				active = false;
				totalSubscribers -= 1;
				const scopeMap = channels.get(channel);
				const set = scopeMap?.get(scope);
				set?.delete(onNotify);
				if (set && set.size === 0) scopeMap?.delete(scope);
				if (scopeMap && scopeMap.size === 0) channels.delete(channel);
				if (totalSubscribers === 0) {
					if (reconnectTimer !== undefined) {
						clearTimeout(reconnectTimer);
						reconnectTimer = undefined;
					}
					void releaseClient();
				}
			};
		},

		async close() {
			closed = true;
			if (reconnectTimer !== undefined) {
				clearTimeout(reconnectTimer);
				reconnectTimer = undefined;
			}
			if (connecting) await connecting.catch(() => undefined);
			await releaseClient();
		},
	};
}
