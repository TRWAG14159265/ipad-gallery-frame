/**
 * Zero-dependency JPEG EXIF parser.
 * Extracts Orientation, DateTimeOriginal / DateTime, and GPS latitude/longitude.
 */

const TAG_ORIENTATION = 0x0112;
const TAG_DATETIME = 0x0132;
const TAG_EXIF_IFD = 0x8769;
const TAG_GPS_IFD = 0x8825;

const TAG_DATETIME_ORIGINAL = 0x9003;
const TAG_DATETIME_DIGITIZED = 0x9004;

const TAG_GPS_LAT_REF = 0x0001;
const TAG_GPS_LAT = 0x0002;
const TAG_GPS_LON_REF = 0x0003;
const TAG_GPS_LON = 0x0004;

function readAscii(view, offset, length) {
  let out = '';
  const max = Math.min(view.byteLength, offset + length);
  for (let i = offset; i < max; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readRationals(view, offset, count, littleEndian, signed = false) {
  const values = [];
  for (let i = 0; i < count; i++) {
    const pos = offset + i * 8;
    if (pos + 8 > view.byteLength) return null;
    const num = signed
      ? view.getInt32(pos, littleEndian)
      : view.getUint32(pos, littleEndian);
    const den = signed
      ? view.getInt32(pos + 4, littleEndian)
      : view.getUint32(pos + 4, littleEndian);
    values.push(den === 0 ? 0 : num / den);
  }
  return values;
}

function dmsToDecimal(dms, ref) {
  if (!dms || dms.length < 3) return null;
  let val = dms[0] + dms[1] / 60 + dms[2] / 3600;
  if (!Number.isFinite(val)) return null;
  if (ref === 'S' || ref === 'W') val = -val;
  if (Math.abs(val) < 1e-6) return null;
  return val;
}

function parseIfdEntries(view, tiffStart, ifdOffset, littleEndian) {
  const entries = new Map();
  const base = tiffStart + ifdOffset;
  if (base + 2 > view.byteLength) return entries;

  const count = view.getUint16(base, littleEndian);
  for (let i = 0; i < count; i++) {
    const entryOffset = base + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;

    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const numValues = view.getUint32(entryOffset + 4, littleEndian);
    const valueOffsetField = entryOffset + 8;

    const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
    const unitSize = typeSizes[type] || 1;
    const totalBytes = unitSize * numValues;
    const dataOffset =
      totalBytes <= 4
        ? valueOffsetField
        : tiffStart + view.getUint32(valueOffsetField, littleEndian);

    if (dataOffset < 0 || dataOffset + totalBytes > view.byteLength) continue;

    if (type === 2) {
      entries.set(tag, readAscii(view, dataOffset, numValues));
    } else if (type === 3 && numValues === 1) {
      entries.set(tag, view.getUint16(dataOffset, littleEndian));
    } else if (type === 4 && numValues === 1) {
      entries.set(tag, view.getUint32(dataOffset, littleEndian));
    } else if (type === 5) {
      entries.set(tag, readRationals(view, dataOffset, numValues, littleEndian, false));
    } else if (type === 10) {
      entries.set(tag, readRationals(view, dataOffset, numValues, littleEndian, true));
    }
  }
  return entries;
}

export function parseExifDateString(str) {
  if (!str || typeof str !== 'string') return null;
  // Format: "YYYY:MM:DD HH:MM:SS" or "YYYY-MM-DD HH:MM:SS"
  const m = str.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const hh = m[4] || '12';
  const mm = m[5] || '00';
  const ss = m[6] || '00';
  const iso = `${m[1]}-${m[2]}-${m[3]}T${hh}:${mm}:${ss}`;
  return {
    iso,
    year: m[1],
    month: m[2],
    day: m[3]
  };
}

export function parseExifFromBuffer(arrayBuffer) {
  const result = {
    orientation: 1,
    takenAt: null,
    gps: null
  };

  if (!arrayBuffer || arrayBuffer.byteLength < 12) return result;
  const view = new DataView(arrayBuffer);

  // Verify JPEG SOI marker (0xFFD8)
  if (view.getUint16(0, false) !== 0xffd8) {
    return result;
  }

  let offset = 2;
  const maxOffset = Math.min(view.byteLength, 256 * 1024); // EXIF lives near start

  while (offset + 4 <= maxOffset) {
    if (view.getUint8(offset) !== 0xff) {
      offset++;
      continue;
    }
    const marker = view.getUint8(offset + 1);
    // SOS (0xDA) or EOI (0xD9) means image data started
    if (marker === 0xda || marker === 0xd9) break;
    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    const segLength = view.getUint16(offset + 2, false);
    if (segLength < 2 || offset + 2 + segLength > view.byteLength) break;

    if (marker === 0xe1) {
      // Check "Exif\0\0"
      const header = readAscii(view, offset + 4, 6);
      if (header === 'Exif') {
        const tiffStart = offset + 10;
        if (tiffStart + 8 <= view.byteLength) {
          const endianMark = view.getUint16(tiffStart, false);
          const littleEndian = endianMark === 0x4949;
          if (littleEndian || endianMark === 0x4d4d) {
            const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
            const ifd0 = parseIfdEntries(view, tiffStart, firstIfdOffset, littleEndian);

            if (ifd0.has(TAG_ORIENTATION)) {
              result.orientation = ifd0.get(TAG_ORIENTATION);
            }

            let rawDate = ifd0.get(TAG_DATETIME) || null;

            if (ifd0.has(TAG_EXIF_IFD)) {
              const exifIfd = parseIfdEntries(
                view,
                tiffStart,
                ifd0.get(TAG_EXIF_IFD),
                littleEndian
              );
              rawDate =
                exifIfd.get(TAG_DATETIME_ORIGINAL) ||
                exifIfd.get(TAG_DATETIME_DIGITIZED) ||
                rawDate;
            }

            const parsedDate = parseExifDateString(rawDate);
            if (parsedDate) {
              result.takenAt = parsedDate.iso;
            }

            if (ifd0.has(TAG_GPS_IFD)) {
              const gpsIfd = parseIfdEntries(
                view,
                tiffStart,
                ifd0.get(TAG_GPS_IFD),
                littleEndian
              );
              const lat = dmsToDecimal(
                gpsIfd.get(TAG_GPS_LAT),
                gpsIfd.get(TAG_GPS_LAT_REF)
              );
              const lon = dmsToDecimal(
                gpsIfd.get(TAG_GPS_LON),
                gpsIfd.get(TAG_GPS_LON_REF)
              );
              if (lat !== null && lon !== null) {
                result.gps = { lat, lon };
              }
            }
          }
        }
        break;
      }
    }

    offset += 2 + segLength;
  }

  return result;
}

export async function parseExifFromBlob(blob) {
  try {
    // Only need the first 256 KB to find EXIF APP1 header
    const slice = blob.slice(0, Math.min(blob.size, 256 * 1024));
    const buf = await slice.arrayBuffer();
    return parseExifFromBuffer(buf);
  } catch {
    return { orientation: 1, takenAt: null, gps: null };
  }
}
