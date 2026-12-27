const crcTable = new Uint32Array(256).map((_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

// The bridge terminates this worker on abort, even during a chunk read.
export default async function zipCrc(chunk: Blob, crc: number): Promise<number> {
  const bytes = new Uint8Array(await chunk.arrayBuffer());
  for (let i = 0; i < bytes.length; i++)
    crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return crc;
}
