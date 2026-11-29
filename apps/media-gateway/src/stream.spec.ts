import type { WebSocket } from 'ws';
import { LiveStream } from './stream.js';

const OPEN = 1;
const CLOSING = 2;

/** The part of a ws socket LiveStream touches. A real socket cannot be made to throw from send on demand. */
function fakeViewer(overrides: { readyState?: number; send?: () => void } = {}) {
	const sent: (string | Buffer)[] = [];
	const socket = {
		readyState: OPEN,
		bufferedAmount: 0,
		terminated: false,
		send(data: string | Buffer) {
			sent.push(data);
		},
		close() {},
		terminate() {
			socket.terminated = true;
		},
		...overrides,
	};
	return { socket: socket as unknown as WebSocket & { terminated: boolean }, sent };
}

const init = { bytes: Buffer.from('init'), codec: 'avc1.42C01E' as const };

describe('LiveStream send guard', () => {
	it('cuts off a viewer whose send throws and keeps serving the others', () => {
		const stream = new LiveStream(1 << 20);
		const broken = fakeViewer({
			send: () => {
				throw new Error('socket is gone');
			},
		});
		const healthy = fakeViewer();
		stream.addViewer(broken.socket);
		stream.addViewer(healthy.socket);
		expect(() => stream.publishInit(init)).not.toThrow();
		expect(() => stream.publishFragment(Buffer.from('gop'))).not.toThrow();
		expect(broken.socket.terminated).toBe(true);
		expect(healthy.sent.at(-1)).toEqual(Buffer.from('gop'));
	});

	it('cuts off a viewer that is no longer open instead of writing to it', () => {
		const stream = new LiveStream(1 << 20);
		const closing = fakeViewer({ readyState: CLOSING });
		const healthy = fakeViewer();
		stream.addViewer(closing.socket);
		stream.addViewer(healthy.socket);
		stream.publishInit(init);
		stream.publishFragment(Buffer.from('gop'));
		expect(closing.sent).toEqual([]);
		expect(closing.socket.terminated).toBe(true);
		expect(healthy.sent).toHaveLength(4);
	});

	it('survives a joiner whose first send throws, and does not keep it as a viewer', () => {
		const stream = new LiveStream(1 << 20);
		stream.publishInit(init);
		const broken = fakeViewer({
			send: () => {
				throw new Error('socket is gone');
			},
		});
		expect(() => stream.addViewer(broken.socket)).not.toThrow();
		expect(broken.socket.terminated).toBe(true);
		expect(stream.isIdle).toBe(true);
	});

	it('survives a producer reset while a viewer socket throws', () => {
		const stream = new LiveStream(1 << 20);
		const broken = fakeViewer();
		stream.addViewer(broken.socket);
		broken.socket.send = () => {
			throw new Error('socket is gone');
		};
		const producer = {} as WebSocket;
		stream.attachProducer(producer);
		expect(() => stream.detachProducer(producer)).not.toThrow();
	});
});
