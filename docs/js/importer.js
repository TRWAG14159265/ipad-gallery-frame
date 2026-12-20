/**
 * Dual-mode photo importer:
 * 1. Direct iPad photo selection (resize on Canvas + EXIF + optional zh-TW reverse geocode)
 * 2. Offline ZIP photo pack import (supports Windows pack_photos.py manifest.json OR raw photo ZIPs)
 * 3. Curated offline demo gallery generator for instant preview
 */

import { savePhoto } from './db.js';
import { parseExifFromBlob, parseExifDateString } from './exif.js';
import { ZipReader } from './zip-reader.js';
import { hasSimplifiedChinese } from './simp-chars.js';

const MAX_DISPLAY_DIM = 2224; // Native long-edge resolution of iPad Air 3
const MAX_THUMB_DIM = 360;
const JPEG_QUALITY = 0.88;
const THUMB_QUALITY = 0.78;

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i;

const geocodeCache = new Map();

function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `p_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function formatDateLabel(takenAtIso, precision = 'ym') {
  if (!takenAtIso || typeof takenAtIso !== 'string') return '';
  const m = takenAtIso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return takenAtIso;
  if (precision === 'ymd') {
    return `${m[1]}.${m[2]}.${m[3]}`;
  }
  return `${m[1]}.${m[2]}`;
}

function guessMimeFromName(name) {
  const lower = (name || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.heic')) return 'image/heic';
  if (lower.endsWith('.heif')) return 'image/heif';
  return 'image/jpeg';
}

function pickCleanVariant(raw, allowLocalShinjitai = false) {
  if (!raw || typeof raw !== 'string') return '';
  const parts = raw
    .split(/\s*[;；]\s*|\s+\/\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  if (allowLocalShinjitai) return parts[0];
  for (const p of parts) {
    if (!hasSimplifiedChinese(p)) return p;
  }
  return '';
}

function extractAddressParts(addr, allowLocalShinjitai = false) {
  if (!addr) return { cc: '', part1: '', part2: '' };
  const cc = (addr.country_code || '').toLowerCase();

  if (cc === 'tw') {
    let county = pickCleanVariant(
      addr.county || addr.city || addr.state || '',
      allowLocalShinjitai
    ).replace(/^臺/, '台');

    const subCandidates = [
      addr.city_district,
      addr.suburb,
      addr.town,
      addr.borough,
      addr.district,
      addr.county ? addr.city : null,
      addr.village
    ];
    let sub = '';
    for (const cand of subCandidates) {
      const cleaned = pickCleanVariant(cand, allowLocalShinjitai);
      if (cleaned && cleaned !== county) {
        sub = cleaned.replace(/^臺/, '台');
        break;
      }
    }

    if (county && sub) {
      const shortCounty = county.replace(/[縣市]$/, '') || county;
      return { cc, part1: shortCounty, part2: sub };
    }
    return { cc, part1: county, part2: '' };
  }

  const country = pickCleanVariant(addr.country || '', allowLocalShinjitai);
  const placeCandidates = [
    addr.city,
    addr.town,
    addr.municipality,
    addr.county,
    addr.state,
    addr.village
  ];
  let place = '';
  for (const cand of placeCandidates) {
    const cleaned = pickCleanVariant(cand, allowLocalShinjitai);
    if (cleaned && cleaned !== country) {
      place = cleaned;
      break;
    }
  }
  return { cc, part1: country, part2: place };
}

async function queryNominatim(lat, lon, lang) {
  const langParam = lang ? `&accept-language=${encodeURIComponent(lang)}` : '';
  const url =
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2` +
    `&lat=${encodeURIComponent(lat.toFixed(5))}` +
    `&lon=${encodeURIComponent(lon.toFixed(5))}` +
    `&zoom=14&addressdetails=1${langParam}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const TAIWAN_PART_MAP = {
  '意大利': '義大利',
  '澳大利亞': '澳洲',
  '新西蘭': '紐西蘭',
  '大韓民國': '韓國',
  '美利堅合眾國': '美國',
  '法蘭西共和國': '法國',
  '德意志聯邦共和國': '德國',
  '瑞士聯邦': '瑞士',
  '西班牙王國': '西班牙',
  '荷蘭王國': '荷蘭',
  'Civitas Vaticana - Città del Vaticano': '梵蒂岡',
  'Città del Vaticano': '梵蒂岡',
  'Vatican City': '梵蒂岡',
  'Roma Capitale': '羅馬',
  'Roma': '羅馬',
  'Firenze': '佛羅倫斯',
  'Pisa': '比薩',
  'Verona': '維洛納',
  'Toscana': '托斯卡納',
  'Venezia': '威尼斯',
  'Milano': '米蘭',
  '布里斯班': '布里斯本',
  '悉尼': '雪梨',
  'Gold Coast': '黃金海岸',
  'Queensland': '昆士蘭',
  'Los Angeles County': '洛杉磯',
  'Monterey County': '蒙特瑞',
  '蒙特雷': '蒙特瑞',
  'Napa County': '納帕',
  '餘市町': '余市町'
};

function normalizeTaiwanLabel(label) {
  if (!label) return '';
  if (TAIWAN_PART_MAP[label]) return TAIWAN_PART_MAP[label];
  const parts = label
    .split(' · ')
    .map((p) => p.trim())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    const mapped = TAIWAN_PART_MAP[p] || p;
    if (mapped && !out.includes(mapped)) out.push(mapped);
  }
  return out.join(' · ');
}

export async function reverseGeocodeZhTw(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return '';

  // ~1 km cache bucket so photos from the same spot only query once
  const key = `v2:${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (geocodeCache.has(key)) {
    return geocodeCache.get(key);
  }

  try {
    const twData = await queryNominatim(lat, lon, 'zh-TW');
    let { cc, part1, part2 } = extractAddressParts(twData && twData.address, false);
    await delay(1050);

    const needFallback = (cc === 'tw' && !part1) || (cc !== 'tw' && (!part1 || !part2));
    if (needFallback) {
      const localLang = cc === 'cn' || cc === 'sg' ? 'en' : '';
      const allowShinjitai = cc === 'jp';
      const fbData = await queryNominatim(lat, lon, localLang);
      const fb = extractAddressParts(fbData && fbData.address, allowShinjitai);
      await delay(1050);
      part1 = part1 || fb.part1;
      part2 = part2 || fb.part2;

      if ((!part1 || (cc !== 'tw' && !part2)) && localLang !== 'en') {
        const enData = await queryNominatim(lat, lon, 'en');
        const en = extractAddressParts(enData && enData.address, false);
        await delay(1050);
        part1 = part1 || en.part1;
        part2 = part2 || en.part2;
      }
    }

    const rawLabel =
      part1 && part2 && part1 !== part2 ? `${part1} · ${part2}` : part1 || part2 || '';
    const label = normalizeTaiwanLabel(rawLabel);
    geocodeCache.set(key, label);
    return label;
  } catch {
    return '';
  }
}

