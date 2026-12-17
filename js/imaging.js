/* معالجة الصور: OpenCV.js داخل Web Worker، ومسار JavaScript بديل مضمون.
   الواجهة الخارجية واحدة: detectQuad / warpQuad / filterCanvas. */
(function () {
  'use strict';

  // ============ عميل الـ Worker ============
  let worker = null;
  let seq = 0;
  let workerDead = false;
  const pending = new Map();

  function failAll(reason) {
    pending.forEach(p => p.reject(new Error(reason)));
    pending.clear();
  }

  function getWorker() {
    if (workerDead) return null;
    if (worker) return worker;
    try {
      worker = new Worker('js/imaging-worker.js');
    } catch (e) {
      workerDead = true;
      return null;
    }
    worker.onmessage = ev => {
      const msg = ev.data || {};
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.payload);
      else p.reject(new Error(msg.error || 'worker error'));
    };
    worker.onerror = () => {
      workerDead = true;
      failAll('worker crashed');
    };
    return worker;
  }

  function callWorker(op, payload, transfer, timeoutMs) {
    return new Promise((resolve, reject) => {
      const w = getWorker();
      if (!w) { reject(new Error('no worker')); return; }
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('timeout'));
      }, timeoutMs || 25000);
      pending.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); }
      });
      try {
        w.postMessage(Object.assign({ id, op }, payload), transfer || []);
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  // تحميل مسبق اختياري: بيسخّن العامل من غير ما يعطّل الواجهة
  let warm = null;
  function loadOpenCV() {
    if (warm) return warm;
    warm = (async () => {
      try {
        const w = getWorker();
        if (!w) return false;
        const probe = new ImageData(new Uint8ClampedArray(4 * 4), 2, 2);
        await callWorker('detect', { imageData: probe }, [probe.data.buffer], 60000);
        return true;
      } catch (e) {
        return false;
      }
    })();
    return warm;
  }

  function ctx2d(canvas) { return canvas.getContext('2d', { willReadFrequently: true }); }

  function canvasFromImage(img) {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth || img.width;
    c.height = img.naturalHeight || img.height;
    ctx2d(c).drawImage(img, 0, 0);
    return c;
  }

  function loadImageFromBlob(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('تعذر قراءة الصورة')); };
      img.src = url;
    });
  }

  function orderCorners(pts) {
    const bySum = pts.slice().sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const tl = bySum[0];
    const br = bySum[bySum.length - 1];
    const rest = bySum.slice(1, bySum.length - 1);
    const byDiff = rest.sort((a, b) => (b.x - b.y) - (a.x - a.y));
    return [tl, byDiff[0], br, byDiff[byDiff.length - 1]];
  }

  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  // ============ كشف الحواف بـ JavaScript ============
  function otsu(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, bestT = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; bestT = t; }
    }
    return bestT;
  }

  function detectQuadJS(canvas) {
    const MAXW = 640;
    const scale = Math.min(1, MAXW / Math.max(canvas.width, canvas.height));
    const sw = Math.max(2, Math.round(canvas.width * scale));
    const sh = Math.max(2, Math.round(canvas.height * scale));
    const small = document.createElement('canvas');
    small.width = sw; small.height = sh;
    const sctx = ctx2d(small);
    sctx.drawImage(canvas, 0, 0, sw, sh);
    const data = sctx.getImageData(0, 0, sw, sh).data;

    const n = sw * sh;
    const lum = new Uint8Array(n);
    const hist = new Array(256).fill(0);
    for (let i = 0; i < n; i++) {
      const v = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
      lum[i] = v;
      hist[v | 0]++;
    }
    const t = otsu(hist, n);

    // هل الورقة أفتح من الخلفية؟
    let borderSum = 0, borderCount = 0;
    for (let x = 0; x < sw; x++) {
      borderSum += lum[x] + lum[(sh - 1) * sw + x]; borderCount += 2;
    }
    for (let y = 0; y < sh; y++) {
      borderSum += lum[y * sw] + lum[y * sw + sw - 1]; borderCount += 2;
    }
    const borderMean = borderSum / borderCount;
    let centerSum = 0, centerCount = 0;
    for (let y = Math.floor(sh * 0.3); y < sh * 0.7; y++) {
      for (let x = Math.floor(sw * 0.3); x < sw * 0.7; x++) { centerSum += lum[y * sw + x]; centerCount++; }
    }
    const centerMean = centerSum / Math.max(1, centerCount);
    const paperBright = centerMean >= borderMean;

    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      mask[i] = paperBright ? (lum[i] > t ? 1 : 0) : (lum[i] <= t ? 1 : 0);
    }

    // أكبر مكوّن متصل
    const visited = new Uint8Array(n);
    let bestPixels = null;
    let bestCount = 0;
    const stack = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (!mask[i] || visited[i]) continue;
      let sp = 0;
      stack[sp++] = i;
      visited[i] = 1;
      const pixels = [];
      while (sp > 0) {
        const p = stack[--sp];
        pixels.push(p);
        const x = p % sw, y = (p - x) / sw;
        if (x > 0 && mask[p - 1] && !visited[p - 1]) { visited[p - 1] = 1; stack[sp++] = p - 1; }
        if (x < sw - 1 && mask[p + 1] && !visited[p + 1]) { visited[p + 1] = 1; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - sw] && !visited[p - sw]) { visited[p - sw] = 1; stack[sp++] = p - sw; }
        if (y < sh - 1 && mask[p + sw] && !visited[p + sw]) { visited[p + sw] = 1; stack[sp++] = p + sw; }
      }
      if (pixels.length > bestCount) { bestCount = pixels.length; bestPixels = pixels; }
    }

    const fallback = () => {
      const w = canvas.width, h = canvas.height, m = Math.round(Math.min(w, h) * 0.03);
      return [{ x: m, y: m }, { x: w - m, y: m }, { x: w - m, y: h - m }, { x: m, y: h - m }];
    };

    if (!bestPixels || bestCount < n * 0.08) return fallback();

    let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
    let pTL = null, pBR = null, pTR = null, pBL = null;
    for (const p of bestPixels) {
      const x = p % sw, y = (p - x) / sw;
      const s = x + y, d = x - y;
      if (s < minSum) { minSum = s; pTL = { x, y }; }
      if (s > maxSum) { maxSum = s; pBR = { x, y }; }
      if (d > maxDiff) { maxDiff = d; pTR = { x, y }; }
      if (d < minDiff) { minDiff = d; pBL = { x, y }; }
    }
    const k = 1 / scale;
    const quad = [pTL, pTR, pBR, pBL].map(p => ({ x: Math.round(p.x * k), y: Math.round(p.y * k) }));
    const area = Math.abs((quad[1].x - quad[0].x) * (quad[2].y - quad[0].y) - (quad[2].x - quad[0].x) * (quad[1].y - quad[0].y));
    if (area < canvas.width * canvas.height * 0.05) return fallback();
    return quad;
  }

  async function detectQuad(canvas) {
    try {
      const scale = Math.min(1, 900 / Math.max(canvas.width, canvas.height));
      let src = canvas;
      if (scale < 1) {
        src = document.createElement('canvas');
        src.width = Math.round(canvas.width * scale);
        src.height = Math.round(canvas.height * scale);
        ctx2d(src).drawImage(canvas, 0, 0, src.width, src.height);
      }
      const imgData = ctx2d(src).getImageData(0, 0, src.width, src.height);
      const quad = await callWorker('detect', { imageData: imgData }, [imgData.data.buffer], 30000);
      if (quad && quad.length === 4) {
        return quad.map(p => ({ x: p.x / scale, y: p.y / scale }));
      }
      return detectQuadJS(canvas);
    } catch (e) {
      return detectQuadJS(canvas);
    }
  }

  // ============ إسقاط منظوري بـ JavaScript ============
  function lerp(a, b, t) { return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; }

  function drawTriangle(ctx, img, s0, s1, s2, x0, y0, x1, y1, x2, y2) {
    // توسيع بسيط حول مركز المثلث لمنع الخطوط البيضاء بين المربعات
    const cx = (x0 + x1 + x2) / 3, cy = (y0 + y1 + y2) / 3;
    const grow = 0.6;
    const expand = (x, y) => {
      const dx = x - cx, dy = y - cy;
      const len = Math.hypot(dx, dy) || 1;
      return [x + (dx / len) * grow, y + (dy / len) * grow];
    };
    const [ax, ay] = expand(x0, y0);
    const [bx, by] = expand(x1, y1);
    const [cx2, cy2] = expand(x2, y2);
    const denom = (bx - ax) * (cy2 - ay) - (cx2 - ax) * (by - ay);
    if (!denom) return;
    const a = ((s1.x - s0.x) * (cy2 - ay) - (s2.x - s0.x) * (by - ay)) / denom;
    const b = ((s2.x - s0.x) * (bx - ax) - (s1.x - s0.x) * (cx2 - ax)) / denom;
    const c = s0.x - a * ax - b * ay;
    const d = ((s1.y - s0.y) * (cy2 - ay) - (s2.y - s0.y) * (by - ay)) / denom;
    const e = ((s2.y - s0.y) * (bx - ax) - (s1.y - s0.y) * (cx2 - ax)) / denom;
    const f = s0.y - d * ax - e * ay;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(cx2, cy2); ctx.closePath();
    ctx.clip();
    ctx.transform(a, d, b, e, c, f);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }

  function warpQuadJS(srcCanvas, quad, maxDim) {
    const [tl, tr, br, bl] = quad;
    let outW = Math.round(Math.max(dist(tl, tr), dist(bl, br)));
    let outH = Math.round(Math.max(dist(tl, bl), dist(tr, br)));
    outW = Math.max(50, outW);
    outH = Math.max(50, outH);
    const limit = maxDim || 3200;
    if (Math.max(outW, outH) > limit) {
      const k = limit / Math.max(outW, outH);
      outW = Math.round(outW * k);
      outH = Math.round(outH * k);
    }
    const out = document.createElement('canvas');
    out.width = outW; out.height = outH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    const N = 14;
    const at = (u, v) => {
      const top = lerp(tl, tr, u);
      const bottom = lerp(bl, br, u);
      return lerp(top, bottom, v);
    };
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const u0 = i / N, u1 = (i + 1) / N, v0 = j / N, v1 = (j + 1) / N;
        const p00 = at(u0, v0), p10 = at(u1, v0), p11 = at(u1, v1), p01 = at(u0, v1);
        const dx0 = u0 * outW, dy0 = v0 * outH, dx1 = u1 * outW, dy1 = v1 * outH;
        drawTriangle(ctx, srcCanvas, p00, p10, p11, dx0, dy0, dx1, dy0, dx1, dy1);
        drawTriangle(ctx, srcCanvas, p00, p11, p01, dx0, dy0, dx1, dy1, dx0, dy1);
      }
    }
    return out;
  }

  async function warpQuad(srcCanvas, quad, maxDim) {
    try {
      const [tl, tr, br, bl] = quad;
      let outW = Math.round(Math.max(dist(tl, tr), dist(bl, br)));
      let outH = Math.round(Math.max(dist(tl, bl), dist(tr, br)));
      outW = Math.max(50, outW); outH = Math.max(50, outH);
      const limit = maxDim || 3200;
      if (Math.max(outW, outH) > limit) {
        const k = limit / Math.max(outW, outH);
        outW = Math.round(outW * k); outH = Math.round(outH * k);
      }
      const imgData = ctx2d(srcCanvas).getImageData(0, 0, srcCanvas.width, srcCanvas.height);
      const outData = await callWorker('warp', { imageData: imgData, quad, outW, outH }, [imgData.data.buffer], 30000);
      const out = document.createElement('canvas');
      out.width = outW; out.height = outH;
      out.getContext('2d').putImageData(outData, 0, 0);
      return out;
    } catch (e) {
      return warpQuadJS(srcCanvas, quad, maxDim);
    }
  }

  // ============ الفلاتر بـ JavaScript ============
  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      let sum = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / (2 * r + 1);
        sum -= src[row + Math.min(w - 1, Math.max(0, x - r))];
        sum += src[row + Math.min(w - 1, Math.max(0, x + r + 1))];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = sum / (2 * r + 1);
        sum -= tmp[Math.min(h - 1, Math.max(0, y - r)) * w + x];
        sum += tmp[Math.min(h - 1, Math.max(0, y + r + 1)) * w + x];
      }
    }
    return out;
  }

  function filterCanvasJS(srcCanvas, mode, brightness, contrast) {
    const w = srcCanvas.width, h = srcCanvas.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    const p = img.data;
    const alpha = 1 + (contrast || 0) / 100;
    const beta = brightness || 0;

    if (mode === 'gray' || mode === 'clean' || mode === 'scan') {
      const lum = new Float32Array(w * h);
      const hist = new Array(256).fill(0);
      for (let i = 0; i < w * h; i++) {
        const v = (p[i * 4] * 299 + p[i * 4 + 1] * 587 + p[i * 4 + 2] * 114) / 1000;
        lum[i] = v;
        hist[Math.min(255, Math.max(0, v | 0))]++;
      }
      if (mode === 'clean') {
        const r = Math.max(6, Math.round(Math.min(w, h) / 40));
        const local = boxBlur(lum, w, h, r);
        for (let i = 0; i < w * h; i++) {
          const v = lum[i] < local[i] - 8 ? 0 : 255;
          p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v;
        }
      } else {
        const t = otsu(hist, w * h);
        for (let i = 0; i < w * h; i++) {
          const v = lum[i] > t ? 255 : 0;
          p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v;
        }
      }
    } else if (mode === 'color') {
      for (let i = 0; i < w * h; i++) {
        const r = p[i * 4], g = p[i * 4 + 1], b = p[i * 4 + 2];
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        p[i * 4] = Math.min(255, gray + (r - gray) * 1.18 + 6);
        p[i * 4 + 1] = Math.min(255, gray + (g - gray) * 1.18 + 6);
        p[i * 4 + 2] = Math.min(255, gray + (b - gray) * 1.18 + 6);
      }
    }

    if (brightness || contrast) {
      for (let i = 0; i < p.length; i += 4) {
        p[i] = Math.max(0, Math.min(255, p[i] * alpha + beta));
        p[i + 1] = Math.max(0, Math.min(255, p[i + 1] * alpha + beta));
        p[i + 2] = Math.max(0, Math.min(255, p[i + 2] * alpha + beta));
      }
    }
    ctx.putImageData(img, 0, 0);
    return out;
  }

  async function filterCanvas(srcCanvas, mode, brightness, contrast) {
    const m = mode || 'original';
    if (m === 'original' && !brightness && !contrast) {
      const c = document.createElement('canvas');
      c.width = srcCanvas.width; c.height = srcCanvas.height;
      c.getContext('2d').drawImage(srcCanvas, 0, 0);
      return c;
    }
    try {
      const imgData = ctx2d(srcCanvas).getImageData(0, 0, srcCanvas.width, srcCanvas.height);
      const outData = await callWorker('filter', { imageData: imgData, filter: m, brightness: brightness || 0, contrast: contrast || 0 }, [imgData.data.buffer], 30000);
      const out = document.createElement('canvas');
      out.width = srcCanvas.width; out.height = srcCanvas.height;
      out.getContext('2d').putImageData(outData, 0, 0);
      return out;
    } catch (e) {
      return filterCanvasJS(srcCanvas, m, brightness, contrast);
    }
  }

  // ============ أدوات عامة ============
  function rotateCanvas(srcCanvas, deg) {
    const d = ((deg % 360) + 360) % 360;
    if (!d) return srcCanvas;
    const swap = d === 90 || d === 270;
    const c = document.createElement('canvas');
    c.width = swap ? srcCanvas.height : srcCanvas.width;
    c.height = swap ? srcCanvas.width : srcCanvas.height;
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate((d * Math.PI) / 180);
    ctx.drawImage(srcCanvas, -srcCanvas.width / 2, -srcCanvas.height / 2);
    return c;
  }

  function scaleCanvas(srcCanvas, maxDim) {
    const w = srcCanvas.width, h = srcCanvas.height;
    if (!maxDim || Math.max(w, h) <= maxDim) return srcCanvas;
    const k = maxDim / Math.max(w, h);
    const c = document.createElement('canvas');
    c.width = Math.round(w * k);
    c.height = Math.round(h * k);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, 0, 0, c.width, c.height);
    return c;
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(resolve => {
      canvas.toBlob(b => resolve(b), type || 'image/jpeg', quality === undefined ? 0.92 : quality);
    });
  }

  window.Imaging = {
    loadOpenCV, loadImageFromBlob, canvasFromImage,
    detectQuad, warpQuad, filterCanvas, rotateCanvas, scaleCanvas, canvasToBlob, orderCorners,
    _js: { detectQuadJS, warpQuadJS, filterCanvasJS }
  };
})();
