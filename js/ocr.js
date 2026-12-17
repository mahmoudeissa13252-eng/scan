/* استخراج النص OCR داخل المتصفح باستخدام Tesseract.js (كل الملفات محلية) */
(function () {
  'use strict';

  let workerPromise = null;
  let currentLangs = null;
  let progressCb = null;

  function abs(p) { return new URL(p, location.href).href; }

  function createWorker(langs) {
    const options = {
      workerPath: abs('vendor/tesseract-worker.min.js'),
      corePath: abs('vendor/'),
      langPath: abs('vendor/tessdata'),
      gzip: true,
      cacheMethod: 'none',
      logger: m => {
        if (progressCb) progressCb(m);
      },
      errorHandler: e => console.warn('OCR error', e)
    };
    return window.Tesseract.createWorker(langs, 1, options);
  }

  async function getWorker(langs) {
    if (workerPromise && currentLangs === langs) return workerPromise;
    if (workerPromise) {
      try {
        const w = await workerPromise;
        await w.terminate();
      } catch (e) { /* تجاهل */ }
      workerPromise = null;
    }
    currentLangs = langs;
    workerPromise = createWorker(langs).then(async w => {
      try {
        await w.setParameters({
          preserve_interword_spaces: '1',
          tessedit_pageseg_mode: '3'
        });
      } catch (e) { /* بعض الإصدارات لا تدعم */ }
      return w;
    });
    return workerPromise;
  }

  async function recognize(canvas, langs, onProgress) {
    progressCb = onProgress || null;
    const w = await getWorker(langs || 'ara+eng');
    let data;
    try {
      ({ data } = await w.recognize(canvas, {}, { blocks: true }));
    } catch (e) {
      ({ data } = await w.recognize(canvas));
    }
    return {
      text: (data && data.text ? data.text : '').trim(),
      confidence: data ? data.confidence : 0,
      words: extractWords(data)
    };
  }

  // يجمع كلمات الصفحة مع مواضعها لبناء طبقة نص مخفية داخل PDF
  function extractWords(data) {
    const out = [];
    const push = w => {
      if (!w || !w.text || !w.bbox) return;
      const t = String(w.text).replace(/[\u0000-\u001f]/g, '').trim();
      if (!t) return;
      if (typeof w.confidence === 'number' && w.confidence < 35) return;
      out.push({ t, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
    };
    if (Array.isArray(data.words) && data.words.length) {
      data.words.forEach(push);
      return out;
    }
    const walk = blocks => {
      (blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(push))));
    };
    if (Array.isArray(data.blocks)) walk(data.blocks);
    return out;
  }

  async function terminate() {
    if (!workerPromise) return;
    try { const w = await workerPromise; await w.terminate(); } catch (e) { /* تجاهل */ }
    workerPromise = null;
    currentLangs = null;
  }

  window.OCR = { recognize, terminate, getWorker };
})();
