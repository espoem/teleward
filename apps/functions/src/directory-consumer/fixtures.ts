import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const EXAMPLES = resolve(import.meta.dirname, '../../directory-consumer/examples/provider.upserted');

export type Json = Record<string, unknown>;

/** A fresh copy of a committed example event, so a test can mutate it freely. */
export function exampleEvent(name: 'fn-motol-minimal.json' | 'vfn-praha.json' = 'vfn-praha.json'): Json {
	return JSON.parse(readFileSync(resolve(EXAMPLES, name), 'utf8')) as Json;
}

/** Sets a dotted path such as `data.provider.name` on a copy of the example event. */
export function withValue(path: string, value: unknown, base: Json = exampleEvent()): Json {
	const keys = path.split('.');
	let node: Json = base;
	for (const key of keys.slice(0, -1)) node = node[key] as Json;
	node[keys.at(-1) as string] = value;
	return base;
}

/** Removes a dotted path from a copy of the example event. */
export function withoutValue(path: string, base: Json = exampleEvent()): Json {
	const keys = path.split('.');
	let node: Json = base;
	for (const key of keys.slice(0, -1)) node = node[key] as Json;
	delete node[keys.at(-1) as string];
	return base;
}

export const hash = (character: string) => `sha256:${character.repeat(64)}`;

/** An event for one natural key at a given version, time and content hash. */
export function versioned(version: number, time: string, contentHash: string, name = `Clinic v${version}`): Json {
	const event = exampleEvent();
	withValue('id', `evt-${version}-${time}`, event);
	withValue('time', time, event);
	withValue('data.version', version, event);
	withValue('data.content_hash', contentHash, event);
	withValue('data.provider.name', name, event);
	return event;
}
