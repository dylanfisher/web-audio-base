/** @role CRC-32/ISO-HDLC over bytes: the one checksum this build computes, for any container. */

/**
 * One byte's worth of the CRC-32 polynomial, built once at module load. A bit-at-a-time loop does
 * eight shifts per byte, and a container holding audio pays that for every byte of it.
 */
const CRC32_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let byte = 0; byte < 256; byte++) {
    let crc = byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    table[byte] = crc;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  // Indexed rather than `for…of`: iterating a Uint8Array through its iterator measured three
  // times slower than this loop.
  for (let index = 0; index < bytes.length; index++) {
    crc = (CRC32_TABLE[(crc ^ (bytes[index] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
