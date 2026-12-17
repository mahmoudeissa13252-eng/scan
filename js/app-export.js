/* التصدير، المشاركة، وأدوات PDF والتوقيع */
(function () {
  'use strict';

  const { state, $, go, toast, overlay, setOverlayProgress } = App;

  let exportType = 'pdf';
  let exportQuality = { q: 0.8, max: 1700 };
  let exportSize = 'a4';

  function safeName(name, ext) {
    const base = (name || 'مستند').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'مستند';
    return base + '.' + ext;
  }

  // ================= التصدير =================
  async function buildItems(maxDim, quality, onProgress) {
    const pages = state.doc.pages;
    const items = [];
    for (let i = 0; i < pages.length; i++) {
      if (onProgress) onProgress((i / pages.length) * 0.9, 'جاري معالجة الصفحة ' + (i + 1) + ' من ' + pages.length);
      const canvas = await App.renderPageCanvas(pages[i], { maxDim });
      const blob = await Imaging.canvasToBlob(canvas, 'image/jpeg', quality);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const words = (pages[i].ocrWords || []).map(w => ({
        t: w.t,
        x0: w.x0 * canvas.width, y0: w.y0 * canvas.height,
        x1: w.x1 * canvas.width, y1: w.y1 * canvas.height
      }));
      items.push({ jpeg: bytes, w: canvas.width, h: canvas.height, text: pages[i].ocrText || '', words });
    }
    return items;
  }

  async function doExport() {
    if (!state.doc || !state.doc.pages.length) { toast('مفيش صفحات للتصدير'); return; }
    const nameInput = $('exportName').value || 'مستند';
    const wantPassword = $('exportPasswordOn').checked;
    const pass = $('exportPassword').value;
    const pass2 = $('exportPassword2').value;
    if (wantPassword) {
      if (!pass) { toast('اكتب كلمة السر'); return; }
      if (pass !== pass2) { toast('كلمة السر وتأكيدها مش متطابقين'); return; }
      if (exportType !== 'pdf') { toast('كلمة السر متاحة لملفات PDF فقط'); return; }
    }

    overlay(true, 'جاري تجهيز الملف...');
    try {
      const items = await buildItems(exportQuality.max, exportQuality.q, (p, t) => setOverlayProgress(p, t));
      let blob, fileName;

      if (exportType === 'pdf') {
        setOverlayProgress(0.92, 'جاري بناء PDF...');
        const pdf = await PDFOps.imagesToPdf(items, { sizeMode: exportSize, textLayer: $('exportSearchable') ? $('exportSearchable').checked : true });
        const wantText = $('exportOcrPage').checked;
        const allText = items.map(it => it.text).filter(Boolean).join('\n\n');
        if (wantText && allText) await PDFOps.appendTextPages(pdf, allText);
        blob = await PDFOps.savePdf(pdf);
        if (wantPassword) {
          // تشفير AES-256 عبر qpdf-wasm، ولو فشل يرجع تلقائيًا لـpdf-lib
          blob = await PDFOps.encryptFile(blob, pass);
        }
        fileName = safeName(nameInput, 'pdf');
      } else if (exportType === 'docx') {
        setOverlayProgress(0.92, 'جاري بناء ملف Word...');
        blob = await PDFOps.makeDocx(items.map(it => ({ jpeg: it.jpeg, w: it.w, h: it.h, text: it.text })));
        fileName = safeName(nameInput, 'docx');
      } else {
        setOverlayProgress(0.92, 'جاري تجهيز الصور...');
        const entries = items.map((it, i) => ({
          name: 'page-' + String(i + 1).padStart(2, '0') + '.jpg',
          bytes: it.jpeg
        }));
        blob = PDFOps.zipFiles(entries);
        fileName = safeName(nameInput, 'zip');
      }

      setOverlayProgress(1, 'تم');
      App.showResult($('exportResult'), blob, fileName, nameInput);
      toast('تم إنشاء الملف: ' + App.formatBytes(blob.size));
    } catch (e) {
      console.error(e);
      toast('تعذر التصدير: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ================= الأدوات =================
  const PANELS = {
    merge: { id: 'toolMerge', title: 'دمج ملفات' },
    split: { id: 'toolSplit', title: 'تقسيم PDF' },
    compress: { id: 'toolCompress', title: 'ضغط PDF' },
    protect: { id: 'toolProtect', title: 'حماية بكلمة سر' },
    word: { id: 'toolWord', title: 'تحويل إلى Word' },
    sign: { id: 'toolSign', title: 'التوقيع' }
  };

  function showToolPanel(tool) {
    Object.values(PANELS).forEach(p => {
      const el = $(p.id);
      if (el) el.classList.add('hidden');
    });
    const panel = PANELS[tool] || PANELS.merge;
    const el = $(panel.id);
    if (el) el.classList.remove('hidden');
    App.els.topTitle.textContent = panel.title;
    if (tool === 'word') {
      const n = state.doc ? state.doc.pages.length : 0;
      $('wordInfo').textContent = n ? 'المستند الحالي فيه ' + n + ' صفحة.' : 'مفيش مستند حالي. امسح صفحات الأول.';
    }
    if (tool === 'sign') renderSigs();
  }

  function resultHost(panelId) {
    let host = document.getElementById(panelId + '-result');
    if (!host) {
      host = document.createElement('div');
      host.id = panelId + '-result';
      host.className = 'export-result';
      $(panelId).appendChild(host);
    }
    return host;
  }

  // ---- دمج ----
  function renderMergeList() {
    const list = $('mergeList');
    list.innerHTML = '';
    state.mergeFiles.forEach((f, i) => {
      const row = document.createElement('div');
      row.className = 'file-item';
      const n = document.createElement('span');
      n.className = 'fname';
      n.textContent = (i + 1) + '. ' + f.name + ' (' + App.formatBytes(f.size) + ')';
      row.appendChild(n);
      list.appendChild(row);
    });
    $('btnMergeGo').classList.toggle('hidden', state.mergeFiles.length < 2);
  }

  async function doMerge() {
    if (state.mergeFiles.length < 2) { toast('اختار ملفين على الأقل'); return; }
    try {
      const res = window.Batch
        ? await Batch.mergeFiles(state.mergeFiles, { title: 'جاري دمج ' + state.mergeFiles.length + ' ملف' })
        : { blob: await PDFOps.mergeFiles(state.mergeFiles), pages: 0, failed: [] };
      Batch && Batch.finish('تم الدمج', (res.failed.length ? res.failed.length + ' ملف فشل واتخطى. ' : '') + res.pages + ' صفحة');
      App.showResult(resultHost('toolMerge'), res.blob, 'merged.pdf', 'ملف مدمج');
      toast('تم الدمج: ' + App.formatBytes(res.blob.size) + ' · ' + res.pages + ' صفحة');
    } catch (e) {
      console.error(e);
      toast('تعذر الدمج: ' + (e.message || ''));
    }
  }

  // ---- تقسيم ----
  async function pickSplit(file) {
    overlay(true, 'جاري قراءة الملف...');
    try {
      state.splitBlob = file;
      state.splitCount = await PDFOps.pageCount(file);
      $('splitInfo').textContent = file.name + ' · ' + state.splitCount + ' صفحة';
      $('splitFields').classList.remove('hidden');
    } catch (e) {
      toast('تعذر قراءة الملف: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  async function doSplit() {
    if (!state.splitBlob) return;
    const custom = $('splitRanges').value.trim();
    let ranges;
    if (custom) {
      ranges = PDFOps.parseRanges(custom, state.splitCount);
      if (!ranges.length) { toast('النطاقات غير صحيحة'); return; }
    } else {
      const active = document.querySelector('#splitEvery .seg-btn.active');
      const every = parseInt(active ? active.dataset.every : '5', 10);
      ranges = PDFOps.chunkRanges(state.splitCount, every);
    }
    overlay(true, 'جاري التقسيم...');
    try {
      const parts = await PDFOps.splitPdf(state.splitBlob, ranges);
      const blob = PDFOps.zipFiles(parts);
      App.showResult(resultHost('toolSplit'), blob, 'split.zip', 'ملفات مقسمة');
      toast('تم التقسيم: ' + parts.length + ' ملف');
    } catch (e) {
      console.error(e);
      toast('تعذر التقسيم: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ---- ضغط ----
  async function pickCompress(file) {
    state.compressBlob = file;
    $('compressInfo').textContent = file.name + ' · الحجم الأصلي ' + App.formatBytes(file.size);
    $('compressFields').classList.remove('hidden');
  }

  async function doCompress() {
    if (!state.compressBlob) return;
    const active = document.querySelector('#compressLevel .seg-btn.active');
    const q = parseFloat(active ? active.dataset.q : '0.6');
    const maxDim = parseInt(active ? active.dataset.max : '1200', 10);
    overlay(true, 'جاري الضغط...');
    try {
      const blob = await PDFOps.compressPdf(state.compressBlob, q, maxDim, p => setOverlayProgress(p, 'جاري الضغط ' + Math.round(p * 100) + '%'));
      const before = state.compressBlob.size;
      const after = blob.size;
      const ratio = before ? Math.round((1 - after / before) * 100) : 0;
      if (after >= before) {
        toast('الملف ده مش هيصغر: الأصلي ' + App.formatBytes(before) + ' والناتج ' + App.formatBytes(after) + '. سيب الأصلي أحسن.');
      } else {
        toast('تم الضغط، توفير ' + ratio + '%');
      }
      App.showResult(resultHost('toolCompress'), blob, 'compressed.pdf', 'ملف مضغوط');
      $('compressInfo').textContent = 'الأصلي ' + App.formatBytes(before) + ' ← بعد الضغط ' + App.formatBytes(after) + (ratio > 0 ? ' (توفير ' + ratio + '%)' : ' (مفيش توفير)');
    } catch (e) {
      console.error(e);
      toast('تعذر الضغط: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ---- حماية ----
  async function pickProtect(file) {
    state.protectBlob = file;
    $('protectInfo').textContent = file.name + ' · ' + App.formatBytes(file.size);
    $('protectFields').classList.remove('hidden');
  }

  async function doProtect() {
    if (!state.protectBlob) return;
    const pass = $('protectPass').value;
    const pass2 = $('protectPass2').value;
    if (!pass) { toast('اكتب كلمة السر'); return; }
    if (pass !== pass2) { toast('كلمة السر وتأكيدها مش متطابقين'); return; }
    overlay(true, 'جاري التشفير...');
    try {
      const blob = await PDFOps.encryptFile(state.protectBlob, pass);
      App.showResult(resultHost('toolProtect'), blob, 'protected.pdf', 'ملف محمي');
      toast('تم التشفير');
    } catch (e) {
      console.error(e);
      toast('تعذر التشفير: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ---- Word ----
  async function doWord() {
    if (!state.doc || !state.doc.pages.length) { toast('مفيش مستند حالي'); return; }
    overlay(true, 'جاري بناء ملف Word...');
    try {
      const items = await buildItems(1700, 0.8, (p, t) => setOverlayProgress(p, t));
      const blob = await PDFOps.makeDocx(items);
      App.showResult(resultHost('toolWord'), blob, safeName(state.doc.name || 'مستند', 'docx'), 'ملف Word');
      toast('تم إنشاء ملف Word');
    } catch (e) {
      console.error(e);
      toast('تعذر إنشاء Word: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ================= التوقيع =================
  let padCtx = null, drawing = false, hasInk = false;

  function setupPad() {
    const canvas = $('signPad');
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    padCtx = canvas.getContext('2d');
    padCtx.scale(dpr, dpr);
    padCtx.lineCap = 'round';
    padCtx.lineJoin = 'round';
    padCtx.strokeStyle = '#0b1220';
    hasInk = false;
    $('signPadHint').classList.remove('hidden');
  }

  function padPoint(evt) {
    const rect = $('signPad').getBoundingClientRect();
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
  }

  function bindPad() {
    const canvas = $('signPad');
    canvas.addEventListener('pointerdown', e => {
      e.preventDefault();
      drawing = true;
      hasInk = true;
      $('signPadHint').classList.add('hidden');
      padCtx.lineWidth = parseInt($('signPen').value, 10);
      const p = padPoint(e);
      padCtx.beginPath();
      padCtx.moveTo(p.x, p.y);
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', e => {
      if (!drawing) return;
      e.preventDefault();
      const p = padPoint(e);
      padCtx.lineTo(p.x, p.y);
      padCtx.stroke();
    });
    const stop = () => { drawing = false; };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('pointerleave', stop);
  }

  async function saveSignature() {
    if (!hasInk) { toast('ارسم التوقيع الأول'); return; }
    const canvas = $('signPad');
    // نقص الفراغات حوالين التوقيع
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const data = ctx.getImageData(0, 0, w, h);
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = data.data[(y * w + x) * 4 + 3];
        if (a > 12) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX <= minX || maxY <= minY) { toast('ارسم التوقيع الأول'); return; }
    const pad = 8;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
    maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
    const out = document.createElement('canvas');
    out.width = maxX - minX;
    out.height = maxY - minY;
    out.getContext('2d').drawImage(canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    const dataUrl = out.toDataURL('image/png');
    const sig = { id: App.uid('sig'), dataUrl, createdAt: Date.now() };
    await DB.saveSig(sig);
    state.signatures = await DB.allSigs();
    renderSigs();
    toast('تم حفظ التوقيع');
  }

  async function renderSigs() {
    const wrap = $('savedSigns');
    state.signatures = await DB.allSigs();
    wrap.innerHTML = '';
    if (!state.signatures.length) return;
    state.signatures.forEach(sig => {
      const item = document.createElement('div');
      item.className = 's-item';
      const img = document.createElement('img');
      img.src = sig.dataUrl;
      img.title = 'استخدام التوقيع';
      img.addEventListener('click', () => {
        if (!state.doc || !state.doc.pages.length) { toast('افتح مستند فيه صفحة الأول'); return; }
        if (!state.pageIndex && !App.currentPage()) { toast('اختار صفحة'); return; }
        go('editor');
        if (App.renderEditor) App.renderEditor();
        if (App.startSignPlacement) App.startSignPlacement(sig.dataUrl);
      });
      const del = document.createElement('button');
      del.className = 's-del';
      del.textContent = '×';
      del.addEventListener('click', async e => {
        e.stopPropagation();
        await DB.delSig(sig.id);
        renderSigs();
      });
      item.appendChild(img);
      item.appendChild(del);
      wrap.appendChild(item);
    });
  }

  function initExport() {
    document.querySelectorAll('#exportType .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#exportType .seg-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        exportType = b.dataset.type;
        $('pdfOptions').classList.toggle('hidden', exportType !== 'pdf');
      });
    });
    document.querySelectorAll('#exportQuality .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#exportQuality .seg-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        exportQuality = { q: parseFloat(b.dataset.q), max: parseInt(b.dataset.max, 10) };
      });
    });
    document.querySelectorAll('#exportSize .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#exportSize .seg-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        exportSize = b.dataset.size;
      });
    });
    $('exportPasswordOn').addEventListener('change', e => {
      $('passwordFields').classList.toggle('hidden', !e.target.checked);
    });
    $('btnDoExport').addEventListener('click', doExport);

    // أدوات
    $('btnMergePick').addEventListener('click', () => $('mergeInput').click());
    $('mergeInput').addEventListener('change', e => {
      state.mergeFiles = state.mergeFiles.concat(Array.from(e.target.files || []));
      e.target.value = '';
      renderMergeList();
    });
    $('btnMergeGo').addEventListener('click', doMerge);

    $('btnSplitPick').addEventListener('click', () => $('splitInput').click());
    $('splitInput').addEventListener('change', e => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      if (f) pickSplit(f);
    });
    document.querySelectorAll('#splitEvery .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#splitEvery .seg-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        $('splitRanges').value = '';
      });
    });
    $('btnSplitGo').addEventListener('click', doSplit);

    $('btnCompressPick').addEventListener('click', () => $('compressInput').click());
    $('compressInput').addEventListener('change', e => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      if (f) pickCompress(f);
    });
    document.querySelectorAll('#compressLevel .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#compressLevel .seg-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
      });
    });
    $('btnCompressGo').addEventListener('click', doCompress);

    $('btnProtectPick').addEventListener('click', () => $('protectInput').click());
    $('protectInput').addEventListener('change', e => {
      const f = (e.target.files || [])[0];
      e.target.value = '';
      if (f) pickProtect(f);
    });
    $('btnProtectGo').addEventListener('click', doProtect);

    $('btnWordGo').addEventListener('click', doWord);

    $('btnSignClear').addEventListener('click', setupPad);
    $('btnSignSave').addEventListener('click', saveSignature);
    bindPad();
    setTimeout(setupPad, 300);
    window.addEventListener('resize', () => { if ($('screen-tools').classList.contains('active')) setupPad(); });

    App._showToolPanel = showToolPanel;
    App.renderSigs = renderSigs;
  }

  App.initExport = initExport;
})();
