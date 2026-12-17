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
    const { data } = await w.recognize(canvas);
    return { text: (data && data.text ? data.text : '').trim(), confidence: data ? data.confidence : 0 };
  }

  async function terminate() {
    if (!workerPromise) return;
    try { const w = await workerPromise; await w.terminate(); } catch (e) { /* تجاهل */ }
    workerPromise = null;
    currentLangs = null;
  }

  window.OCR = { recognize, terminate, getWorker };
})();
