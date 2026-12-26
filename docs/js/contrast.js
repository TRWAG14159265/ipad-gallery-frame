/**
 * Pixel-level region luminance & contrast analyzer for overlay typography.
 * Renders a tiny proxy of the active viewport onto an offscreen canvas (zero CORS taint
 * because photos are local IndexedDB blobs) and computes exact background brightness,
 * visual busyness (std-dev), and subtle warmth behind each text corner.
 */

const SAMPLE_W = 120;
const SAMPLE_H = 90;

let proxyCanvas = null;
let proxyCtx = null;

function getProxyContext() {
  if (!proxyCanvas) {
    proxyCanvas = document.createElement('canvas');
    proxyCanvas.width = SAMPLE_W;
    proxyCanvas.height = SAMPLE_H;
    proxyCtx = proxyCanvas.getContext('2d', { willReadFrequently: true });
  }
  return proxyCtx;
}

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function sampleRegionStats(imageData, x0, y0, x1, y1) {
  const { data, width, height } = imageData;
  const sx = Math.max(0, Math.min(width - 1, Math.floor(x0 * width)));
  const sy = Math.max(0, Math.min(height - 1, Math.floor(y0 * height)));
  const ex = Math.max(sx + 1, Math.min(width, Math.ceil(x1 * width)));
  const ey = Math.max(sy + 1, Math.min(height, Math.ceil(y1 * height)));

  let count = 0;
  let sumL = 0;
  let sumL2 = 0;
  let sumWarm = 0;

  for (let y = sy; y < ey; y++) {
    const rowOff = y * width * 4;
    for (let x = sx; x < ex; x++) {
      const i = rowOff + x * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      // Perceptual luminance (sRGB gamma weighted for accurate human brightness perception)
      const lum = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
      // Convert back to approximate perceptual lightness L* (0..1) for intuitive thresholding
      const perceptual = Math.pow(lum, 1 / 2.2);

      sumL += perceptual;
      sumL2 += perceptual * perceptual;
      sumWarm += (r - b) / 255;
      count++;
    }
  }

  if (count === 0) {
    return { meanL: 0.2, stdL: 0, warmth: 0 };
  }

  const meanL = sumL / count;
  const variance = Math.max(0, sumL2 / count - meanL * meanL);
  const stdL = Math.sqrt(variance);
  const warmth = sumWarm / count;
  return { meanL, stdL, warmth };
}

function buildCornerStyle(stats, forcedTone = 'auto') {
  const { meanL, stdL, warmth } = stats;
  // Raised threshold (0.72) so ~80% of normal travel photos stay crisp white text;
  // only genuinely bright white skies / snow / ivory matte switch to dark ink.
  const isLightBg =
    forcedTone === 'black' ? true : forcedTone === 'white' ? false : meanL > 0.72;

  // Busyness factor: high variance OR mid-tone luminance needs stronger protective scrim
  const midToneProximity = Math.max(0, 1 - Math.abs(meanL - 0.56) / 0.24);
  const busyness = Math.min(1, Math.max(0, (stdL - 0.09) / 0.16));
  const protection = Math.min(1, Math.max(busyness, midToneProximity * 0.85));

  if (isLightBg) {
    // Deep charcoal ink on bright white / snow / ivory matte background
    const primary = warmth > 0.06 ? '#181410' : warmth < -0.06 ? '#10141c' : '#151518';
    const secondary = warmth > 0.06 ? 'rgba(24, 20, 16, 0.82)' : 'rgba(20, 21, 24, 0.82)';
    const glowAlpha = (0.48 + protection * 0.34).toFixed(2);
    const scrimAlpha = (0.14 + protection * 0.38).toFixed(2);
    return {
      tone: 'dark-ink',
      primary,
      secondary,
      stroke: 'rgba(255, 255, 255, 0.9)',
      shadow: `0 2px 16px rgba(255, 255, 255, ${glowAlpha}), 0 0 3px rgba(255, 255, 255, 0.55)`,
      scrim: `rgba(255, 253, 248, ${scrimAlpha})`,
      glassBg: 'rgba(250, 248, 244, 0.56)',
      glassBorder: 'rgba(24, 22, 18, 0.16)'
    };
  }

  // Luminous light ink on dark / colorful / standard scenic photos
  const primary = warmth > 0.06 ? '#fbf8f1' : warmth < -0.06 ? '#f4f7fc' : '#f8f7f3';
  const secondary = warmth > 0.06 ? 'rgba(251, 248, 241, 0.88)' : 'rgba(246, 247, 251, 0.88)';
  const shadowAlpha = (0.58 + protection * 0.3).toFixed(2);
  const scrimAlpha = (0.14 + protection * 0.42).toFixed(2);
  return {
    tone: 'light-ink',
    primary,
    secondary,
    stroke: 'rgba(10, 10, 14, 0.84)',
    shadow: `0 3px 20px rgba(0, 0, 0, ${shadowAlpha}), 0 1px 4px rgba(0, 0, 0, 0.6)`,
    scrim: `rgba(8, 8, 12, ${scrimAlpha})`,
    glassBg: 'rgba(14, 14, 18, 0.42)',
    glassBorder: 'rgba(255, 255, 255, 0.2)'
  };
}

