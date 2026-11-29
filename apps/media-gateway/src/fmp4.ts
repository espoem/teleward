// A streaming splitter for the fragmented MP4 a producer pushes (ffmpeg `-movflags frag_keyframe+empty_moov+
// default_base_moof`). It is a hand-written protocol parser because no maintained library does this one job:
// mp4box.js and similar packages demux whole files and bring far more surface than a top-level box scan. Producer
// bytes are untrusted, so every size is bounded and every violation throws `Fmp4FormatError` with a fixed message.
//
// Producer contract: `ftyp`, `moov`, then `moof`+`mdat` pairs, each pair a Group of Pictures that starts at a
// keyframe (sync sample). The gateway relies on that to cache the last GOP and to drop a slow viewer's backlog.
import type { AvcCodec } from '@teleward/media-protocol';

export class Fmp4FormatError extends Error {
	override readonly name = 'Fmp4FormatError';
}

/** The init segment (`ftyp`+`moov`) with its codec, or one GOP (`moof`+`mdat`). */
export type Segment = { kind: 'init'; bytes: Buffer; codec: AvcCodec } | { kind: 'fragment'; bytes: Buffer };

/** One 360p GOP is roughly 100 kB; this leaves room for 720p and for bursts without letting a producer pin memory. */
export const DEFAULT_MAX_BOX_BYTES = 4 * 1024 * 1024;

/**
 * Unconsumed messages kept as separate buffers before they are merged into one. The box cap bounds payload bytes,
 * not the per-message bookkeeping, so without merging, a million one-byte messages would pin hundreds of megabytes.
 * Merging copies at most one box (4 MiB) per this many messages.
 */
export const COMPACT_AFTER_CHUNKS = 8192;

const HEADER_BYTES = 8;
const IGNORED_TOP_LEVEL = new Set(['free', 'skip', 'mfra']);
/** `sample_is_non_sync_sample` in the ISO BMFF sample flags. */
const NON_SYNC_SAMPLE = 0x0001_0000;
/** The fixed part of a visual sample entry (ISO 14496-12, 8.5.2) that precedes its child boxes. */
const VISUAL_SAMPLE_ENTRY_BYTES = 78;

interface BoxRef {
	type: string;
	/** Offset of the payload (after the 8-byte header). */
	start: number;
	/** Offset one past the box. */
	end: number;
}

/**
 * A queue of received chunks that copies bytes only when a whole box is taken. Consumed chunks are skipped by an
 * index instead of `shift()`, so a producer that sends one byte per message stays linear.
 */
class ByteQueue {
	#chunks: Buffer[] = [];
	#first = 0;
	#length = 0;

	get length(): number {
		return this.#length;
	}

	push(chunk: Uint8Array): void {
		if (chunk.byteLength === 0) return;
		if (this.#chunks.length - this.#first >= COMPACT_AFTER_CHUNKS) this.#merge();
		// A copy, so a retained chunk never pins the (possibly pooled) buffer the websocket library read it into.
		this.#chunks.push(Buffer.from(chunk));
		this.#length += chunk.byteLength;
	}

	#merge(): void {
		this.#chunks = [Buffer.concat(this.#chunks.slice(this.#first), this.#length)];
		this.#first = 0;
	}

	/** A copy of the first `count` bytes (at most the box header size). The queue is unchanged. */
	peek(count: number): Buffer {
		const parts: Buffer[] = [];
		for (let index = this.#first, have = 0; have < count; index += 1) {
			parts.push(this.#chunks[index]!);
			have += this.#chunks[index]!.length;
		}
		return Buffer.concat(parts, count);
	}

	/** Removes the first `count` bytes and returns them as one new buffer. */
	take(count: number): Buffer {
		const parts: Buffer[] = [];
		for (let missing = count; missing > 0;) {
			const head = this.#chunks[this.#first]!;
			if (head.length <= missing) {
				parts.push(head);
				missing -= head.length;
				this.#first += 1;
			} else {
				parts.push(head.subarray(0, missing));
				this.#chunks[this.#first] = head.subarray(missing);
				missing = 0;
			}
		}
		this.#length -= count;
		if (this.#first > 1024 && this.#first * 2 > this.#chunks.length) {
			this.#chunks = this.#chunks.slice(this.#first);
			this.#first = 0;
		}
		return Buffer.concat(parts, count);
	}
}

type State = 'ftyp' | 'moov' | 'moof' | 'mdat';

export class Fmp4Splitter {
	readonly #queue = new ByteQueue();
	readonly #maxBoxBytes: number;
	#state: State = 'ftyp';
	#ftyp: Buffer | undefined;
	#videoTrackId = 0;
	#moof: Buffer | undefined;
	#header: { size: number; type: string } | undefined;

	constructor(maxBoxBytes = DEFAULT_MAX_BOX_BYTES) {
		this.#maxBoxBytes = maxBoxBytes;
	}

