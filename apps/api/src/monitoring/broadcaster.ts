import type { Response } from 'express';

export interface SseClient {
	id: number;
	stationId: string | null;
	res: Response;
}

let nextId = 1;
const clients = new Set<SseClient>();

export function addClient(stationId: string | null, res: Response): SseClient {
	const client: SseClient = { id: nextId++, stationId, res };
	clients.add(client);
	return client;
}

export function removeClient(client: SseClient): void {
	clients.delete(client);
}

export function registerSseClient(stationId: string, res: Response): void {
	addClient(stationId, res);
}

export function unregisterSseClient(stationId: string, res: Response): void {
	for (const client of clients) {
		if (client.res === res) clients.delete(client);
	}
}

export function broadcast(stationId: string, eventName: string, id: string, data: unknown): void {
	const payload = `id: ${id}\nevent: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
	for (const client of clients) {
		if (client.stationId !== null && client.stationId !== stationId && client.stationId !== '*' && stationId !== '*') {
			// station-scoped: only matching
			if (client.stationId !== stationId) continue;
		}
		try {
			client.res.write(payload);
		} catch {
			clients.delete(client);
		}
	}
}

export function clientCount(): number {
	return clients.size;
}