async function decodeImageSource(blob) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close()
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('無法解碼此圖片格式'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(url)
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function canvasToBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('圖片壓縮失敗'));
      },
      'image/jpeg',
      quality
    );
  });
}

async function resizeImageBlob(blob, maxDim = MAX_DISPLAY_DIM, quality = JPEG_QUALITY) {
  const decoded = await decodeImageSource(blob);
  try {
    const srcW = decoded.width;
    const srcH = decoded.height;
    const longest = Math.max(srcW, srcH);

    // Compute display dimensions
    const scale = longest > maxDim ? maxDim / longest : 1;
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, dstW, dstH);
    const displayBlob = await canvasToBlob(canvas, quality);

    // Compute thumbnail dimensions
    const thumbScale = longest > MAX_THUMB_DIM ? MAX_THUMB_DIM / longest : 1;
    const thumbW = Math.max(1, Math.round(srcW * thumbScale));
    const thumbH = Math.max(1, Math.round(srcH * thumbScale));
    const tCanvas = document.createElement('canvas');
    tCanvas.width = thumbW;
    tCanvas.height = thumbH;
    const tCtx = tCanvas.getContext('2d');
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'medium';
    tCtx.drawImage(decoded.source, 0, 0, thumbW, thumbH);
    const thumbBlob = await canvasToBlob(tCanvas, THUMB_QUALITY);

    return {
      blob: displayBlob,
      thumbBlob,
      width: dstW,
      height: dstH
    };
  } finally {
    decoded.cleanup();
  }
}

async function generateThumbOnly(blob) {
  const decoded = await decodeImageSource(blob);
  try {
    const srcW = decoded.width;
    const srcH = decoded.height;
    const longest = Math.max(srcW, srcH);
    const thumbScale = longest > MAX_THUMB_DIM ? MAX_THUMB_DIM / longest : 1;
    const thumbW = Math.max(1, Math.round(srcW * thumbScale));
    const thumbH = Math.max(1, Math.round(srcH * thumbScale));

    const tCanvas = document.createElement('canvas');
    tCanvas.width = thumbW;
    tCanvas.height = thumbH;
    const tCtx = tCanvas.getContext('2d');
    tCtx.drawImage(decoded.source, 0, 0, thumbW, thumbH);
    const thumbBlob = await canvasToBlob(tCanvas, THUMB_QUALITY);

    return { thumbBlob, width: srcW, height: srcH };
  } finally {
    decoded.cleanup();
  }
}

