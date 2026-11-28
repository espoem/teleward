/**
 * A fact that happened inside one bounded context. Contexts raise domain events; the outbox
 * (ticket 03) persists them in the same transaction as the state change and publishes them
 * as CloudEvents.
 */
export interface DomainEvent<TType extends string = string, TData = unknown> {
	readonly id: string;
	readonly type: TType;
	readonly occurredAt: Date;
	readonly data: TData;
}

export function createDomainEvent<TType extends string, TData>(
	type: TType,
	data: TData,
	clock: () => Date = () => new Date(),
): DomainEvent<TType, TData> {
	return Object.freeze({ id: crypto.randomUUID(), type, occurredAt: clock(), data });
}
