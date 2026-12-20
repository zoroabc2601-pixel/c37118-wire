import { crc16Ccitt } from './crc.js';
import { decodeFrame, decodeHeader, MIN_FRAME_BYTES } from './codec.js';
import { C37118Error } from './errors.js';

/**
 * Incremental frame splitter for a TCP/serial byte stream. Resynchronizes
 * on the 0xAA SYNC byte after garbage or a CRC failure: a candidate frame
 * whose CHK does not verify is abandoned one byte at a time, so a valid
 * frame starting inside corrupt bytes is still recovered.
 */
export class FrameStreamDecoder {
  constructor({ maxFrameSize = 65535, verifyCrc = true } = {}) {
    if (!Number.isInteger(maxFrameSize) || maxFrameSize < MIN_FRAME_BYTES || maxFrameSize > 65535) {
      throw new C37118Error(`maxFrameSize must be in [${MIN_FRAME_BYTES}, 65535]`, 'OUT_OF_RANGE');
    }
    this.maxFrameSize = maxFrameSize;
    this.verifyCrc = verifyCrc;
    this.buffer = new Uint8Array(0);
    this.stats = { frames: 0, skippedBytes: 0, crcErrors: 0, badFrameSizes: 0 };
  }

  /** Feed a chunk; returns complete raw frames (copies) in arrival order. */
  push(chunk) {
    const incoming = chunk instanceof Uint8Array ? chunk : Uint8Array.from(chunk ?? []);
    const merged = new Uint8Array(this.buffer.length + incoming.length);
    merged.set(this.buffer);
    merged.set(incoming, this.buffer.length);
    this.buffer = merged;

    const frames = [];
    for (;;) {
      const buf = this.buffer;
      if (buf.length === 0) break;
      if (buf[0] !== 0xaa) {
        const next = buf.indexOf(0xaa);
        const skip = next === -1 ? buf.length : next;
        this.stats.skippedBytes += skip;
        this.buffer = buf.slice(skip);
        continue;
      }
      if (buf.length < 4) break; // need FRAMESIZE
      const frameSize = (buf[2] << 8) | buf[3];
      if (frameSize < MIN_FRAME_BYTES || frameSize > this.maxFrameSize) {
        this.stats.badFrameSizes++;
        this.stats.skippedBytes++;
        this.buffer = buf.slice(1);
        continue;
      }
      if (buf.length < frameSize) break; // wait for the rest
      const candidate = buf.subarray(0, frameSize);
      if (this.verifyCrc) {
        const expected = (candidate[frameSize - 2] << 8) | candidate[frameSize - 1];
        if (crc16Ccitt(candidate.subarray(0, frameSize - 2)) !== expected) {
          this.stats.crcErrors++;
          this.stats.skippedBytes++;
          this.buffer = buf.slice(1);
          continue;
        }
      }
      frames.push(candidate.slice());
      this.stats.frames++;
      this.buffer = buf.slice(frameSize);
    }
    return frames;
  }

  /** Bytes buffered awaiting the rest of a frame. */
  get pendingBytes() {
    return this.buffer.length;
  }

  reset() {
    this.buffer = new Uint8Array(0);
    this.stats = { frames: 0, skippedBytes: 0, crcErrors: 0, badFrameSizes: 0 };
  }
}

/**
 * Stateful session: remembers the CONFIG-1/2 in force per IDCODE and
 * decodes DATA frames against it. Feed socket chunks, get typed events:
 * { kind: 'config'|'data'|'header'|'command'|'raw', ...decoded }.
 * A DATA frame arriving before its config is reported as kind 'raw'
 * with `awaitingConfig: true` instead of throwing.
 */
export class SynchrophasorSession {
  constructor(options = {}) {
    this.stream = new FrameStreamDecoder(options);
    this.configs = new Map(); // idCode -> config
  }

  get stats() {
    return this.stream.stats;
  }

  configFor(idCode) {
    return this.configs.get(idCode);
  }

  push(chunk) {
    const events = [];
    for (const raw of this.stream.push(chunk)) {
      const header = decodeHeader(raw);
      if (header.type === 'config1' || header.type === 'config2') {
        const decoded = decodeFrame(raw);
        this.configs.set(header.idCode, decoded.config);
        events.push({ kind: 'config', ...decoded });
      } else if (header.type === 'data') {
        const config = this.configs.get(header.idCode);
        if (config) {
          events.push({ kind: 'data', ...decodeFrame(raw, config) });
        } else {
          events.push({ kind: 'raw', awaitingConfig: true, ...decodeFrame(raw) });
        }
      } else if (header.type === 'header' || header.type === 'command') {
        events.push({ kind: header.type, ...decodeFrame(raw) });
      } else {
        events.push({ kind: 'raw', ...decodeFrame(raw) });
      }
    }
    return events;
  }
}
