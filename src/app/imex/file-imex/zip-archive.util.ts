export interface ZipEntryInput {
  path: string;
  data: Uint8Array;
  compress?: boolean;
}

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const CRC32_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

export const isZipBuffer = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 &&
  bytes[0] === 0x50 &&
  bytes[1] === 0x4b &&
  (bytes[2] === 0x03 || bytes[2] === 0x05);

const streamTransform = async (
  input: Uint8Array,
  transform: CompressionStream | DecompressionStream,
): Promise<Uint8Array> => {
  const writer = transform.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  void writer.write(copy);
  void writer.close();

  const reader = transform.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
};

const tryDeflateRaw = async (
  raw: Uint8Array,
): Promise<{ method: number; payload: Uint8Array }> => {
  if (raw.byteLength < 64 || typeof CompressionStream !== 'function') {
    return { method: METHOD_STORE, payload: raw };
  }
  try {
    const compressed = await streamTransform(raw, new CompressionStream('deflate-raw'));
    if (compressed.byteLength < raw.byteLength) {
      return { method: METHOD_DEFLATE, payload: compressed };
    }
  } catch {
    // Fall back to STORE when deflate-raw is unavailable
  }
  return { method: METHOD_STORE, payload: raw };
};

const inflateRaw = async (compressed: Uint8Array): Promise<Uint8Array> => {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream is not supported in this environment');
  }
  return streamTransform(compressed, new DecompressionStream('deflate-raw'));
};

const toDosTimeAndDate = (date: Date): { dosTime: number; dosDate: number } => {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  return { dosTime, dosDate };
};

export const createZipBlob = async (entries: readonly ZipEntryInput[]): Promise<Blob> => {
  const { dosTime, dosDate } = toDosTimeAndDate(new Date());
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    const cleanPath = entry.path.replace(/^\/+/, '');
    const nameBytes = textEncoder.encode(cleanPath);
    const raw = entry.data;
    const checksum = crc32(raw);
    const { method, payload } =
      entry.compress === false
        ? { method: METHOD_STORE, payload: raw }
        : await tryDeflateRaw(raw);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, LOCAL_FILE_HEADER_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, UTF8_FLAG, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, raw.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, payload);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, CENTRAL_DIR_HEADER_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, UTF8_FLAG, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, raw.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    centralSize += centralHeader.byteLength;
    offset += localHeader.byteLength + payload.byteLength;
  }

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blobParts: ArrayBuffer[] = [...localParts, ...centralParts, eocd].map((u8) => {
    const ab = new ArrayBuffer(u8.byteLength);
    new Uint8Array(ab).set(u8);
    return ab;
  });
  return new Blob(blobParts, { type: 'application/zip' });
};

export const readZipEntries = async (
  buffer: ArrayBuffer,
): Promise<Map<string, Uint8Array>> => {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: central directory not found');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const result = new Map<string, Uint8Array>();

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) {
      throw new Error('Invalid ZIP archive: corrupt central directory entry');
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    const fileName = textDecoder.decode(
      bytes.subarray(cursor + 46, cursor + 46 + nameLen),
    );
    cursor += 46 + nameLen + extraLen + commentLen;

    if (fileName.endsWith('/')) {
      continue;
    }

    if (view.getUint32(localOffset, true) !== LOCAL_FILE_HEADER_SIG) {
      throw new Error(`Invalid ZIP archive: corrupt entry header for ${fileName}`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const payload = bytes.subarray(dataStart, dataStart + compressedSize);

    let unpacked: Uint8Array;
    if (method === METHOD_STORE) {
      unpacked = new Uint8Array(payload);
    } else if (method === METHOD_DEFLATE) {
      unpacked = await inflateRaw(payload);
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for ${fileName}`);
    }

    if (expectedCrc !== 0 && crc32(unpacked) !== expectedCrc) {
      throw new Error(`Corrupt ZIP entry (CRC mismatch): ${fileName}`);
    }
    result.set(fileName, unpacked);
  }

  return result;
};
