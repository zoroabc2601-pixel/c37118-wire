# Changelog

## 0.1.0

- Initial release: zero-dependency ESM codec for IEEE C37.118.2-2011.
- Encode/decode CONFIG-1/2, DATA (all 16 FORMAT combinations, multi-PMU),
  HEADER and COMMAND frames; CONFIG-3 and unknown types surface as raw bodies.
- CRC-16/CCITT-FALSE verification, STAT and FRACSEC time-quality decoding,
  engineering-unit scaling via PHUNIT/ANUNIT, saturation instead of wraparound.
- `FrameStreamDecoder` with SYNC resynchronization after garbage/CRC errors,
  and `SynchrophasorSession` tracking the config in force per IDCODE.
- Hand-written TypeScript declarations; no runtime dependencies.
