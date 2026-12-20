import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  crc16Ccitt, Command, decodeCommandFrame, decodeConfigFrame, decodeDataFrame,
  decodeFrame, decodeHeader, decodeHeaderFrame, decodeStat, decodeTimeQuality,
  dataFrameSize, encodeCommandFrame, encodeConfigFrame, encodeDataFrame,
  encodeFrame, encodeHeaderFrame, formatWord, parseFormat, timestampMs,
  verifyFrame, C37118Error,
} from '../src/index.js';

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g).map((h) => parseInt(h, 16)));
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !~= ${b}`);

const floatCfg = {
  timeBase: 1000000, dataRate: 50,
  pmus: [{
    stationName: 'PMU1', idCode: 7,
    format: { phasorFloat: true, analogFloat: true, freqFloat: true },
    phasorChannels: [{ name: 'VA', type: 'voltage', scaleFactor: 100000 }],
    analogChannels: [{ name: 'P', type: 1, scaleFactor: 100000 }],
    digitalChannels: [{ names: ['BRK'], normalMask: 0, validMask: 1 }],
    nominalHz: 50, configCount: 3,
  }],
};

const intCfg = {
  timeBase: 1000000, dataRate: -5,
  pmus: [{
    stationName: 'SUB A', idCode: 2, format: {},
    phasorChannels: [
      { name: 'VA', type: 'voltage', scaleFactor: 100000 },
      { name: 'IA', type: 'current', scaleFactor: 10000 },
    ],
    analogChannels: [{ name: 'TEMP', type: 0, scaleFactor: -50000 }],
    digitalChannels: [], nominalHz: 60, configCount: 0,
  }],
};

test('CRC-16/CCITT-FALSE check value', () => {
  assert.equal(crc16Ccitt(new TextEncoder().encode('123456789')), 0x29b1);
  assert.equal(crc16Ccitt(new Uint8Array(0)), 0xffff);
});

test('exact-byte vector: SEND_CONFIG2 command frame', () => {
  const frame = encodeCommandFrame({ idCode: 1, soc: 0, command: Command.SEND_CONFIG2 });
  assert.equal(hex(frame), 'aa410012000100000000000000000005e5e8');
  const decoded = decodeCommandFrame(unhex('aa410012000100000000000000000005e5e8'));
  assert.equal(decoded.command, 5);
  assert.equal(decoded.commandName, 'send-config2');
  assert.equal(decoded.idCode, 1);
  assert.equal(decoded.extra.length, 0);
});

test('exact-byte vector: header frame', () => {
  assert.equal(hex(encodeHeaderFrame({ idCode: 2, soc: 1, text: 'PMU OK' })),
    'aa11001600020000000100000000504d55204f4b70c6');
  assert.equal(decodeHeaderFrame(unhex('aa11001600020000000100000000504d55204f4b70c6')).text, 'PMU OK');
});

test('exact-byte vector: float data frame', () => {
  const frame = encodeDataFrame(floatCfg, {
    idCode: 7, soc: 1700000000, fracsec: 500000,
    pmus: [{ stat: 0, phasors: [{ real: 230, imag: 0 }], freqHz: 50.02, dfreq: 0.1, analogs: [123.5], digitals: [1] }],
  });
  assert.equal(hex(frame),
    'aa01002800076553f1000007a120000043660000000000004248147b3dcccccd42f70000000125bd');
  const d = decodeDataFrame(frame, floatCfg);
  assert.equal(d.timestampMs, 1700000000500);
  assert.equal(d.pmus[0].phasors[0].real, 230);
  close(d.pmus[0].freqHz, 50.02, 1e-5);
  close(d.pmus[0].dfreq, 0.1, 1e-7);
  assert.equal(d.pmus[0].analogs[0].value, 123.5);
  assert.equal(d.pmus[0].digitals[0].abnormalBits, 1);
});

test('exact-byte vector: integer rectangular data frame', () => {
  const frame = unhex('aa0100200002000000010003d09080000064ffce000f0003ffceffe7fffbdea9');
  const d = decodeDataFrame(frame, intCfg);
  assert.equal(d.pmus[0].statDecoded.dataErrorName, 'test-mode');
  assert.equal(d.pmus[0].phasors[0].real, 100); // 100 counts * 1.0
  assert.equal(d.pmus[0].phasors[0].imag, -50);
  assert.equal(d.pmus[0].phasors[1].real, 1.5); // 15 counts * 0.1
  close(d.pmus[0].freqHz, 59.95, 1e-9); // 60 - 50 mHz
  assert.equal(d.pmus[0].dfreq, -0.25);
  assert.equal(d.pmus[0].analogs[0].raw, -5);
  assert.equal(d.pmus[0].analogs[0].value, 2.5); // -5 * -0.5
  const re = encodeDataFrame(intCfg, {
    idCode: 2, soc: 1, fracsec: 250000,
    pmus: [{ stat: 0x8000, phasors: [{ real: 100, imag: -50 }, { real: 1.5, imag: 0.3 }],
      freqHz: 59.95, dfreq: -0.25, analogs: [2.5], digitals: [] }],
  });
  assert.equal(hex(re), hex(frame));
});

test('exact-byte vector: integer polar phasor (angle in 1e-4 rad)', () => {
  const cfg = {
    timeBase: 1000, dataRate: 30,
    pmus: [{ stationName: 'P', idCode: 3, format: { phasorPolar: true },
      phasorChannels: [{ name: 'V', scaleFactor: 100000 }], nominalHz: 50 }],
  };
  const d = decodeDataFrame(unhex('aa01001a00030000000a000001f4000001901388006400000441'), cfg);
  assert.equal(d.pmus[0].phasors[0].magnitude, 400);
  assert.equal(d.pmus[0].phasors[0].angle, 0.5);
  close(d.pmus[0].phasors[0].real, 400 * Math.cos(0.5), 1e-9);
  close(d.pmus[0].freqHz, 50.1, 1e-9);
  assert.equal(d.timestampMs, 10500);
});

test('config frame round-trip preserves every field', () => {
  const frame = encodeConfigFrame(floatCfg, { idCode: 7, soc: 1700000000 });
  assert.equal(frame.length, 354);
  assert.equal(decodeHeader(frame).type, 'config2');
  const { config, trailingBytes } = decodeConfigFrame(frame);
  assert.equal(trailingBytes, 0);
  assert.equal(config.timeBase, 1000000);
  assert.equal(config.dataRate, 50);
  const pmu = config.pmus[0];
  assert.equal(pmu.stationName, 'PMU1');
  assert.equal(pmu.idCode, 7);
  assert.equal(pmu.formatWord, 0x000e);
  assert.deepEqual(pmu.format, { phasorPolar: false, phasorFloat: true, analogFloat: true, freqFloat: true });
  assert.equal(pmu.phasorChannels[0].name, 'VA');
  assert.equal(pmu.analogChannels[0].type, 1);
  assert.equal(pmu.digitalChannels[0].names[0], 'BRK');
  assert.equal(pmu.digitalChannels[0].names.length, 16);
  assert.equal(pmu.digitalChannels[0].validMask, 1);
  assert.equal(pmu.nominalHz, 50);
  assert.equal(pmu.configCount, 3);
  // Re-encoding the decoded config is byte-identical.
  assert.equal(hex(encodeConfigFrame(config, { idCode: 7, soc: 1700000000 })), hex(frame));
});

test('config1 type and negative DATA_RATE round-trip', () => {
  const frame = encodeConfigFrame(intCfg, { idCode: 2, type: 'config1' });
  const decoded = decodeConfigFrame(frame);
  assert.equal(decoded.type, 'config1');
  assert.equal(decoded.config.dataRate, -5); // 1 frame per 5 s
  assert.equal(decoded.config.pmus[0].analogChannels[0].scaleFactor, -50000);
  assert.equal(decoded.config.pmus[0].phasorChannels[1].type, 'current');
  assert.equal(decoded.config.pmus[0].nominalHz, 60);
});

test('multi-PMU config + data round-trip with mixed formats', () => {
  const cfg = {
    timeBase: 16777215, dataRate: 60,
    pmus: [
      { stationName: 'A', idCode: 11, format: { phasorPolar: true, phasorFloat: true, freqFloat: true },
        phasorChannels: [{ name: 'V1' }, { name: 'I1', type: 'current' }], nominalHz: 60 },
      { stationName: 'B', idCode: 12, format: {},
        phasorChannels: [{ name: 'V2', scaleFactor: 50000 }],
        digitalChannels: [{ normalMask: 0x0003, validMask: 0x000f }], nominalHz: 60 },
    ],
  };
  const config2 = decodeConfigFrame(encodeConfigFrame(cfg, { idCode: 99 })).config;
  const frame = encodeDataFrame(config2, {
    idCode: 99, soc: 100, fracsec: 8388607,
    pmus: [
      { phasors: [{ magnitude: 120, angle: 0.25 }, { magnitude: 5, angle: -0.5 }], freqHz: 60.01, dfreq: 0.02 },
      { stat: 0x2000, phasors: [{ real: 10, imag: 5 }], freqHz: 59.99, dfreq: -0.01, digitals: [0x0001] },
    ],
  });
  assert.equal(frame.length, dataFrameSize(cfg));
  const d = decodeDataFrame(frame, config2);
  assert.equal(d.pmus.length, 2);
  close(d.pmus[0].phasors[0].magnitude, 120, 1e-5);
  close(d.pmus[0].phasors[1].angle, -0.5, 1e-7);
  assert.equal(d.pmus[1].phasors[0].real, 10);
  assert.equal(d.pmus[1].statDecoded.pmuOutOfSync, true);
  assert.equal(d.pmus[1].digitals[0].abnormalBits, 0x0002);
});

test('all 16 FORMAT combinations round-trip a data frame', () => {
  for (let word = 0; word < 16; word++) {
    const cfg = {
      timeBase: 1000000, dataRate: 30,
      pmus: [{ stationName: 'F', idCode: 1, format: word,
        phasorChannels: [{ name: 'V', scaleFactor: 100000 }],
        analogChannels: [{ name: 'A', scaleFactor: 100000 }],
        digitalChannels: [{}], nominalHz: 50 }],
    };
    const frame = encodeDataFrame(cfg, {
      idCode: 1, soc: 5, fracsec: 100,
      pmus: [{ phasors: [{ magnitude: 200, angle: 0.3 }], freqHz: 50.05, dfreq: 0.04, analogs: [7.5], digitals: [0x8001] }],
    });
    const d = decodeDataFrame(frame, cfg);
    close(d.pmus[0].phasors[0].magnitude, 200, 0.15); // int formats quantize to 1 count
    close(d.pmus[0].freqHz, 50.05, 1e-4);
    close(d.pmus[0].analogs[0].value, 7.5, 0.51); // int analogs quantize to 1 count
    assert.equal(d.pmus[0].digitals[0].word, 0x8001);
    assert.equal(formatWord(parseFormat(word)), word);
  }
});

test('integer phasor/freq saturation clamps instead of wrapping', () => {
  const frame = encodeDataFrame(intCfg, {
    idCode: 2,
    pmus: [{ phasors: [{ real: 1e9, imag: -1e9 }, { real: 0, imag: 0 }], freqHz: 500, dfreq: -500, analogs: [0] }],
  });
  const d = decodeDataFrame(frame, intCfg);
  assert.equal(d.pmus[0].phasors[0].real, 32767);
  assert.equal(d.pmus[0].phasors[0].imag, -32768);
  close(d.pmus[0].freqHz, 60 + 32.767, 1e-9);
  assert.equal(d.pmus[0].dfreq, -327.68);
});

test('STAT and time-quality decoding', () => {
  const stat = decodeStat(0b01_1_0_1_1_0_101_10_0101);
  assert.equal(stat.dataErrorName, 'pmu-error');
  assert.equal(stat.pmuOutOfSync, true);
  assert.equal(stat.triggerDetected, true);
  assert.equal(stat.configChanged, true);
  assert.equal(stat.timeQuality, 0b101);
  assert.equal(stat.unlockedTime, 2);
  assert.equal(stat.triggerReason, 5);
  const tq = decodeTimeQuality(0xe5);
  assert.equal(tq.leapSecondDirection, 'delete');
  assert.equal(tq.leapSecondPending, true);
  assert.equal(tq.leapSecondOccurred, true);
  assert.equal(tq.qualityCode, 5);
});

test('timestampMs uses TIME_BASE resolution', () => {
  assert.equal(timestampMs(10, 500000, 1000000), 10500);
  assert.equal(timestampMs(10, 1, 3), 10000 + 1000 / 3);
  assert.throws(() => timestampMs(0, 0, 0), C37118Error);
});

test('decodeFrame dispatches by type; config3/unknown return raw body', () => {
  assert.equal(decodeFrame(encodeHeaderFrame({ idCode: 1, text: 'x' })).type, 'header');
  assert.equal(decodeFrame(encodeCommandFrame({ idCode: 1, command: 2 })).commandName, 'turn-on-data');
  const cfg3 = encodeFrame({ type: 'config3', version: 2, idCode: 9, body: Uint8Array.from([1, 2, 3]) });
  const d3 = decodeFrame(cfg3);
  assert.equal(d3.type, 'config3');
  assert.deepEqual([...d3.body], [1, 2, 3]);
  const dataNoCfg = decodeFrame(encodeDataFrame(floatCfg, {
    idCode: 7, pmus: [{ phasors: [{ real: 1, imag: 0 }], analogs: [0], digitals: [0] }],
  }));
  assert.equal(dataNoCfg.type, 'data');
  assert.ok(dataNoCfg.body instanceof Uint8Array);
});

test('CRC corruption is rejected with CRC_MISMATCH', () => {
  const frame = encodeCommandFrame({ idCode: 1, command: 2 });
  frame[10] ^= 0xff;
  assert.throws(() => verifyFrame(frame), (e) => e.code === 'CRC_MISMATCH');
  assert.throws(() => decodeFrame(frame), (e) => e.code === 'CRC_MISMATCH');
});

test('truncation, bad sync, and bad FRAMESIZE are rejected', () => {
  const frame = encodeCommandFrame({ idCode: 1, command: 2 });
  assert.throws(() => verifyFrame(frame.subarray(0, 10)), (e) => e.code === 'TRUNCATED');
  assert.throws(() => verifyFrame(frame.subarray(0, 17)), (e) => e.code === 'TRUNCATED');
  const badSync = frame.slice(); badSync[0] = 0xab;
  assert.throws(() => decodeHeader(badSync), (e) => e.code === 'BAD_SYNC');
  const tiny = encodeFrame({ type: 'header', idCode: 1 });
  tiny[2] = 0; tiny[3] = 10; // FRAMESIZE below minimum (CRC now stale too)
  assert.throws(() => verifyFrame(tiny), (e) => e.code === 'BAD_FRAMESIZE');
});

test('data frame size must match the config exactly', () => {
  const frame = encodeDataFrame(floatCfg, {
    idCode: 7, pmus: [{ phasors: [{ real: 1, imag: 0 }], analogs: [0], digitals: [0] }],
  });
  assert.throws(() => decodeDataFrame(frame, intCfg), (e) => e.code === 'SIZE_MISMATCH');
});

test('FRACSEC at or above TIME_BASE is rejected', () => {
  const frame = encodeFrame({ type: 'data', idCode: 7, fracsec: 1000000, body: new Uint8Array(24) });
  assert.throws(() => decodeDataFrame(frame, floatCfg), (e) => e.code === 'BAD_FRACSEC');
  assert.throws(() => encodeDataFrame(floatCfg, {
    idCode: 7, fracsec: 1000000,
    pmus: [{ phasors: [{ real: 0, imag: 0 }], analogs: [0], digitals: [0] }],
  }), C37118Error);
});

test('config with hostile channel counts cannot overrun the frame', () => {
  // Hand-build a CONFIG-2 claiming 60000 phasors in a tiny frame (valid CRC).
  const body = new Uint8Array(4 + 2 + 16 + 10 + 2);
  const view = new DataView(body.buffer);
  view.setUint32(0, 1000000);
  view.setUint16(4, 1);
  view.setUint16(6 + 16 + 2 + 2, 60000); // PHNMR
  const frame = encodeFrame({ type: 'config2', idCode: 1, body });
  assert.throws(() => decodeConfigFrame(frame), (e) => e.code === 'TRUNCATED');
});

test('TIME_BASE of zero in a config frame is rejected', () => {
  const body = new Uint8Array(8);
  const frame = encodeFrame({ type: 'config2', idCode: 1, body });
  assert.throws(() => decodeConfigFrame(frame), (e) => e.code === 'BAD_TIME_BASE');
});

test('wrong-type decoders reject other frame types', () => {
  const cmd = encodeCommandFrame({ idCode: 1, command: 2 });
  assert.throws(() => decodeConfigFrame(cmd), (e) => e.code === 'BAD_TYPE');
  assert.throws(() => decodeDataFrame(cmd, floatCfg), (e) => e.code === 'BAD_TYPE');
  assert.throws(() => decodeHeaderFrame(cmd), (e) => e.code === 'BAD_TYPE');
});

test('encoder input validation', () => {
  assert.throws(() => encodeConfigFrame({ pmus: [{ stationName: 'x'.repeat(17) }] }), C37118Error);
  assert.throws(() => encodeConfigFrame({ pmus: [{ stationName: 'é' }] }), C37118Error);
  assert.throws(() => encodeConfigFrame({ timeBase: 0, pmus: [] }), C37118Error);
  assert.throws(() => encodeConfigFrame({ pmus: [{ nominalHz: 55 }] }), C37118Error);
  assert.throws(() => encodeDataFrame(floatCfg, { idCode: 7, pmus: [] }), C37118Error);
  assert.throws(() => encodeHeaderFrame({ idCode: 1, text: 'héllo' }), C37118Error);
  assert.throws(() => encodeCommandFrame({ idCode: 70000, command: 1 }), C37118Error);
});

test('empty config (NUM_PMU 0) round-trips', () => {
  const frame = encodeConfigFrame({ timeBase: 1000, dataRate: 0, pmus: [] }, { idCode: 5 });
  const { config } = decodeConfigFrame(frame);
  assert.equal(config.pmus.length, 0);
  assert.equal(dataFrameSize(config), 16);
});
