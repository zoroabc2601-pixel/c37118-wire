# c37118-wire

Zero-dependency JavaScript (ESM, Node >= 18, browser-safe) codec for
**IEEE C37.118.2-2011**, the synchrophasor data-transfer protocol that
streams time-stamped voltage/current phasors, frequency and ROCOF from
PMUs (phasor measurement units) to PDCs at 10–120 frames per second —
the backbone of wide-area grid monitoring.

C++ (Open-C37.118), Go, Python and C# all have C37.118 stacks;
JavaScript — where Node-RED flows, utility dashboards and gateway UIs
live — has had no small standalone codec to depend on. `c37118-wire`
fills that gap with no dependencies and hand-written TypeScript types.

This is a **sans-I/O codec**: it turns bytes into typed objects and
back, splits byte streams into frames, and tracks the configuration in
force per stream. Sockets (TCP/UDP 4712/4713), TLS, reconnection and
PDC time-alignment stay in your code, where they belong.

> Safety: synchrophasor streams describe real grid equipment, and
> command frames can start/stop a PMU's data transmission. Only connect
> to devices you own or are authorized to operate, and rehearse against
> a simulator or recorded capture first. C37.118 itself has no
> authentication — treat the network path as the security boundary.

## Install

```sh
npm install c37118-wire
```

## Usage

### Receiving: session that tracks CONFIG frames

DATA frames are meaningless without the CONFIG-1/2 that declares the
channel layout, so the session remembers it per IDCODE:

```js
import { SynchrophasorSession, encodeCommandFrame, Command } from 'c37118-wire';

const session = new SynchrophasorSession();
socket.write(encodeCommandFrame({ idCode: 7, command: Command.SEND_CONFIG2 }));
socket.write(encodeCommandFrame({ idCode: 7, command: Command.TURN_ON_DATA }));

socket.on('data', (chunk) => {
  for (const event of session.push(chunk)) {
    if (event.kind === 'data') {
      for (const pmu of event.pmus) {
        console.log(event.timestampMs, pmu.stationName, pmu.freqHz,
          pmu.phasors.map((p) => `${p.name}=${p.magnitude.toFixed(1)}∠${p.angle.toFixed(3)}`));
      }
    } else if (event.kind === 'config') {
      console.log('config', event.config.dataRate, 'fps');
    }
  }
});
```

Garbage bytes and CRC-corrupt frames are skipped with resynchronization
on the next `0xAA` SYNC; `session.stats` counts frames, skipped bytes
and CRC errors. A DATA frame that arrives before its config is reported
as `{ kind: 'raw', awaitingConfig: true }` instead of throwing.

### Encoding (PMU simulator / test fixture)

```js
import { encodeConfigFrame, encodeDataFrame } from 'c37118-wire';

const config = {
  timeBase: 1_000_000,          // FRACSEC resolution: microseconds
  dataRate: 50,                 // frames/second (negative = seconds/frame)
  pmus: [{
    stationName: 'PMU1', idCode: 7, nominalHz: 50,
    format: { phasorFloat: true, analogFloat: true, freqFloat: true },
    phasorChannels: [{ name: 'VA', type: 'voltage' }],
    analogChannels: [{ name: 'P', type: 1 }],
    digitalChannels: [{ names: ['BRK'], validMask: 0x0001 }],
  }],
};

socket.write(encodeConfigFrame(config, { idCode: 7 }));
socket.write(encodeDataFrame(config, {
  idCode: 7, soc: 1700000000, fracsec: 500000,
  pmus: [{ phasors: [{ real: 230, imag: 0 }], freqHz: 50.02, dfreq: 0.1,
           analogs: [123.5], digitals: [0x0001] }],
}));
```

### One-shot decode

```js
import { decodeFrame, decodeDataFrame } from 'c37118-wire';

const { config } = decodeFrame(configFrameBytes);
const data = decodeDataFrame(dataFrameBytes, config);
data.pmus[0].statDecoded; // { dataErrorName: 'good', pmuOutOfSync: false, ... }
```

## What's covered

- **Frames**: DATA, HEADER, CONFIG-1, CONFIG-2, COMMAND encode/decode;
  CONFIG-3 and unknown types surface with their raw body (never silently
  mis-decoded). Common header, FRACSEC time-quality/leap-second flags,
  CRC-16/CCITT-FALSE (`CHK`) verification on every decode.
- **All 16 FORMAT combinations**: polar/rectangular × integer/float
  phasors, integer/float analogs, integer/float FREQ+DFREQ — multi-PMU
  data frames included.
- **Engineering units**: integer phasors scaled by PHUNIT
  (`scaleFactor × 1e-5` V/A per count, polar angle in 1e-4 rad),
  integer FREQ as mHz deviation from FNOM, DFREQ in 0.01 Hz/s.
  Encoding saturates at the integer limits instead of wrapping.
- **Strict validation**: FRAMESIZE must match the config exactly,
  FRACSEC must be below TIME_BASE, hostile channel counts in a CONFIG
  frame cannot overrun the buffer. Errors are `C37118Error` with a
  machine-readable `code` (`CRC_MISMATCH`, `TRUNCATED`, `SIZE_MISMATCH`, …).
- **Stream splitting**: `FrameStreamDecoder` resynchronizes after
  garbage or CRC failure, recovering even a valid frame whose SYNC lies
  inside corrupt bytes. Set `maxFrameSize` to your largest expected
  frame so a bogus FRAMESIZE is rejected immediately instead of awaited.

## Notes and limits

- **ANUNIT scaling is user-defined** in the standard (signed 24-bit).
  Integer analogs are decoded as `raw × scaleFactor × 1e-5`, mirroring
  PHUNIT; both `raw` and `value` are returned so you can apply a
  vendor-specific convention if yours differs.
- **CONFIG-3** (2011, variable-length names, PMU GUID, group delay) is
  recognized and returned raw, not decoded — CONFIG-2 remains what
  deployed PMUs overwhelmingly send. Asking a PMU for CONFIG-2 works
  via `Command.SEND_CONFIG2`.
- No transport, no PDC alignment/aggregation, no IEC 61850-90-5
  (the sampled-value sibling protocol), no authentication — C37.118.2
  defines none.
- Timestamps: `timestampMs` is a float epoch-ms value; SOC/FRACSEC are
  also returned verbatim for exact arithmetic.

## Development

```sh
npm test   # node --test, no dependencies to install
```

## License

MIT
