// A MediaStream is not serialisable, so it cannot live in the store. The saga publishes the patient's own stream here
// and the page shows it as a mirror; nothing else reads it.
const KEY = Symbol.for('teleward.webcamPreview');
interface Holder {
	stream: MediaStream | undefined;
	listeners: Set<() => void>;
}
const holder = ((globalThis as { [KEY]?: Holder })[KEY] ??= { stream: undefined, listeners: new Set() });

export function setPreviewStream(stream: MediaStream | undefined): void {
	holder.stream = stream;
	for (const listener of holder.listeners) listener();
}

export const getPreviewStream = (): MediaStream | undefined => holder.stream;

export function subscribePreview(listener: () => void): () => void {
	holder.listeners.add(listener);
	return () => holder.listeners.delete(listener);
}
