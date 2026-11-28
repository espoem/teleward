/**
 * A fact that happened inside one bounded context. Contexts raise domain events; the outbox
 * persists them in the same transaction as the state change and publishes them as CloudEvents.
 * Events are values: the data is copied and deeply frozen, and the time is kept as an ISO 8601
 * string, so nothing can change an event after it was raised.
 */
export interface DomainEvent<TType extends string = string, TData = unknown> {
	readonly id: string;
	readonly type: TType;
	readonly occurredAt: string;
	readonly data: DeepReadonly<TData>;
}

export type DeepReadonly<T> = T extends (infer E)[]
	? readonly DeepReadonly<E>[]
	: T extends object
		? { readonly [K in keyof T]: DeepReadonly<T[K]> }
		: T;

function deepFreeze<T>(value: T): DeepReadonly<T> {
	if (value !== null && typeof value === 'object') {
		for (const child of Object.values(value)) deepFreeze(child);
		Object.freeze(value);
	}
	return value as DeepReadonly<T>;
}

export function createDomainEvent<TType extends string, TData>(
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
