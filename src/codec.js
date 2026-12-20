import { crc16Ccitt } from './crc.js';
import { C37118Error } from './errors.js';

/**
 * IEEE C37.118.2-2011 (synchrophasor data transfer) sans-I/O codec.
 *
 * Every frame: SYNC(2) FRAMESIZE(2) IDCODE(2) SOC(4) FRACSEC(4) body CHK(2).
 * All multi-byte words are big-endian. CHK is CRC-16/CCITT-FALSE over every
 * preceding byte of the frame.
 */

export const FrameType = Object.freeze({
  DATA: 0,
  HEADER: 1,
  CONFIG1: 2,
  CONFIG2: 3,
  COMMAND: 4,
  CONFIG3: 5,
});

export const FRAME_TYPE_NAMES = Object.freeze({
  0: 'data',
  1: 'header',
  2: 'config1',
  3: 'config2',
  4: 'command',
  5: 'config3',
});

/** Command words (CMD) sent from a PDC/client to a PMU. */
export const Command = Object.freeze({
  TURN_OFF_DATA: 1,
  TURN_ON_DATA: 2,
  SEND_HEADER: 3,
  SEND_CONFIG1: 4,
  SEND_CONFIG2: 5,
  SEND_CONFIG3: 6,
});

export const COMMAND_NAMES = Object.freeze({
  1: 'turn-off-data',
  2: 'turn-on-data',
  3: 'send-header',
  4: 'send-config1',
  5: 'send-config2',
  6: 'send-config3',
});

const HEADER_BYTES = 14;
const CHK_BYTES = 2;
export const MIN_FRAME_BYTES = HEADER_BYTES + CHK_BYTES;

// ---------------------------------------------------------------- helpers

function fail(message, code) {
  throw new C37118Error(message, code);
}

function asBytes(input, what = 'frame') {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (Array.isArray(input)) return Uint8Array.from(input);
  fail(`${what} must be a Uint8Array, ArrayBuffer, or byte array`, 'BAD_INPUT');
}

function checkInt(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(`${name} must be an integer in [${min}, ${max}], got ${value}`, 'OUT_OF_RANGE');
  }
  return value;
}

function checkFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${name} must be a finite number, got ${value}`, 'OUT_OF_RANGE');
  }
  return value;
}

const clampInt = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));

function asciiName(name, what) {
  const s = String(name ?? '');
  if (s.length > 16) fail(`${what} "${s}" exceeds 16 characters`, 'NAME_TOO_LONG');
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x7f) fail(`${what} "${s}" is not ASCII`, 'NOT_ASCII');
  }
  return s;
}

function writeName(out, offset, name) {
  // 16 bytes, space padded (the convention used by PMU vendors).
  for (let i = 0; i < 16; i++) out[offset + i] = i < name.length ? name.charCodeAt(i) : 0x20;
}

function readName(bytes, offset) {
  let s = '';
  for (let i = 0; i < 16; i++) {
    const c = bytes[offset + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.replace(/ +$/, '');
}

/** Signed 24-bit big-endian (ANUNIT scale factor). */
function readInt24(bytes, offset) {
  let v = (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
  if (v & 0x800000) v -= 0x1000000;
  return v;
}

// ------------------------------------------------------------------ header

/**
 * Decode the common 14-byte header. Does not verify the CRC or that the
 * buffer holds the whole declared frame; use decodeFrame for that.
 */
export function decodeHeader(input) {
  const bytes = asBytes(input);
  if (bytes.length < HEADER_BYTES) {
    fail(`frame header needs ${HEADER_BYTES} bytes, got ${bytes.length}`, 'TRUNCATED');
  }
  if (bytes[0] !== 0xaa) {
    fail(`bad SYNC byte 0x${bytes[0].toString(16).padStart(2, '0')}, expected 0xaa`, 'BAD_SYNC');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const typeCode = (bytes[1] >> 4) & 0x07;
  const fracsecWord = view.getUint32(10);
  return {
    type: FRAME_TYPE_NAMES[typeCode] ?? 'unknown',
    typeCode,
    version: bytes[1] & 0x0f,
    reservedBit: (bytes[1] >> 7) & 1,
    frameSize: view.getUint16(2),
    idCode: view.getUint16(4),
    soc: view.getUint32(6),
    timeQuality: fracsecWord >>> 24,
    fracsec: fracsecWord & 0x00ffffff,
  };
}

/** Verify length + CRC of one complete frame; returns its header. */
export function verifyFrame(input) {
  const bytes = asBytes(input);
  const header = decodeHeader(bytes);
  if (header.frameSize < MIN_FRAME_BYTES) {
    fail(`FRAMESIZE ${header.frameSize} is below the ${MIN_FRAME_BYTES}-byte minimum`, 'BAD_FRAMESIZE');
  }
  if (bytes.length < header.frameSize) {
    fail(`frame truncated: FRAMESIZE ${header.frameSize}, buffer ${bytes.length}`, 'TRUNCATED');
  }
  const frame = bytes.subarray(0, header.frameSize);
  const expected = (frame[header.frameSize - 2] << 8) | frame[header.frameSize - 1];
  const actual = crc16Ccitt(frame.subarray(0, header.frameSize - CHK_BYTES));
  if (actual !== expected) {
    fail(
      `CRC mismatch: CHK 0x${expected.toString(16).padStart(4, '0')}, computed 0x${actual
        .toString(16)
        .padStart(4, '0')}`,
      'CRC_MISMATCH',
    );
  }
  return header;
}

/**
 * Low-level frame builder. `body` is everything between FRACSEC and CHK.
 * Prefer the typed encoders below.
 */
export function encodeFrame({ type, typeCode, version = 1, idCode, soc = 0, fracsec = 0, timeQuality = 0, body = new Uint8Array(0) } = {}) {
  const code = typeCode ?? Object.entries(FRAME_TYPE_NAMES).find(([, n]) => n === type)?.[0];
  if (code === undefined) fail(`unknown frame type "${type}"`, 'BAD_TYPE');
  checkInt(Number(code), 0, 7, 'typeCode');
  checkInt(version, 0, 15, 'version');
  checkInt(idCode, 0, 0xffff, 'idCode');
  checkInt(soc, 0, 0xffffffff, 'soc');
  checkInt(fracsec, 0, 0x00ffffff, 'fracsec');
  checkInt(timeQuality, 0, 0xff, 'timeQuality');
  const bodyBytes = asBytes(body, 'body');
  const frameSize = HEADER_BYTES + bodyBytes.length + CHK_BYTES;
  if (frameSize > 0xffff) fail(`frame of ${frameSize} bytes exceeds FRAMESIZE limit`, 'TOO_LARGE');
  const out = new Uint8Array(frameSize);
  const view = new DataView(out.buffer);
  out[0] = 0xaa;
  out[1] = (Number(code) << 4) | version;
  view.setUint16(2, frameSize);
  view.setUint16(4, idCode);
  view.setUint32(6, soc);
  view.setUint32(10, ((timeQuality << 24) | fracsec) >>> 0);
  out.set(bodyBytes, HEADER_BYTES);
  view.setUint16(frameSize - CHK_BYTES, crc16Ccitt(out.subarray(0, frameSize - CHK_BYTES)));
  return out;
}

/** Decode the FRACSEC time-quality byte (leap-second flags + quality code). */
export function decodeTimeQuality(byte) {
  checkInt(byte, 0, 0xff, 'timeQuality');
  return {
    raw: byte,
    leapSecondDirection: (byte >> 7) & 1 ? 'delete' : 'add',
    leapSecondPending: Boolean(byte & 0x40),
    leapSecondOccurred: Boolean(byte & 0x20),
    qualityCode: byte & 0x0f, // 0 = normal operation, 0xF = clock fault
  };
}

/**
 * Reporting instant as epoch milliseconds (float; sub-ms precision kept).
 * `fracsec` counts in units of 1/timeBase seconds.
 */
export function timestampMs(soc, fracsec, timeBase) {
  checkInt(timeBase, 1, 0x00ffffff, 'timeBase');
  return soc * 1000 + (fracsec * 1000) / timeBase;
}

// ------------------------------------------------------------------ FORMAT

/** FORMAT word: bit0 polar phasors, bit1 float phasors, bit2 float analogs, bit3 float FREQ/DFREQ. */
export function parseFormat(word) {
  checkInt(word, 0, 0xffff, 'format');
  return {
    phasorPolar: Boolean(word & 0x0001),
    phasorFloat: Boolean(word & 0x0002),
    analogFloat: Boolean(word & 0x0004),
    freqFloat: Boolean(word & 0x0008),
  };
}

export function formatWord(format = {}) {
  if (typeof format === 'number') return checkInt(format, 0, 0xffff, 'format');
  return (
    (format.phasorPolar ? 1 : 0) |
    (format.phasorFloat ? 2 : 0) |
    (format.analogFloat ? 4 : 0) |
    (format.freqFloat ? 8 : 0)
  );
}

// ------------------------------------------------------------------ config

function normalizePmu(pmu, index) {
  if (!pmu || typeof pmu !== 'object') fail(`pmus[${index}] must be an object`, 'BAD_INPUT');
  const phasorChannels = (pmu.phasorChannels ?? []).map((c, i) => ({
    name: asciiName(c.name ?? `PH${i + 1}`, `phasor channel name`),
    type: c.type === 'current' || c.type === 1 ? 'current' : 'voltage',
    // PHUNIT scale factor: engineering units per count = scaleFactor * 1e-5.
    scaleFactor: checkInt(c.scaleFactor ?? 100000, 0, 0x00ffffff, 'phasor scaleFactor'),
  }));
  const analogChannels = (pmu.analogChannels ?? []).map((c, i) => ({
    name: asciiName(c.name ?? `AN${i + 1}`, 'analog channel name'),
    type: checkInt(c.type ?? 0, 0, 0xff, 'analog type'),
    // ANUNIT: signed 24-bit, user-defined scaling (see README).
    scaleFactor: checkInt(c.scaleFactor ?? 100000, -0x800000, 0x7fffff, 'analog scaleFactor'),
  }));
  const digitalChannels = (pmu.digitalChannels ?? []).map((c, i) => ({
    names: Array.from({ length: 16 }, (_, bit) =>
      asciiName(c.names?.[bit] ?? `DG${i + 1}.${bit}`, 'digital channel name'),
    ),
    normalMask: checkInt(c.normalMask ?? 0, 0, 0xffff, 'normalMask'),
    validMask: checkInt(c.validMask ?? 0xffff, 0, 0xffff, 'validMask'),
  }));
  const nominalHz = pmu.nominalHz ?? 60;
  if (nominalHz !== 50 && nominalHz !== 60) fail(`nominalHz must be 50 or 60, got ${nominalHz}`, 'OUT_OF_RANGE');
  return {
    stationName: asciiName(pmu.stationName ?? '', 'stationName'),
    idCode: checkInt(pmu.idCode ?? 0, 0, 0xffff, 'pmu idCode'),
    format: parseFormat(formatWord(pmu.format ?? pmu.formatWord ?? 0)),
    formatWord: formatWord(pmu.format ?? pmu.formatWord ?? 0),
    phasorChannels,
    analogChannels,
    digitalChannels,
    nominalHz,
    configCount: checkInt(pmu.configCount ?? 0, 0, 0xffff, 'configCount'),
  };
}

/** Validate + fill defaults for a config object (the shape decode returns). */
export function normalizeConfig(config) {
  if (!config || typeof config !== 'object') fail('config must be an object', 'BAD_INPUT');
  const pmus = (config.pmus ?? []).map(normalizePmu);
  if (pmus.length > 0xffff) fail('too many PMUs', 'TOO_LARGE');
  return {
    timeBase: checkInt(config.timeBase ?? 1000000, 1, 0x00ffffff, 'timeBase'),
    dataRate: checkInt(config.dataRate ?? 0, -32767, 32767, 'dataRate'),
    pmus,
  };
}

export function encodeConfigFrame(config, { idCode, soc = 0, fracsec = 0, timeQuality = 0, type = 'config2', version = 1 } = {}) {
  if (type !== 'config1' && type !== 'config2') fail(`config frame type must be config1/config2, got ${type}`, 'BAD_TYPE');
  const cfg = normalizeConfig(config);
  let bodySize = 4 + 2 + 2; // TIME_BASE, NUM_PMU, DATA_RATE
  for (const pmu of cfg.pmus) {
    bodySize +=
      16 + 2 + 2 + 2 + 2 + 2 +
      16 * (pmu.phasorChannels.length + pmu.analogChannels.length + 16 * pmu.digitalChannels.length) +
      4 * (pmu.phasorChannels.length + pmu.analogChannels.length + pmu.digitalChannels.length) +
      2 + 2;
  }
  const body = new Uint8Array(bodySize);
  const view = new DataView(body.buffer);
  let o = 0;
  view.setUint32(o, cfg.timeBase); o += 4;
  view.setUint16(o, cfg.pmus.length); o += 2;
  for (const pmu of cfg.pmus) {
    writeName(body, o, pmu.stationName); o += 16;
    view.setUint16(o, pmu.idCode); o += 2;
    view.setUint16(o, pmu.formatWord); o += 2;
    view.setUint16(o, pmu.phasorChannels.length); o += 2;
    view.setUint16(o, pmu.analogChannels.length); o += 2;
    view.setUint16(o, pmu.digitalChannels.length); o += 2;
    for (const c of pmu.phasorChannels) { writeName(body, o, c.name); o += 16; }
    for (const c of pmu.analogChannels) { writeName(body, o, c.name); o += 16; }
    for (const d of pmu.digitalChannels) for (const n of d.names) { writeName(body, o, n); o += 16; }
    for (const c of pmu.phasorChannels) {
      body[o] = c.type === 'current' ? 1 : 0;
      body[o + 1] = (c.scaleFactor >> 16) & 0xff;
      body[o + 2] = (c.scaleFactor >> 8) & 0xff;
      body[o + 3] = c.scaleFactor & 0xff;
      o += 4;
    }
    for (const c of pmu.analogChannels) {
      const v = c.scaleFactor & 0x00ffffff;
      body[o] = c.type;
      body[o + 1] = (v >> 16) & 0xff;
      body[o + 2] = (v >> 8) & 0xff;
      body[o + 3] = v & 0xff;
      o += 4;
    }
    for (const d of pmu.digitalChannels) {
      view.setUint16(o, d.normalMask); o += 2;
      view.setUint16(o, d.validMask); o += 2;
    }
    view.setUint16(o, pmu.nominalHz === 50 ? 1 : 0); o += 2; // FNOM bit0
    view.setUint16(o, pmu.configCount); o += 2;
  }
  view.setInt16(o, cfg.dataRate); o += 2;
  return encodeFrame({ type, version, idCode: idCode ?? cfg.pmus[0]?.idCode ?? 0, soc, fracsec, timeQuality, body });
}

export function decodeConfigFrame(input) {
  const bytes = asBytes(input);
  const header = verifyFrame(bytes);
  if (header.type !== 'config1' && header.type !== 'config2') {
    fail(`expected a CONFIG-1/2 frame, got ${header.type}`, 'BAD_TYPE');
  }
  const end = header.frameSize - CHK_BYTES;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = HEADER_BYTES;
  const need = (n, what) => {
    if (o + n > end) fail(`CONFIG frame truncated at ${what}`, 'TRUNCATED');
  };
  need(6, 'TIME_BASE/NUM_PMU');
  const timeBase = view.getUint32(o) & 0x00ffffff; o += 4;
  if (timeBase === 0) fail('TIME_BASE is 0', 'BAD_TIME_BASE');
  const numPmu = view.getUint16(o); o += 2;
  const pmus = [];
  for (let i = 0; i < numPmu; i++) {
    need(16 + 10, `PMU ${i} fixed fields`);
    const stationName = readName(bytes, o); o += 16;
    const idCode = view.getUint16(o); o += 2;
    const fmtWord = view.getUint16(o); o += 2;
    const phnmr = view.getUint16(o); o += 2;
    const annmr = view.getUint16(o); o += 2;
    const dgnmr = view.getUint16(o); o += 2;
    const nameCount = phnmr + annmr + 16 * dgnmr;
    need(16 * nameCount + 4 * (phnmr + annmr + dgnmr) + 4, `PMU ${i} channels`);
    const names = [];
    for (let n = 0; n < nameCount; n++) { names.push(readName(bytes, o)); o += 16; }
    const phasorChannels = [];
    for (let n = 0; n < phnmr; n++) {
      phasorChannels.push({
        name: names[n],
        type: bytes[o] === 1 ? 'current' : 'voltage',
        typeCode: bytes[o],
        scaleFactor: (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3],
      });
      o += 4;
    }
    const analogChannels = [];
    for (let n = 0; n < annmr; n++) {
      analogChannels.push({
        name: names[phnmr + n],
        type: bytes[o],
        scaleFactor: readInt24(bytes, o + 1),
      });
      o += 4;
    }
    const digitalChannels = [];
    for (let n = 0; n < dgnmr; n++) {
      digitalChannels.push({
        names: names.slice(phnmr + annmr + 16 * n, phnmr + annmr + 16 * (n + 1)),
        normalMask: view.getUint16(o),
        validMask: view.getUint16(o + 2),
      });
      o += 4;
    }
    const fnom = view.getUint16(o); o += 2;
    const configCount = view.getUint16(o); o += 2;
    pmus.push({
      stationName,
      idCode,
      format: parseFormat(fmtWord),
      formatWord: fmtWord,
      phasorChannels,
      analogChannels,
      digitalChannels,
      nominalHz: fnom & 1 ? 50 : 60,
      configCount,
    });
  }
  need(2, 'DATA_RATE');
  const dataRate = view.getInt16(o); o += 2;
  return {
    ...header,
    timeQualityDecoded: decodeTimeQuality(header.timeQuality),
    config: { timeBase, dataRate, pmus },
    trailingBytes: end - o,
  };
}

// -------------------------------------------------------------------- STAT

/** STAT word of a data-frame PMU block. */
export function decodeStat(word) {
  checkInt(word, 0, 0xffff, 'stat');
  const dataError = (word >> 14) & 0x03;
  return {
    raw: word,
    dataError, // 0 good, 1 PMU error, 2 test mode, 3 error
    dataErrorName: ['good', 'pmu-error', 'test-mode', 'error'][dataError],
    pmuOutOfSync: Boolean(word & 0x2000),
    sortedByArrival: Boolean(word & 0x1000), // 0 = by timestamp
    triggerDetected: Boolean(word & 0x0800),
    configChanged: Boolean(word & 0x0400),
    dataModified: Boolean(word & 0x0200),
    timeQuality: (word >> 6) & 0x07,
    unlockedTime: (word >> 4) & 0x03, // 0 locked, 1 <10s, 2 <100s, 3 >100s
    triggerReason: word & 0x0f,
  };
}

// -------------------------------------------------------------------- data

function pmuBlockBytes(pmu) {
  const f = pmu.format;
  return (
    2 +
    pmu.phasorChannels.length * (f.phasorFloat ? 8 : 4) +
    (f.freqFloat ? 8 : 4) +
    pmu.analogChannels.length * (f.analogFloat ? 4 : 2) +
    pmu.digitalChannels.length * 2
  );
}

/** Expected total FRAMESIZE of a data frame for this config. */
export function dataFrameSize(config) {
  const cfg = normalizeConfig(config);
  return HEADER_BYTES + cfg.pmus.reduce((sum, p) => sum + pmuBlockBytes(p), 0) + CHK_BYTES;
}

export function encodeDataFrame(config, { idCode, soc = 0, fracsec = 0, timeQuality = 0, version = 1, pmus = [] } = {}) {
  const cfg = normalizeConfig(config);
  checkInt(fracsec, 0, cfg.timeBase - 1, 'fracsec');
  if (pmus.length !== cfg.pmus.length) {
    fail(`data frame needs ${cfg.pmus.length} PMU blocks, got ${pmus.length}`, 'BAD_INPUT');
  }
  const bodySize = cfg.pmus.reduce((sum, p) => sum + pmuBlockBytes(p), 0);
  const body = new Uint8Array(bodySize);
  const view = new DataView(body.buffer);
  let o = 0;
  cfg.pmus.forEach((pmu, i) => {
    const data = pmus[i] ?? {};
    const f = pmu.format;
    view.setUint16(o, checkInt(data.stat ?? 0, 0, 0xffff, 'stat')); o += 2;
    const phasors = data.phasors ?? [];
    if (phasors.length !== pmu.phasorChannels.length) {
      fail(`PMU ${i} needs ${pmu.phasorChannels.length} phasors, got ${phasors.length}`, 'BAD_INPUT');
    }
    phasors.forEach((ph, n) => {
      const scale = pmu.phasorChannels[n].scaleFactor * 1e-5;
      let magnitude, angle, real, imag;
      if (ph.magnitude !== undefined || ph.angle !== undefined) {
        magnitude = checkFinite(ph.magnitude ?? 0, 'phasor magnitude');
        angle = checkFinite(ph.angle ?? 0, 'phasor angle');
        real = magnitude * Math.cos(angle);
        imag = magnitude * Math.sin(angle);
      } else {
        real = checkFinite(ph.real ?? 0, 'phasor real');
        imag = checkFinite(ph.imag ?? 0, 'phasor imag');
        magnitude = Math.hypot(real, imag);
        angle = Math.atan2(imag, real);
      }
      if (f.phasorFloat) {
        view.setFloat32(o, f.phasorPolar ? magnitude : real);
        view.setFloat32(o + 4, f.phasorPolar ? angle : imag);
        o += 8;
      } else if (f.phasorPolar) {
        if (scale === 0) fail(`PMU ${i} phasor ${n} has PHUNIT scale 0`, 'BAD_SCALE');
        view.setUint16(o, clampInt(magnitude / scale, 0, 0xffff));
        view.setInt16(o + 2, clampInt(angle / 1e-4, -32768, 32767));
        o += 4;
      } else {
        if (scale === 0) fail(`PMU ${i} phasor ${n} has PHUNIT scale 0`, 'BAD_SCALE');
        view.setInt16(o, clampInt(real / scale, -32768, 32767));
        view.setInt16(o + 2, clampInt(imag / scale, -32768, 32767));
        o += 4;
      }
    });
    const freqHz = checkFinite(data.freqHz ?? pmu.nominalHz, 'freqHz');
    const dfreq = checkFinite(data.dfreq ?? 0, 'dfreq');
    if (f.freqFloat) {
      view.setFloat32(o, freqHz);
      view.setFloat32(o + 4, dfreq);
      o += 8;
    } else {
      view.setInt16(o, clampInt((freqHz - pmu.nominalHz) * 1000, -32768, 32767));
      view.setInt16(o + 2, clampInt(dfreq * 100, -32768, 32767));
      o += 4;
    }
    const analogs = data.analogs ?? [];
    if (analogs.length !== pmu.analogChannels.length) {
      fail(`PMU ${i} needs ${pmu.analogChannels.length} analogs, got ${analogs.length}`, 'BAD_INPUT');
    }
    analogs.forEach((value, n) => {
      checkFinite(value, 'analog value');
      if (f.analogFloat) {
        view.setFloat32(o, value);
        o += 4;
      } else {
        const scale = pmu.analogChannels[n].scaleFactor * 1e-5;
        if (scale === 0) fail(`PMU ${i} analog ${n} has ANUNIT scale 0`, 'BAD_SCALE');
        view.setInt16(o, clampInt(value / scale, -32768, 32767));
        o += 2;
      }
    });
    const digitals = data.digitals ?? [];
    if (digitals.length !== pmu.digitalChannels.length) {
      fail(`PMU ${i} needs ${pmu.digitalChannels.length} digital words, got ${digitals.length}`, 'BAD_INPUT');
    }
    for (const word of digitals) {
      view.setUint16(o, checkInt(word, 0, 0xffff, 'digital word'));
      o += 2;
    }
  });
  return encodeFrame({ type: 'data', version, idCode: idCode ?? cfg.pmus[0]?.idCode ?? 0, soc, fracsec, timeQuality, body });
}

export function decodeDataFrame(input, config) {
  const bytes = asBytes(input);
  const header = verifyFrame(bytes);
  if (header.type !== 'data') fail(`expected a DATA frame, got ${header.type}`, 'BAD_TYPE');
  const cfg = normalizeConfig(config);
  const expected = HEADER_BYTES + cfg.pmus.reduce((sum, p) => sum + pmuBlockBytes(p), 0) + CHK_BYTES;
  if (header.frameSize !== expected) {
    fail(`DATA FRAMESIZE ${header.frameSize} does not match config (${expected})`, 'SIZE_MISMATCH');
  }
  if (header.fracsec >= cfg.timeBase) {
    fail(`FRACSEC ${header.fracsec} is not below TIME_BASE ${cfg.timeBase}`, 'BAD_FRACSEC');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = HEADER_BYTES;
  const pmus = cfg.pmus.map((pmu) => {
    const f = pmu.format;
    const stat = view.getUint16(o); o += 2;
    const phasors = pmu.phasorChannels.map((channel) => {
      const scale = channel.scaleFactor * 1e-5;
      let real, imag, magnitude, angle;
      if (f.phasorFloat) {
        const a = view.getFloat32(o);
        const b = view.getFloat32(o + 4);
        o += 8;
        if (f.phasorPolar) { magnitude = a; angle = b; } else { real = a; imag = b; }
      } else if (f.phasorPolar) {
        magnitude = view.getUint16(o) * scale;
        angle = view.getInt16(o + 2) * 1e-4;
        o += 4;
      } else {
        real = view.getInt16(o) * scale;
        imag = view.getInt16(o + 2) * scale;
        o += 4;
      }
      if (magnitude === undefined) {
        magnitude = Math.hypot(real, imag);
        angle = Math.atan2(imag, real);
      } else {
        real = magnitude * Math.cos(angle);
        imag = magnitude * Math.sin(angle);
      }
      return { name: channel.name, type: channel.type, real, imag, magnitude, angle };
    });
    let freqHz, dfreq;
    if (f.freqFloat) {
      freqHz = view.getFloat32(o);
      dfreq = view.getFloat32(o + 4);
      o += 8;
    } else {
      freqHz = pmu.nominalHz + view.getInt16(o) / 1000;
      dfreq = view.getInt16(o + 2) / 100;
      o += 4;
    }
    const analogs = pmu.analogChannels.map((channel) => {
      let raw, value;
      if (f.analogFloat) {
        value = view.getFloat32(o);
        raw = value;
        o += 4;
      } else {
        raw = view.getInt16(o);
        value = raw * channel.scaleFactor * 1e-5;
        o += 2;
      }
      return { name: channel.name, type: channel.type, raw, value };
    });
    const digitals = pmu.digitalChannels.map((channel) => {
      const word = view.getUint16(o);
      o += 2;
      return {
        word,
        names: channel.names,
        normalMask: channel.normalMask,
        validMask: channel.validMask,
        abnormalBits: (word ^ channel.normalMask) & channel.validMask,
      };
    });
    return {
      stationName: pmu.stationName,
      idCode: pmu.idCode,
      stat,
      statDecoded: decodeStat(stat),
      phasors,
      freqHz,
      dfreq,
      analogs,
      digitals,
    };
  });
  return {
    ...header,
    timeQualityDecoded: decodeTimeQuality(header.timeQuality),
    timestampMs: timestampMs(header.soc, header.fracsec, cfg.timeBase),
    pmus,
  };
}

// ----------------------------------------------------------- header/command

export function encodeHeaderFrame({ idCode, soc = 0, fracsec = 0, timeQuality = 0, version = 1, text = '' } = {}) {
  const body = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x7f) fail('header frame text must be ASCII', 'NOT_ASCII');
    body[i] = c;
  }
  return encodeFrame({ type: 'header', version, idCode, soc, fracsec, timeQuality, body });
}

export function decodeHeaderFrame(input) {
  const bytes = asBytes(input);
  const header = verifyFrame(bytes);
  if (header.type !== 'header') fail(`expected a HEADER frame, got ${header.type}`, 'BAD_TYPE');
  let text = '';
  for (let i = HEADER_BYTES; i < header.frameSize - CHK_BYTES; i++) text += String.fromCharCode(bytes[i]);
  return { ...header, timeQualityDecoded: decodeTimeQuality(header.timeQuality), text };
}

export function encodeCommandFrame({ idCode, soc = 0, fracsec = 0, timeQuality = 0, version = 1, command, extra = new Uint8Array(0) } = {}) {
  checkInt(command, 0, 0xffff, 'command');
  const extraBytes = asBytes(extra, 'extra');
  const body = new Uint8Array(2 + extraBytes.length);
  new DataView(body.buffer).setUint16(0, command);
  body.set(extraBytes, 2);
  return encodeFrame({ type: 'command', version, idCode, soc, fracsec, timeQuality, body });
}

export function decodeCommandFrame(input) {
  const bytes = asBytes(input);
  const header = verifyFrame(bytes);
  if (header.type !== 'command') fail(`expected a COMMAND frame, got ${header.type}`, 'BAD_TYPE');
  if (header.frameSize < MIN_FRAME_BYTES + 2) fail('COMMAND frame has no CMD word', 'TRUNCATED');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const command = view.getUint16(HEADER_BYTES);
  return {
    ...header,
    timeQualityDecoded: decodeTimeQuality(header.timeQuality),
    command,
    commandName: COMMAND_NAMES[command] ?? 'unknown',
    extra: bytes.slice(HEADER_BYTES + 2, header.frameSize - CHK_BYTES),
  };
}

/**
 * Decode any frame. DATA frames need the config in force for their IDCODE;
 * without one they (and CONFIG-3 / unknown types) return the raw body.
 */
export function decodeFrame(input, config) {
  const bytes = asBytes(input);
  const header = verifyFrame(bytes);
  switch (header.type) {
    case 'config1':
    case 'config2':
      return decodeConfigFrame(bytes);
    case 'header':
      return decodeHeaderFrame(bytes);
    case 'command':
      return decodeCommandFrame(bytes);
    case 'data':
      if (config) return decodeDataFrame(bytes, config);
      break;
    default:
      break;
  }
  return {
    ...header,
    timeQualityDecoded: decodeTimeQuality(header.timeQuality),
    body: bytes.slice(HEADER_BYTES, header.frameSize - CHK_BYTES),
  };
}
