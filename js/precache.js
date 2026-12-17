/* تخزين كل أصول التطبيق محليًا حتى يعمل بدون إنترنت بالكامل */
(function () {
  'use strict';

  const CACHE = 'scanapp-v3-cache';

  // كل ملفات التطبيق مع أحجامها التقريبية (لشريط التقدم)
  const ASSETS = [
    ['index.html', 21180],
    ['css/app.css', 20226],
    ['css/desktop.css', 3300],
    ['css/theme.css', 4900],
    ['manifest.webmanifest', 900],
    ['icons/icon-192.png', 6529],
    ['icons/icon-512.png', 16203],
    ['icons/icon-maskable-512.png', 16773],
    ['icons/apple-touch-icon.png', 5692],
    ['icons/favicon-32.png', 1345],
    ['js/precache.js', 4000],
    ['js/db.js', 4000],
    ['js/vault.js', 7800],
    ['js/imaging.js', 14000],
    ['js/ocr.js', 6000],
    ['js/pdfops.js', 20000],
    ['js/app-core.js', 18000],
    ['js/app-scan.js', 14000],
    ['js/app-edit.js', 14000],
    ['js/app-export.js', 18000],
    ['js/app-library.js', 23000],
    ['js/batch.js', 9500],
    ['js/imaging-worker.js', 6500],
    ['vendor/fonts/cairo-arabic.woff2', 30896],
    ['vendor/fonts/cairo-latin.woff2', 33820],
    ['vendor/opencv.js', 10964323],
    ['vendor/tesseract.min.js', 66695],
    ['vendor/tesseract-worker.min.js', 123724],
    ['vendor/tesseract-core-simd-lstm.wasm.js', 3938657],
    ['vendor/tesseract-core-lstm.wasm.js', 3938277],
    ['vendor/tessdata/ara.traineddata.gz', 1673749],
    ['vendor/tessdata/eng.traineddata.gz', 1976309],
    ['vendor/pdf-lib.min.js', 642548],
    ['vendor/qpdf.js', 43376],
    ['vendor/qpdf.wasm', 1334286],
    ['vendor/fontkit.umd.min.js', 758440],
    ['vendor/fonts/NotoSansArabic-Regular.ttf', 244072],
    ['vendor/pdf.min.js', 320004],
    ['vendor/pdf.worker.min.js', 1087212],
    ['vendor/docx.umd.js', 1073589],
    ['vendor/fflate.min.js', 32665]
  ];

  const TOTAL = ASSETS.reduce((s, a) => s + a[1], 0);

  async function openCache() {
    return caches.open(CACHE);
  }

  async function ensure(onProgress) {
    const cache = await openCache();
    let done = 0;
    let failed = [];
    for (const [url, size] of ASSETS) {
      let hit = null;
      try { hit = await cache.match(url); } catch (e) { hit = null; }
      if (!hit) {
        try {
          const res = await fetch(url, { cache: 'reload' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          await cache.put(url, res.clone());
        } catch (e) {
          failed.push(url);
        }
      }
      done += size;
      if (onProgress) onProgress(Math.min(1, done / TOTAL), url);
    }
    return { total: TOTAL, failed };
  }

  async function missing() {
    const cache = await openCache();
    const out = [];
    for (const [url] of ASSETS) {
      const hit = await cache.match(url);
      if (!hit) out.push(url);
    }
    return out;
  }

  async function ready() {
    const m = await missing();
    return m.length === 0;
  }

  window.Precache = { CACHE, ASSETS, TOTAL, ensure, missing, ready };
})();
