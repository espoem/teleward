/**
 * A fact that happened inside one bounded context. Contexts raise domain events; the outbox
 * persists them in the same transaction as the state change and publishes them as CloudEvents.
 * Events are values: the data is plain JSON, copied and deeply frozen, and the time is kept as an
 * ISO 8601 string, so nothing can change an event after it was raised. Restricting data to JSON
 * keeps out Date, Map, Set and typed arrays, which freezing cannot make immutable and which the
 * outbox could not serialize anyway.
 */
import { deepFreeze, type DeepReadonly } from './deep-freeze.js';

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface DomainEvent<TType extends string = string, TData extends JsonValue = JsonValue> {
	readonly id: string;
	readonly type: TType;
	readonly occurredAt: string;
	readonly data: DeepReadonly<TData>;
}

export function createDomainEvent<TType extends string, TData extends JsonValue>(
	type: TType,
	data: TData,
	clock: () => Date = () => new Date(),
): DomainEvent<TType, TData> {
	return Object.freeze({
		id: crypto.randomUUID(),
		type,
		occurredAt: clock().toISOString(),
		data: deepFreeze(structuredClone(data)),
	});
}
