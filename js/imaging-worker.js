/* عامل خلفي (Web Worker) يشغّل OpenCV.js بعيدًا عن الخيط الرئيسي.
   لو العامل ده مات أو فشل، التطبيق بيكمل بالمسار المكتوب بـ JavaScript عادي. */
'use strict';

let cvReady = false;
let cvLoading = null;

function ensureCv() {
  if (cvReady) return Promise.resolve(true);
  if (cvLoading) return cvLoading;
  cvLoading = new Promise((resolve, reject) => {
    try {
      importScripts('../vendor/opencv.js');
    } catch (e) {
      reject(new Error('importScripts failed: ' + e.message));
      return;
    }
    const t0 = Date.now();
    const tick = () => {
      if (self.cv && self.cv.Mat) { cvReady = true; resolve(true); return; }
      if (Date.now() - t0 > 60000) { reject(new Error('cv timeout')); return; }
      setTimeout(tick, 100);
    };
    tick();
  });
  return cvLoading;
}

function matFrom(imageData) {
  return self.cv.matFromImageData(imageData);
}

function orderCorners(pts) {
  const bySum = pts.slice().sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const tl = bySum[0];
  const br = bySum[bySum.length - 1];
  const rest = bySum.slice(1, bySum.length - 1);
  const byDiff = rest.sort((a, b) => (b.x - b.y) - (a.x - a.y));
  return [tl, byDiff[0], br, byDiff[byDiff.length - 1]];
}

function detect(imageData) {
  const cv = self.cv;
  const src = matFrom(imageData);
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const edges = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  let best = null;
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
    cv.Canny(blur, edges, 60, 180, 3, false);
    const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.dilate(edges, edges, kernel, new cv.Point(-1, -1), 1);
    kernel.delete();
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    let bestArea = 0;
    const imgArea = src.cols * src.rows;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const peri = cv.arcLength(c, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(c, approx, 0.02 * peri, true);
      if (approx.rows === 4) {
        const area = Math.abs(cv.contourArea(approx));
        if (area > bestArea && area > imgArea * 0.1 && cv.isContourConvex(approx)) {
          const pts = [];
          for (let j = 0; j < 4; j++) pts.push({ x: approx.data32S[j * 2], y: approx.data32S[j * 2 + 1] });
          bestArea = area;
          best = orderCorners(pts);
        }
      }
      approx.delete();
      c.delete();
    }
  } finally {
    src.delete(); gray.delete(); blur.delete(); edges.delete(); contours.delete(); hierarchy.delete();
  }
  return best;
}

function warp(imageData, quad, outW, outH) {
  const cv = self.cv;
  const src = matFrom(imageData);
  const dst = new cv.Mat();
  const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [quad[0].x, quad[0].y, quad[1].x, quad[1].y, quad[2].x, quad[2].y, quad[3].x, quad[3].y]);
  const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, outW, 0, outW, outH, 0, outH]);
  const M = cv.getPerspectiveTransform(srcTri, dstTri);
  cv.warpPerspective(src, dst, M, new cv.Size(outW, outH), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
  const out = new ImageData(new Uint8ClampedArray(dst.data), dst.cols, dst.rows);
  src.delete(); dst.delete(); srcTri.delete(); dstTri.delete(); M.delete();
  return out;
}

function filter(imageData, mode, brightness, contrast) {
  const cv = self.cv;
  const src = matFrom(imageData);
  let out = src;
  try {
    if (mode === 'gray') {
      const g = new cv.Mat();
      cv.cvtColor(src, g, cv.COLOR_RGBA2GRAY);
      out = new cv.Mat();
      cv.cvtColor(g, out, cv.COLOR_GRAY2RGBA);
      g.delete(); src.delete();
    } else if (mode === 'clean') {
      const g = new cv.Mat(); const t = new cv.Mat();
      cv.cvtColor(src, g, cv.COLOR_RGBA2GRAY);
      cv.adaptiveThreshold(g, t, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 21, 12);
      out = new cv.Mat();
      cv.cvtColor(t, out, cv.COLOR_GRAY2RGBA);
      g.delete(); t.delete(); src.delete();
    } else if (mode === 'scan') {
      const g = new cv.Mat(); const t = new cv.Mat();
      cv.cvtColor(src, g, cv.COLOR_RGBA2GRAY);
      cv.threshold(g, t, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
      out = new cv.Mat();
      cv.cvtColor(t, out, cv.COLOR_GRAY2RGBA);
      g.delete(); t.delete(); src.delete();
    } else if (mode === 'color') {
      const rgb = new cv.Mat(); const yuv = new cv.Mat();
      cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, yuv, cv.COLOR_RGB2YUV);
      const planes = new cv.MatVector();
      cv.split(yuv, planes);
      const eq = new cv.Mat();
      const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
      clahe.apply(planes.get(0), eq);
      planes.set(0, eq);
      cv.merge(planes, yuv);
      out = new cv.Mat();
      cv.cvtColor(yuv, out, cv.COLOR_YUV2RGBA);
      rgb.delete(); yuv.delete(); planes.delete(); eq.delete(); clahe.delete(); src.delete();
    }
    if (brightness || contrast) {
      const dst = new cv.Mat();
      cv.convertScaleAbs(out, dst, 1 + (contrast || 0) / 100, brightness || 0);
      if (out !== src) out.delete();
      out = dst;
    }
    const result = new ImageData(new Uint8ClampedArray(out.data), out.cols, out.rows);
    out.delete();
    return result;
  } catch (e) {
    try { if (out && out !== src && out.delete) out.delete(); } catch (_) { }
    try { src.delete(); } catch (_) { }
    throw e;
  }
}

self.onmessage = async ev => {
  const msg = ev.data || {};
  const { id, op } = msg;
  try {
    await ensureCv();
    let payload;
    if (op === 'detect') payload = detect(msg.imageData);
    else if (op === 'warp') payload = warp(msg.imageData, msg.quad, msg.outW, msg.outH);
    else if (op === 'filter') payload = filter(msg.imageData, msg.filter, msg.brightness, msg.contrast);
    else throw new Error('op غير معروف: ' + op);
    self.postMessage({ id, ok: true, payload }, payload instanceof ImageData ? [payload.data.buffer] : []);
  } catch (e) {
    self.postMessage({ id, ok: false, error: (e && e.message) || String(e) });
  }
};
