/**
 * CRC-16/CCITT-FALSE as used for the C37.118 CHK word:
 * polynomial 0x1021, initial value 0xFFFF, no input/output reflection,
 * no final XOR. Check value: crc16Ccitt(ascii "123456789") === 0x29B1.
 */
const TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    table[i] = crc;
  }
  return table;
})();

export function crc16Ccitt(bytes, init = 0xffff) {
  let crc = init & 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = ((crc << 8) ^ TABLE[((crc >> 8) ^ bytes[i]) & 0xff]) & 0xffff;
  }
  return crc;
}