	/** Feeds the next chunk of the byte stream and returns every segment it completed, in order. */
	push(chunk: Uint8Array): Segment[] {
		this.#queue.push(chunk);
		const segments: Segment[] = [];
		// The header is parsed once per box, not once per message, so tiny messages stay cheap.
		while (this.#queue.length >= HEADER_BYTES) {
			this.#header ??= this.#readHeader();
			const { size, type } = this.#header;
			if (this.#queue.length < size) break;
			this.#header = undefined;
			const segment = this.#accept(type, this.#queue.take(size));
			if (segment) segments.push(segment);
		}
		return segments;
	}

	#readHeader(): { size: number; type: string } {
		const header = this.#queue.peek(HEADER_BYTES);
		const size = header.readUInt32BE(0);
		// size 1 (64-bit size) and size 0 (box runs to the end of the file) have no place in a live stream.
		if (size < HEADER_BYTES || size > this.#maxBoxBytes) throw new Fmp4FormatError('box size is not allowed');
		return { size, type: header.toString('latin1', 4, 8) };
	}

	#accept(type: string, box: Buffer): Segment | undefined {
		if (this.#state === 'ftyp') {
			if (type !== 'ftyp') throw new Fmp4FormatError('the stream must start with ftyp');
			this.#ftyp = box;
			this.#state = 'moov';
			return undefined;
		}
		if (this.#state === 'moov') {
			if (type !== 'moov') throw new Fmp4FormatError('ftyp must be followed by moov');
			this.#state = 'moof';
			const video = videoTrackOf(box);
			this.#videoTrackId = video.trackId;
			return { kind: 'init', bytes: Buffer.concat([this.#ftyp!, box]), codec: video.codec };
		}
		if (this.#state === 'mdat') {
			if (type !== 'mdat') throw new Fmp4FormatError('moof must be followed by mdat');
			this.#state = 'moof';
			const moof = this.#moof!;
			return { kind: 'fragment', bytes: Buffer.concat([moof, box]) };
		}
		if (IGNORED_TOP_LEVEL.has(type)) return undefined;
		if (type !== 'moof') throw new Fmp4FormatError('unexpected top-level box');
		if (!startsWithSyncSample(box, this.#videoTrackId))
			throw new Fmp4FormatError('a fragment must start at a keyframe');
		this.#moof = box;
		this.#state = 'mdat';
		return undefined;
	}
}

/** The child boxes in `[start, end)` of `buffer`. Every child must fit inside the parent. */
function* childBoxes(buffer: Buffer, start: number, end: number): Generator<BoxRef> {
	let offset = start;
	while (offset < end) {
		if (end - offset < HEADER_BYTES) throw new Fmp4FormatError('truncated child box');
		const size = buffer.readUInt32BE(offset);
		if (size < HEADER_BYTES || offset + size > end) throw new Fmp4FormatError('child box size is not allowed');
		yield { type: buffer.toString('latin1', offset + 4, offset + 8), start: offset + HEADER_BYTES, end: offset + size };
		offset += size;
	}
}

function findChild(buffer: Buffer, parent: BoxRef, type: string): BoxRef | undefined {
	for (const child of childBoxes(buffer, parent.start, parent.end)) if (child.type === type) return child;
	return undefined;
}

function* walk(buffer: Buffer, parent: BoxRef, path: readonly string[]): Generator<BoxRef> {
	const [type, ...rest] = path;
	if (type === undefined) {
		yield parent;
		return;
	}
	for (const child of childBoxes(buffer, parent.start, parent.end)) {
		if (child.type === type) yield* walk(buffer, child, rest);
	}
}

/**
 * The H.264 video track of a `moov`: its id (from `tkhd`) and `avc1.<profile><constraints><level>` (from `avcC`).
 * An `avc3` entry keeps its parameter sets in the stream, which this gateway's init segment does not carry, so it is
 * refused instead of being reported as `avc1`.
 */
function videoTrackOf(moov: Buffer): { trackId: number; codec: AvcCodec } {
	const root: BoxRef = { type: 'moov', start: HEADER_BYTES, end: moov.length };
	for (const trak of walk(moov, root, ['trak'])) {
		for (const stsd of walk(moov, trak, ['mdia', 'minf', 'stbl', 'stsd'])) {
			// stsd is a full box: version and flags (4 bytes), then the entry count (4 bytes), then the entries.
			const entries = { ...stsd, start: stsd.start + 8 };
			if (entries.start > entries.end) throw new Fmp4FormatError('truncated stsd');
			for (const entry of childBoxes(moov, entries.start, entries.end)) {
				if (entry.type === 'avc3') throw new Fmp4FormatError('avc3 (in-band parameter sets) is not supported');
				if (entry.type !== 'avc1') continue;
				const children = { ...entry, start: entry.start + VISUAL_SAMPLE_ENTRY_BYTES };
				if (children.start > children.end) throw new Fmp4FormatError('truncated avc1 entry');
				const avcC = findChild(moov, children, 'avcC');
				// avcC: configurationVersion, AVCProfileIndication, profile_compatibility, AVCLevelIndication.
				if (!avcC || avcC.end - avcC.start < 4) throw new Fmp4FormatError('avc1 entry without avcC');
				const hex = moov.toString('hex', avcC.start + 1, avcC.start + 4).toUpperCase();
				return { trackId: trackIdOf(moov, trak), codec: `avc1.${hex}` as AvcCodec };
			}
		}
	}
	throw new Fmp4FormatError('no H.264 video track in moov');
}

/** `track_ID` of a `trak`, from its `tkhd` (version 0 has 32-bit times, version 1 has 64-bit times). */
function trackIdOf(moov: Buffer, trak: BoxRef): number {
	const tkhd = findChild(moov, trak, 'tkhd');
	if (!tkhd || tkhd.end - tkhd.start < 4) throw new Fmp4FormatError('trak without tkhd');
	const version = moov.readUInt8(tkhd.start);
	const offset = tkhd.start + (version === 1 ? 20 : 12);
	if (offset + 4 > tkhd.end) throw new Fmp4FormatError('truncated tkhd');
	return moov.readUInt32BE(offset);
}

const TFHD_DEFAULT_SAMPLE_FLAGS = 0x20;
const TRUN_FIRST_SAMPLE_FLAGS = 0x04;
const TRUN_SAMPLE_FLAGS = 0x400;

/**
 * True when every video-track `traf` of the fragment starts at a sync sample, read from its first `trun` (or the
 * `tfhd` default). Other tracks (audio) are ignored. A fragment with no video `traf` is refused.
 */
function startsWithSyncSample(moof: Buffer, videoTrackId: number): boolean {
	const root: BoxRef = { type: 'moof', start: HEADER_BYTES, end: moof.length };
	let videoTrafs = 0;
	for (const traf of walk(moof, root, ['traf'])) {
		const tfhd = findChild(moof, traf, 'tfhd');
		if (!tfhd || tfhd.end - tfhd.start < 8) throw new Fmp4FormatError('traf without tfhd');
		if (moof.readUInt32BE(tfhd.start + 4) !== videoTrackId) continue;
		videoTrafs += 1;
		if (!trafStartsWithSyncSample(moof, traf, tfhd)) return false;
	}
	if (videoTrafs === 0) throw new Fmp4FormatError('moof without a video traf');
	return true;
}

function trafStartsWithSyncSample(moof: Buffer, traf: BoxRef, tfhd: BoxRef): boolean {
	const trun = findChild(moof, traf, 'trun');
	if (!trun || trun.end - trun.start < 8) throw new Fmp4FormatError('traf without trun');
	const flags = moof.readUInt32BE(trun.start) & 0x00ff_ffff;
	const sampleCount = moof.readUInt32BE(trun.start + 4);
	if (sampleCount === 0) throw new Fmp4FormatError('trun without samples');
	let offset = trun.start + 8;
	if (flags & 0x1) offset += 4; // data_offset
	let sampleFlags: number | undefined;
	if (flags & TRUN_FIRST_SAMPLE_FLAGS) {
		if (offset + 4 > trun.end) throw new Fmp4FormatError('truncated trun');
		sampleFlags = moof.readUInt32BE(offset);
	} else if (flags & TRUN_SAMPLE_FLAGS) {
		// The first sample's own flags follow its optional duration and size.
		offset += (flags & 0x100 ? 4 : 0) + (flags & 0x200 ? 4 : 0);
		if (offset + 4 > trun.end) throw new Fmp4FormatError('truncated trun');
		sampleFlags = moof.readUInt32BE(offset);
	} else {
		sampleFlags = defaultSampleFlagsOf(moof, tfhd);
	}
	if (sampleFlags === undefined) throw new Fmp4FormatError('the first sample has no flags');
	return (sampleFlags & NON_SYNC_SAMPLE) === 0;
}

function defaultSampleFlagsOf(moof: Buffer, tfhd: BoxRef): number | undefined {
	if (tfhd.end - tfhd.start < 8) throw new Fmp4FormatError('truncated tfhd');
	const flags = moof.readUInt32BE(tfhd.start) & 0x00ff_ffff;
	if (!(flags & TFHD_DEFAULT_SAMPLE_FLAGS)) return undefined;
	// version/flags and track_id, then each optional field the flags announce, in this order.
	let offset = tfhd.start + 8;
	if (flags & 0x1) offset += 8; // base_data_offset
	if (flags & 0x2) offset += 4; // sample_description_index
	if (flags & 0x8) offset += 4; // default_sample_duration
	if (flags & 0x10) offset += 4; // default_sample_size
	if (offset + 4 > tfhd.end) throw new Fmp4FormatError('truncated tfhd');
	return moof.readUInt32BE(offset);
}