function parseGoogleTakeoutJson(jsonText) {
  try {
    const obj = JSON.parse(jsonText);
    let takenAt = null;
    const ts =
      (obj.photoTakenTime && Number(obj.photoTakenTime.timestamp)) ||
      (obj.creationTime && Number(obj.creationTime.timestamp));
    if (ts && Number.isFinite(ts) && ts > 0) {
      const d = new Date(ts * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      takenAt =
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
        `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    let gps = null;
    const geo = obj.geoDataExif || obj.geoData;
    if (geo && Number.isFinite(geo.latitude) && Number.isFinite(geo.longitude)) {
      if (Math.abs(geo.latitude) > 1e-5 || Math.abs(geo.longitude) > 1e-5) {
        gps = { lat: geo.latitude, lon: geo.longitude };
      }
    }

    return { takenAt, gps };
  } catch {
    return { takenAt: null, gps: null };
  }
}

function yieldToMain() {
  return new Promise((r) => setTimeout(r, 0));
}

export async function importImageFiles(fileList, options = {}, onProgress = () => {}) {
  const files = Array.from(fileList || []).filter((f) => {
    if (!f) return false;
    if (f.type && f.type.startsWith('image/')) return true;
    return IMAGE_EXT_RE.test(f.name || '');
  });

  const total = files.length;
  let imported = 0;
  let failed = 0;

  for (let i = 0; i < total; i++) {
    const file = files[i];
    onProgress({
      current: i + 1,
      total,
      label: `處理中 (${i + 1}/${total})：${file.name}`
    });

    try {
      const exif = await parseExifFromBlob(file);
      let takenAt = exif.takenAt;
      if (!takenAt && file.lastModified) {
        const d = new Date(file.lastModified);
        const pad = (n) => String(n).padStart(2, '0');
        takenAt =
          `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
          `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      }

      let location = '';
      if (exif.gps && options.autoGeocode !== false) {
        location = await reverseGeocodeZhTw(exif.gps.lat, exif.gps.lon);
      }

      const resized = await resizeImageBlob(file);
      const meta = {
        id: uid(),
        width: resized.width,
        height: resized.height,
        takenAt: takenAt || '',
        location,
        filename: file.name || '',
        sizeBytes: resized.blob.size,
        addedAt: Date.now(),
        isDemo: false
      };

      await savePhoto(meta, resized.blob, resized.thumbBlob);
      imported++;
    } catch (err) {
      console.warn('Skipped file:', file.name, err);
      failed++;
    }

    await yieldToMain();
  }

  return { imported, failed, total };
}

export async function importZipPack(zipFile, options = {}, onProgress = () => {}) {
  onProgress({ current: 0, total: 1, label: '正在讀取相片包目錄...' });
  const reader = new ZipReader(zipFile);
  const entries = await reader.open();

  const entryByName = new Map();
  for (const e of entries) {
    entryByName.set(e.name, e);
  }

  // Mode A: Structured pack from Windows tools/pack_photos.py (contains manifest.json)
  const manifestEntry =
    entryByName.get('manifest.json') ||
    entries.find((e) => e.name.endsWith('/manifest.json'));

  if (manifestEntry) {
    const manifestText = await reader.readEntryText(manifestEntry);
    const manifest = JSON.parse(manifestText);
    const items = Array.isArray(manifest.photos) ? manifest.photos : [];
    const basePrefix = manifestEntry.name.includes('/')
      ? manifestEntry.name.slice(0, manifestEntry.name.lastIndexOf('/') + 1)
      : '';

    const total = items.length;
    let imported = 0;
    let failed = 0;

    for (let i = 0; i < total; i++) {
      const item = items[i];
      onProgress({
        current: i + 1,
        total,
        label: `離線匯入相片包 (${i + 1}/${total})...`
      });

      try {
        const photoEntry =
          entryByName.get(basePrefix + item.file) || entryByName.get(item.file);
        if (!photoEntry) {
          failed++;
          continue;
        }

        const photoBlob = await reader.readEntryBlob(
          photoEntry,
          guessMimeFromName(item.file)
        );

        let thumbBlob = null;
        if (item.thumb) {
          const thumbEntry =
            entryByName.get(basePrefix + item.thumb) || entryByName.get(item.thumb);
          if (thumbEntry) {
            thumbBlob = await reader.readEntryBlob(thumbEntry, 'image/jpeg');
          }
        }

        let width = item.width || 0;
        let height = item.height || 0;
        if (!thumbBlob || !width || !height) {
          const info = await generateThumbOnly(photoBlob);
          thumbBlob = thumbBlob || info.thumbBlob;
          width = width || info.width;
          height = height || info.height;
        }

        let takenAt = item.takenAt || '';
        if (takenAt) {
          const parsed = parseExifDateString(takenAt);
          if (parsed) takenAt = parsed.iso;
        }

        const meta = {
          id: uid(),
          width,
          height,
          takenAt,
          location: item.location || '',
          filename: item.originalName || item.file,
          sizeBytes: photoBlob.size,
          addedAt: Date.now(),
          isDemo: false
        };

        await savePhoto(meta, photoBlob, thumbBlob);
        imported++;
      } catch (err) {
        console.warn('ZIP manifest photo failed:', item, err);
        failed++;
      }

      await yieldToMain();
    }

    return { imported, failed, total, fromManifest: true };
  }

  // Mode B: Plain photo ZIP (e.g. direct Google Photos album download or Takeout ZIP)
  const imageEntries = entries.filter((e) => IMAGE_EXT_RE.test(e.name));
  const total = imageEntries.length;
  let imported = 0;
  let failed = 0;

  for (let i = 0; i < total; i++) {
    const entry = imageEntries[i];
    const shortName = entry.name.split('/').pop();
    onProgress({
      current: i + 1,
      total,
      label: `解壓並匯入 (${i + 1}/${total})：${shortName}`
    });

    try {
      const rawBlob = await reader.readEntryBlob(entry, guessMimeFromName(entry.name));
      const exif = await parseExifFromBlob(rawBlob);

      // Check for Google Takeout JSON sidecar (e.g. photo.jpg.json or photo.jpg.supplemental-metadata.json)
      let takeout = { takenAt: null, gps: null };
      const jsonSidecar =
        entryByName.get(`${entry.name}.json`) ||
        entryByName.get(`${entry.name}.supplemental-metadata.json`);
      if (jsonSidecar) {
        try {
          takeout = parseGoogleTakeoutJson(await reader.readEntryText(jsonSidecar));
        } catch {
          // Ignore malformed sidecar
        }
      }

      const takenAt = exif.takenAt || takeout.takenAt || '';
      const gps = exif.gps || takeout.gps;

      let location = '';
      if (gps && options.autoGeocode !== false) {
        location = await reverseGeocodeZhTw(gps.lat, gps.lon);
      }

      const resized = await resizeImageBlob(rawBlob);
      const meta = {
        id: uid(),
        width: resized.width,
        height: resized.height,
        takenAt,
        location,
        filename: shortName,
        sizeBytes: resized.blob.size,
        addedAt: Date.now(),
        isDemo: false
      };

      await savePhoto(meta, resized.blob, resized.thumbBlob);
      imported++;
    } catch (err) {
      console.warn('ZIP image failed:', entry.name, err);
      failed++;
    }

    await yieldToMain();
  }

  return { imported, failed, total, fromManifest: false };
}

/**
 * Generates 3 serene museum-style demonstration artworks locally on Canvas
 * (landscape, portrait, and 4:3) so the user can preview the Gallery Matte look immediately.
 */
export async function loadDemoGallery(onProgress = () => {}) {
  const specs = [
    {
      title: 'demo-kyoto-dusk.jpg',
      width: 1800,
      height: 1200,
      takenAt: '2024-11-18T17:15:00',
      location: '日本 · 京都嵐山',
      draw: (ctx, w, h) => {
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#1e2436');
        sky.addColorStop(0.45, '#594a59');
        sky.addColorStop(0.72, '#b97b62');
        sky.addColorStop(1, '#261e24');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        // Soft glowing dusk sun
        const sun = ctx.createRadialGradient(w * 0.64, h * 0.56, 10, w * 0.64, h * 0.56, w * 0.28);
        sun.addColorStop(0, 'rgba(255, 224, 178, 0.78)');
        sun.addColorStop(0.4, 'rgba(235, 152, 112, 0.25)');
        sun.addColorStop(1, 'rgba(235, 152, 112, 0)');
        ctx.fillStyle = sun;
        ctx.fillRect(0, 0, w, h);

        // Distant mountain ridges
        const drawRidge = (yBase, amp, color, seed) => {
          ctx.beginPath();
          ctx.moveTo(0, h);
          for (let x = 0; x <= w; x += 12) {
            const t = x / w;
            const y =
              yBase +
              Math.sin(t * 5.2 + seed) * amp +
              Math.sin(t * 11.4 + seed * 2) * (amp * 0.35);
            ctx.lineTo(x, y);
          }
          ctx.lineTo(w, h);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.fill();
        };

        drawRidge(h * 0.64, 48, 'rgba(46, 36, 48, 0.72)', 0.8);
        drawRidge(h * 0.74, 38, 'rgba(28, 22, 30, 0.88)', 2.4);
        drawRidge(h * 0.84, 24, '#151218', 4.1);
      }
    },
    {
      title: 'demo-hualien-coast.jpg',
      width: 1200,
      height: 1600,
      takenAt: '2025-04-06T06:42:00',
      location: '台灣 · 花蓮七星潭',
      draw: (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#cfd8dc');
        g.addColorStop(0.38, '#b0bec5');
        g.addColorStop(0.56, '#6f8b99');
        g.addColorStop(0.76, '#395566');
        g.addColorStop(1, '#23333d');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Morning mist glow
        const mist = ctx.createRadialGradient(w * 0.45, h * 0.42, 20, w * 0.45, h * 0.42, w * 0.7);
        mist.addColorStop(0, 'rgba(248, 245, 236, 0.55)');
        mist.addColorStop(1, 'rgba(248, 245, 236, 0)');
        ctx.fillStyle = mist;
        ctx.fillRect(0, 0, w, h);

        // Minimalist horizon waves
        for (let i = 0; i < 9; i++) {
          const y = h * (0.58 + i * 0.042);
          ctx.strokeStyle = `rgba(235, 242, 245, ${0.22 - i * 0.018})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let x = 0; x <= w; x += 20) {
            const dy = Math.sin(x * 0.008 + i * 1.3) * 5;
            if (x === 0) ctx.moveTo(x, y + dy);
            else ctx.lineTo(x, y + dy);
          }
          ctx.stroke();
        }
      }
    },
    {
      title: 'demo-nordic-morning.jpg',
      width: 1600,
      height: 1200,
      takenAt: '2025-10-02T09:10:00',
      location: '冰島 · 維克黑沙灘',
      draw: (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, '#2a2d34');
        g.addColorStop(0.5, '#4c525c');
        g.addColorStop(1, '#1b1d22');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Soft diffused arctic light band
        const light = ctx.createLinearGradient(0, h * 0.2, 0, h * 0.65);
        light.addColorStop(0, 'rgba(225, 222, 212, 0)');
        light.addColorStop(0.5, 'rgba(225, 222, 212, 0.22)');
        light.addColorStop(1, 'rgba(225, 222, 212, 0)');
        ctx.fillStyle = light;
        ctx.fillRect(0, h * 0.2, w, h * 0.45);

        // Minimal sea stacks silhouette
        ctx.fillStyle = '#14161a';
        ctx.beginPath();
        ctx.moveTo(w * 0.56, h * 0.72);
        ctx.lineTo(w * 0.61, h * 0.36);
        ctx.lineTo(w * 0.64, h * 0.42);
        ctx.lineTo(w * 0.67, h * 0.30);
        ctx.lineTo(w * 0.72, h * 0.72);
        ctx.closePath();
        ctx.fill();

        // Dark basalt shore
        ctx.fillStyle = '#0f1114';
        ctx.fillRect(0, h * 0.71, w, h * 0.29);
      }
    }
  ];

  let imported = 0;
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    onProgress({
      current: i + 1,
      total: specs.length,
      label: `產生示範畫作 (${i + 1}/${specs.length})...`
    });

    const canvas = document.createElement('canvas');
    canvas.width = spec.width;
    canvas.height = spec.height;
    const ctx = canvas.getContext('2d');
    spec.draw(ctx, spec.width, spec.height);
    const blob = await canvasToBlob(canvas, 0.9);
    const { thumbBlob } = await generateThumbOnly(blob);

    await savePhoto(
      {
        id: uid(),
        width: spec.width,
        height: spec.height,
        takenAt: spec.takenAt,
        location: spec.location,
        filename: spec.title,
        sizeBytes: blob.size,
        addedAt: Date.now() + i,
        isDemo: true
      },
      blob,
      thumbBlob
    );
    imported++;
  }
  return imported;
}