export function getFixedOverlayStyle(forcedTone = 'white') {
  return buildCornerStyle({ meanL: forcedTone === 'black' ? 0.9 : 0.2, stdL: 0.14, warmth: 0 }, forcedTone);
}

/**
 * Analyzes the actual rendered pixels behind both the clock corner and the metadata corner.
 *
 * @param {HTMLImageElement} imgEl - Loaded image element
 * @param {Object} opts
 * @param {string} opts.plaquePosition - 'overlay-br' | 'overlay-tr'
 * @param {string} opts.layout - 'matte' | 'blur'
 * @param {string} opts.matteColor - CSS hex background color (e.g. '#0c0c0e' or '#f3efe6')
 * @param {number} opts.viewportW - Current viewport width in px
 * @param {number} opts.viewportH - Current viewport height in px
 * @returns {{ clock: Object, meta: Object }}
 */
export function analyzeOverlayContrast(imgEl, opts) {
  const ctx = getProxyContext();
  const {
    plaquePosition = 'overlay-br',
    layout = 'matte',
    colorMode = 'auto',
    matteColor = '#0c0c0e',
    viewportW = window.innerWidth || 1024,
    viewportH = window.innerHeight || 768
  } = opts || {};

  // 1. Paint background base (matte solid OR dimmed cover-blurred approximation)
  ctx.save();
  ctx.fillStyle = matteColor;
  ctx.fillRect(0, 0, SAMPLE_W, SAMPLE_H);

  const natW = imgEl && (imgEl.naturalWidth || imgEl.width);
  const natH = imgEl && (imgEl.naturalHeight || imgEl.height);

  if (natW > 0 && natH > 0) {
    const vpRatio = viewportW / Math.max(1, viewportH);
    const imgRatio = natW / natH;

    if (layout === 'cover') {
      // Full-bleed cover crop filling 100% of the viewport
      let cw, ch, cx, cy;
      if (imgRatio > vpRatio) {
        ch = SAMPLE_H;
        cw = ch * imgRatio;
        cx = (SAMPLE_W - cw) / 2;
        cy = 0;
      } else {
        cw = SAMPLE_W;
        ch = cw / imgRatio;
        cx = 0;
        cy = (SAMPLE_H - ch) / 2;
      }
      ctx.drawImage(imgEl, cx, cy, cw, ch);
    } else {
      if (layout === 'blur') {
        // Simulate dimmed background cover fill
        let bw, bh, bx, by;
        if (imgRatio > vpRatio) {
          bh = SAMPLE_H;
          bw = bh * imgRatio;
          bx = (SAMPLE_W - bw) / 2;
          by = 0;
        } else {
          bw = SAMPLE_W;
          bh = bw / imgRatio;
          bx = 0;
          by = (SAMPLE_H - bh) / 2;
        }
        ctx.globalAlpha = 0.58;
        ctx.drawImage(imgEl, bx, by, bw, bh);
        ctx.globalAlpha = 1;
      }

      // Draw the contained main photo at its proportional screen rect (0 padding in overlay mode)
      let dw, dh;
      if (imgRatio > vpRatio) {
        dw = SAMPLE_W;
        dh = dw / imgRatio;
      } else {
        dh = SAMPLE_H;
        dw = dh * imgRatio;
      }
      const dx = (SAMPLE_W - dw) / 2;
      const dy = (SAMPLE_H - dh) / 2;
      ctx.drawImage(imgEl, dx, dy, dw, dh);
    }
  }
  ctx.restore();

  const imageData = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);

  // Sample exact region behind clock (bottom-right or top-right)
  const clockStats =
    plaquePosition === 'overlay-tr'
      ? sampleRegionStats(imageData, 0.52, 0.04, 0.97, 0.36)
      : sampleRegionStats(imageData, 0.52, 0.64, 0.97, 0.96);

  // Sample exact region behind bottom-left photo date/location plaque
  const metaStats = sampleRegionStats(imageData, 0.03, 0.78, 0.52, 0.96);

  return {
    clock: buildCornerStyle(clockStats, colorMode),
    meta: buildCornerStyle(metaStats, colorMode)
  };
}
