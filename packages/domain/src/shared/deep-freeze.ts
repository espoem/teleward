import type { JsonValue } from './domain-event.js';

export type DeepReadonly<T> = T extends readonly (infer E)[]
	? readonly DeepReadonly<E>[]
	: T extends object
		? { readonly [K in keyof T]: DeepReadonly<T[K]> }
		: T;

/** Freezes a JSON value and everything inside it, in place, and returns it. Callers copy first when the value is not theirs. */
export function deepFreeze<T extends JsonValue>(value: T): DeepReadonly<T> {
	if (value !== null && typeof value === 'object') {
		for (const child of Object.values(value)) deepFreeze(child);
		Object.freeze(value);
	}
	return value as DeepReadonly<T>;
}
