import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Command, FrameStreamDecoder, SynchrophasorSession,
  encodeCommandFrame, encodeConfigFrame, encodeDataFrame, encodeHeaderFrame,
} from '../src/index.js';

const cfg = {
  timeBase: 1000000, dataRate: 50,
  pmus: [{ stationName: 'PMU1', idCode: 7,
    format: { phasorFloat: true, freqFloat: true },
    phasorChannels: [{ name: 'VA' }], nominalHz: 50 }],
};
const configFrame = encodeConfigFrame(cfg, { idCode: 7 });
const dataFrame = (soc, fracsec) => encodeDataFrame(cfg, {
  idCode: 7, soc, fracsec, pmus: [{ phasors: [{ real: 230, imag: 0 }], freqHz: 50 }],
});
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

test('stream decoder splits concatenated frames', () => {
  const dec = new FrameStreamDecoder();
  const frames = dec.push(concat(configFrame, dataFrame(1, 0), dataFrame(1, 20000)));
  assert.equal(frames.length, 3);
  assert.equal(dec.stats.frames, 3);
  assert.equal(dec.pendingBytes, 0);
});

test('stream decoder handles byte-at-a-time delivery', () => {
  const dec = new FrameStreamDecoder();
  const all = concat(configFrame, dataFrame(2, 0));
  const frames = [];
  for (const byte of all) frames.push(...dec.push(Uint8Array.from([byte])));
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[1], dataFrame(2, 0));
});

test('stream decoder resyncs after garbage bytes', () => {
  const dec = new FrameStreamDecoder();
  const frames = dec.push(concat(Uint8Array.from([0x00, 0x13, 0x37]), dataFrame(3, 0)));
  assert.equal(frames.length, 1);
  assert.equal(dec.stats.skippedBytes, 3);
});

test('stream decoder recovers a valid frame after a CRC-corrupt one', () => {
  const corrupt = dataFrame(4, 0).slice();
  corrupt[20] ^= 0xff;
  const dec = new FrameStreamDecoder();
  const frames = dec.push(concat(corrupt, dataFrame(4, 20000)));
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], dataFrame(4, 20000));
  assert.ok(dec.stats.crcErrors >= 1);
});

test('stream decoder recovers a frame whose SYNC hides inside corrupt bytes', () => {
  const inner = encodeCommandFrame({ idCode: 1, command: Command.TURN_ON_DATA });
  // Fake header claiming a huge frame, then the real frame inside it.
  const fake = Uint8Array.from([0xaa, 0x01, 0x00, 0x40, 0x00, 0x01]);
  const dec = new FrameStreamDecoder();
  const frames = dec.push(concat(fake, inner, new Uint8Array(64)));
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], inner);
});

test('implausible FRAMESIZE is skipped, not awaited forever', () => {
  const dec = new FrameStreamDecoder({ maxFrameSize: 1024 });
  const bogus = Uint8Array.from([0xaa, 0x01, 0xff, 0xff]); // FRAMESIZE 65535
  const frames = dec.push(concat(bogus, dataFrame(5, 0)));
  assert.equal(frames.length, 1);
  assert.equal(dec.stats.badFrameSizes, 1);
});

test('partial frame is buffered until complete', () => {
  const dec = new FrameStreamDecoder();
  const frame = dataFrame(6, 0);
  assert.equal(dec.push(frame.subarray(0, 10)).length, 0);
  assert.equal(dec.pendingBytes, 10);
  assert.equal(dec.push(frame.subarray(10)).length, 1);
  assert.equal(dec.pendingBytes, 0);
});

test('verifyCrc: false passes frames through unchecked', () => {
  const corrupt = dataFrame(7, 0).slice();
  corrupt[20] ^= 0xff;
  const dec = new FrameStreamDecoder({ verifyCrc: false });
  assert.equal(dec.push(corrupt).length, 1);
  assert.equal(dec.stats.crcErrors, 0);
});

test('session decodes data against the config in force', () => {
  const session = new SynchrophasorSession();
  const events = session.push(concat(configFrame, dataFrame(10, 500000)));
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, 'config');
  assert.equal(events[1].kind, 'data');
  assert.equal(events[1].timestampMs, 10500);
  assert.equal(events[1].pmus[0].phasors[0].magnitude, 230);
  assert.equal(session.configFor(7).timeBase, 1000000);
});

test('session reports data before config as raw/awaitingConfig', () => {
  const session = new SynchrophasorSession();
  const events = session.push(dataFrame(11, 0));
  assert.equal(events[0].kind, 'raw');
  assert.equal(events[0].awaitingConfig, true);
  // Once the config arrives, later data decodes.
  const later = session.push(concat(configFrame, dataFrame(11, 20000)));
  assert.equal(later[1].kind, 'data');
});

test('session keeps configs separate per IDCODE and accepts updates', () => {
  const session = new SynchrophasorSession();
  const cfgB = { ...cfg, dataRate: 25, pmus: [{ ...cfg.pmus[0], idCode: 8 }] };
  session.push(encodeConfigFrame(cfgB, { idCode: 8 }));
  assert.equal(session.configFor(7), undefined);
  assert.equal(session.configFor(8).dataRate, 25);
  session.push(configFrame);
  const updated = { ...cfg, dataRate: 100 };
  session.push(encodeConfigFrame(updated, { idCode: 7 }));
  assert.equal(session.configFor(7).dataRate, 100);
});

test('session surfaces header and command frames', () => {
  const session = new SynchrophasorSession();
  const events = session.push(concat(
    encodeHeaderFrame({ idCode: 7, text: 'hello' }),
    encodeCommandFrame({ idCode: 7, command: Command.TURN_OFF_DATA }),
  ));
  assert.equal(events[0].kind, 'header');
  assert.equal(events[0].text, 'hello');
  assert.equal(events[1].kind, 'command');
  assert.equal(events[1].commandName, 'turn-off-data');
});

test('session survives garbage between frames', () => {
  const session = new SynchrophasorSession();
  const events = session.push(concat(
    Uint8Array.from([9, 9, 9]), configFrame, Uint8Array.from([0xaa, 0x00, 0x00, 0x05]), dataFrame(12, 0),
  ));
  assert.deepEqual(events.map((e) => e.kind), ['config', 'data']);
});
