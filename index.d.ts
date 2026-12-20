export class C37118Error extends Error {
  code: string;
  constructor(message: string, code?: string);
}

export function crc16Ccitt(bytes: Uint8Array, init?: number): number;

export const FrameType: Readonly<{ DATA: 0; HEADER: 1; CONFIG1: 2; CONFIG2: 3; COMMAND: 4; CONFIG3: 5 }>;
export const FRAME_TYPE_NAMES: Readonly<Record<number, string>>;
export const Command: Readonly<{
  TURN_OFF_DATA: 1; TURN_ON_DATA: 2; SEND_HEADER: 3;
  SEND_CONFIG1: 4; SEND_CONFIG2: 5; SEND_CONFIG3: 6;
}>;
export const COMMAND_NAMES: Readonly<Record<number, string>>;
export const MIN_FRAME_BYTES: number;

export type FrameTypeName = 'data' | 'header' | 'config1' | 'config2' | 'command' | 'config3' | 'unknown';

export interface FrameHeader {
  type: FrameTypeName;
  typeCode: number;
  version: number;
  reservedBit: number;
  frameSize: number;
  idCode: number;
  soc: number;
  timeQuality: number;
  fracsec: number;
}

export interface TimeQuality {
  raw: number;
  leapSecondDirection: 'add' | 'delete';
  leapSecondPending: boolean;
  leapSecondOccurred: boolean;
  qualityCode: number;
}

export interface Format {
  phasorPolar: boolean;
  phasorFloat: boolean;
  analogFloat: boolean;
  freqFloat: boolean;
}

export interface PhasorChannel {
  name: string;
  type: 'voltage' | 'current';
  typeCode?: number;
  scaleFactor: number;
}
export interface AnalogChannel { name: string; type: number; scaleFactor: number }
export interface DigitalChannel { names: string[]; normalMask: number; validMask: number }

export interface PmuConfig {
  stationName: string;
  idCode: number;
  format: Format;
  formatWord: number;
  phasorChannels: PhasorChannel[];
  analogChannels: AnalogChannel[];
  digitalChannels: DigitalChannel[];
  nominalHz: 50 | 60;
  configCount: number;
}

export interface PmuConfigInput {
  stationName?: string;
  idCode?: number;
  format?: Partial<Format> | number;
  formatWord?: number;
  phasorChannels?: Array<{ name?: string; type?: 'voltage' | 'current' | 0 | 1; scaleFactor?: number }>;
  analogChannels?: Array<{ name?: string; type?: number; scaleFactor?: number }>;
  digitalChannels?: Array<{ names?: string[]; normalMask?: number; validMask?: number }>;
  nominalHz?: 50 | 60;
  configCount?: number;
}

export interface Config { timeBase: number; dataRate: number; pmus: PmuConfig[] }
export interface ConfigInput { timeBase?: number; dataRate?: number; pmus?: PmuConfigInput[] }

export interface FrameOptions {
  idCode?: number;
  soc?: number;
  fracsec?: number;
  timeQuality?: number;
  version?: number;
}

export interface DecodedConfigFrame extends FrameHeader {
  timeQualityDecoded: TimeQuality;
  config: Config;
  trailingBytes: number;
}

export interface Stat {
  raw: number;
  dataError: number;
  dataErrorName: 'good' | 'pmu-error' | 'test-mode' | 'error';
  pmuOutOfSync: boolean;
  sortedByArrival: boolean;
  triggerDetected: boolean;
  configChanged: boolean;
  dataModified: boolean;
  timeQuality: number;
  unlockedTime: number;
  triggerReason: number;
}

export interface Phasor {
  name: string;
  type: 'voltage' | 'current';
  real: number;
  imag: number;
  magnitude: number;
  angle: number;
}

export interface PmuData {
  stationName: string;
  idCode: number;
  stat: number;
  statDecoded: Stat;
  phasors: Phasor[];
  freqHz: number;
  dfreq: number;
  analogs: Array<{ name: string; type: number; raw: number; value: number }>;
  digitals: Array<{
    word: number; names: string[]; normalMask: number; validMask: number; abnormalBits: number;
  }>;
}

export interface DecodedDataFrame extends FrameHeader {
  timeQualityDecoded: TimeQuality;
  timestampMs: number;
  pmus: PmuData[];
}

export interface PmuDataInput {
  stat?: number;
  phasors?: Array<{ real?: number; imag?: number; magnitude?: number; angle?: number }>;
  freqHz?: number;
  dfreq?: number;
  analogs?: number[];
  digitals?: number[];
}

export function decodeHeader(input: Uint8Array | ArrayBuffer | number[]): FrameHeader;
export function verifyFrame(input: Uint8Array | ArrayBuffer | number[]): FrameHeader;
export function encodeFrame(options: FrameOptions & {
  type?: string; typeCode?: number; body?: Uint8Array | number[];
}): Uint8Array;
export function decodeTimeQuality(byte: number): TimeQuality;
export function timestampMs(soc: number, fracsec: number, timeBase: number): number;
export function parseFormat(word: number): Format;
export function formatWord(format?: Partial<Format> | number): number;
export function normalizeConfig(config: ConfigInput): Config;
export function encodeConfigFrame(
  config: ConfigInput,
  options?: FrameOptions & { type?: 'config1' | 'config2' },
): Uint8Array;
export function decodeConfigFrame(input: Uint8Array | ArrayBuffer | number[]): DecodedConfigFrame;
export function decodeStat(word: number): Stat;
export function dataFrameSize(config: ConfigInput): number;
export function encodeDataFrame(
  config: ConfigInput,
  options?: FrameOptions & { pmus?: PmuDataInput[] },
): Uint8Array;
export function decodeDataFrame(
  input: Uint8Array | ArrayBuffer | number[],
  config: ConfigInput,
): DecodedDataFrame;
export function encodeHeaderFrame(options?: FrameOptions & { text?: string }): Uint8Array;
export function decodeHeaderFrame(
  input: Uint8Array | ArrayBuffer | number[],
): FrameHeader & { timeQualityDecoded: TimeQuality; text: string };
export function encodeCommandFrame(
  options: FrameOptions & { command: number; extra?: Uint8Array | number[] },
): Uint8Array;
export function decodeCommandFrame(
  input: Uint8Array | ArrayBuffer | number[],
): FrameHeader & { timeQualityDecoded: TimeQuality; command: number; commandName: string; extra: Uint8Array };
export function decodeFrame(
  input: Uint8Array | ArrayBuffer | number[],
  config?: ConfigInput,
): any;

export class FrameStreamDecoder {
  constructor(options?: { maxFrameSize?: number; verifyCrc?: boolean });
  stats: { frames: number; skippedBytes: number; crcErrors: number; badFrameSizes: number };
  readonly pendingBytes: number;
  push(chunk: Uint8Array | number[]): Uint8Array[];
  reset(): void;
}

export type SessionEvent =
  | ({ kind: 'config' } & DecodedConfigFrame)
  | ({ kind: 'data' } & DecodedDataFrame)
  | ({ kind: 'header' } & ReturnType<typeof decodeHeaderFrame>)
  | ({ kind: 'command' } & ReturnType<typeof decodeCommandFrame>)
  | { kind: 'raw'; awaitingConfig?: boolean; body: Uint8Array } & FrameHeader;

export class SynchrophasorSession {
  constructor(options?: { maxFrameSize?: number; verifyCrc?: boolean });
  readonly stats: FrameStreamDecoder['stats'];
  configFor(idCode: number): Config | undefined;
  push(chunk: Uint8Array | number[]): SessionEvent[];
}
