/**
 * Zero-dependency lightweight ZIP reader for offline photo packs.
 * Supports ZIP_STORED (method 0, instant & zero-CPU) and
 * DEFLATE (method 8, via native DecompressionStream('deflate-raw')).
 */

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const utf8Decoder = new TextDecoder('utf-8');

async function inflateRaw(compressedBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('此瀏覽器不支援壓縮格式解壓，請使用本專案打包工具產生的 ZIP 檔。');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(compressedBytes);
  writer.close();

  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

export class ZipReader {
  constructor(fileOrBlob) {
    this.blob = fileOrBlob;
    this.entries = [];
  }

  async open() {
    const size = this.blob.size;
    if (size < 22) {
      throw new Error('無效的 ZIP 檔案（檔案過小）。');
    }

    // Read tail (up to 65557 bytes) to locate End of Central Directory (EOCD)
    const tailLen = Math.min(size, 65557);
    const tailStart = size - tailLen;
    const tailBuf = await this.blob.slice(tailStart, size).arrayBuffer();
    const tailView = new DataView(tailBuf);

    let eocdOffset = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tailView.getUint32(i, true) === EOCD_SIG) {
        eocdOffset = i;
        break;
      }
    }

    if (eocdOffset === -1) {
      throw new Error('找不到 ZIP 目錄標記，請確認檔案完整且非加密壓縮檔。');
    }

    const totalEntries = tailView.getUint16(eocdOffset + 10, true);
    const cdSize = tailView.getUint32(eocdOffset + 12, true);
    const cdOffset = tailView.getUint32(eocdOffset + 16, true);

    if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      throw new Error('不支援 ZIP64 超大壓縮檔（超過 4GB），請分成多個相片包匯入。');
    }

    const cdBuf = await this.blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
    const cdView = new DataView(cdBuf);
    const cdBytes = new Uint8Array(cdBuf);

    const entries = [];
    let pos = 0;
    for (let i = 0; i < totalEntries && pos + 46 <= cdBytes.byteLength; i++) {
      if (cdView.getUint32(pos, true) !== CD_SIG) break;

      const method = cdView.getUint16(pos + 10, true);
      const compSize = cdView.getUint32(pos + 20, true);
      const uncompSize = cdView.getUint32(pos + 24, true);
      const nameLen = cdView.getUint16(pos + 28, true);
      const extraLen = cdView.getUint16(pos + 30, true);
      const commentLen = cdView.getUint16(pos + 32, true);
      const localHeaderOffset = cdView.getUint32(pos + 42, true);

      const nameBytes = cdBytes.subarray(pos + 46, pos + 46 + nameLen);
      const name = utf8Decoder.decode(nameBytes).replace(/\\/g, '/');

      if (!name.endsWith('/') && !name.startsWith('__MACOSX/')) {
        entries.push({
          name,
          method,
          compSize,
          uncompSize,
          localHeaderOffset
        });
      }

      pos += 46 + nameLen + extraLen + commentLen;
    }

    this.entries = entries;
    return entries;
  }

  async readEntryBytes(entry) {
    // Read local file header (30 bytes) to get exact data start
    const hdrBuf = await this.blob
      .slice(entry.localHeaderOffset, entry.localHeaderOffset + 30)
      .arrayBuffer();
    const hdrView = new DataView(hdrBuf);
    if (hdrView.getUint32(0, true) !== LOCAL_SIG) {
      throw new Error(`ZIP 檔案項目損毀：${entry.name}`);
    }

    const nameLen = hdrView.getUint16(26, true);
    const extraLen = hdrView.getUint16(28, true);
    const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
    const rawBuf = await this.blob
      .slice(dataStart, dataStart + entry.compSize)
      .arrayBuffer();
    const rawBytes = new Uint8Array(rawBuf);

    if (entry.method === 0) {
      return rawBytes;
    }
    if (entry.method === 8) {
      return await inflateRaw(rawBytes);
    }
    throw new Error(`不支援的 ZIP 壓縮方式 (${entry.method})：${entry.name}`);
  }

  async readEntryText(entry) {
    const bytes = await this.readEntryBytes(entry);
    return utf8Decoder.decode(bytes);
  }

  async readEntryBlob(entry, mimeType = 'application/octet-stream') {
    const bytes = await this.readEntryBytes(entry);
    return new Blob([bytes], { type: mimeType });
  }
}
