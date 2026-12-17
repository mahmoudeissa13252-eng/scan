/* محرر الصفحة، الفلاتر، OCR، التوقيع، وشبكة الصفحات */
(function () {
  'use strict';

  const { state, $, go, toast, overlay, setOverlayProgress } = App;

  let renderToken = 0;
  let debounceTimer = null;

  function page() { return App.currentPage(); }

  async function renderEditor() {
    const p = page();
    const canvas = $('editorCanvas');
    if (!p) { go('pages'); return; }
    const token = ++renderToken;
    const rendered = await App.renderPageCanvas(p, { maxDim: 1500 });
    if (token !== renderToken) return;
    canvas.width = rendered.width;
    canvas.height = rendered.height;
    canvas.getContext('2d').drawImage(rendered, 0, 0);

    // ضبط موضع طبقة التوقيع فوق الصورة بالضبط
    const stage = $('editorStage');
    const layer = $('signLayer');
    requestAnimationFrame(() => {
      const cr = canvas.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      layer.style.left = (cr.left - sr.left) + 'px';
      layer.style.top = (cr.top - sr.top) + 'px';
      layer.style.width = cr.width + 'px';
      layer.style.height = cr.height + 'px';
    });

    // حالة الفلاتر والمنزلقات
    document.querySelectorAll('#filtersRow .filter-chip').forEach(chip => {
      chip.classList.toggle('active', chip.dataset.filter === (p.filter || 'original'));
    });
    $('adjBrightness').value = p.brightness || 0;
    $('adjContrast').value = p.contrast || 0;
    $('ocrText').value = p.ocrText || '';
    $('ocrPanel').classList.toggle('hidden', !(p.ocrText));
  }

  function scheduleRender() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(renderEditor, 180);
  }

  function setFilter(filter) {
    const p = page();
    if (!p) return;
    p.filter = filter;
    document.querySelectorAll('#filtersRow .filter-chip').forEach(chip => {
      chip.classList.toggle('active', chip.dataset.filter === filter);
    });
    scheduleRender();
    App.updateThumb(p);
    App.saveDocSoon();
  }

  function setAdjust(brightness, contrast) {
    const p = page();
    if (!p) return;
    p.brightness = brightness;
    p.contrast = contrast;
    scheduleRender();
    clearTimeout(p._adjTimer);
    p._adjTimer = setTimeout(() => {
      App.updateThumb(p);
      App.saveDocSoon();
    }, 700);
  }

  async function rotatePage() {
    const p = page();
    if (!p) return;
    p.rotation = ((p.rotation || 0) + 90) % 360;
    await renderEditor();
    await App.updateThumb(p);
    App.saveDocSoon();
  }

  async function recropPage() {
    const p = page();
    if (!p) return;
    const img = await Imaging.loadImageFromBlob(p.srcBlob);
    const full = Imaging.canvasFromImage(img);
    const previewScale = Math.min(1, 1400 / Math.max(full.width, full.height));
    const preview = document.createElement('canvas');
    preview.width = Math.round(full.width * previewScale);
    preview.height = Math.round(full.height * previewScale);
    preview.getContext('2d').drawImage(full, 0, 0, preview.width, preview.height);

    state.crop = { blob: p.srcBlob, full, preview, scale: previewScale, corners: null, replacePage: p };
    state.cropQueue = [];
    go('crop');
    if (App.setupCropForReplace) App.setupCropForReplace();
  }

  async function deletePage() {
    const p = page();
    if (!p) return;
    if (!confirm('حذف الصفحة دي؟')) return;
    const i = state.doc.pages.indexOf(p);
    App.removePageAt(i);
    if (!state.doc.pages.length) { go('pages'); return; }
    state.pageIndex = Math.min(state.pageIndex, state.doc.pages.length - 1);
    renderEditor();
  }

  // ================= OCR =================
  async function runOcr() {
    const p = page();
    if (!p) return;
    const panel = $('ocrPanel');
    panel.classList.remove('hidden');
    const prog = $('ocrProgress');
    prog.classList.remove('hidden');
    $('ocrBar').style.width = '0%';
    $('ocrProgressText').textContent = 'جاري تجهيز محرك القراءة...';
    try {
      const canvas = await App.renderPageCanvas(p, { maxDim: 2400 });
      const res = await OCR.recognize(canvas, 'ara+eng', m => {
        if (m.status === 'loading tesseract core' || m.status === 'initializing tesseract') {
          $('ocrProgressText').textContent = 'جاري تحميل محرك القراءة...';
        } else if (m.status === 'loading language traineddata') {
          $('ocrProgressText').textContent = 'جاري تحميل بيانات اللغة...';
        } else if (m.status === 'recognizing text') {
          const pct = Math.round((m.progress || 0) * 100);
          $('ocrBar').style.width = pct + '%';
          $('ocrProgressText').textContent = 'جاري قراءة النص ' + pct + '%';
        }
      });
      p.ocrText = res.text || '';
      // نحفظ مواضع الكلمات منسوبة لأبعاد الصورة عشان نبني طبقة نص مخفية وقت التصدير
      p.ocrWords = (res.words || []).map(w => ({
        t: w.t,
        x0: w.x0 / canvas.width, y0: w.y0 / canvas.height,
        x1: w.x1 / canvas.width, y1: w.y1 / canvas.height
      }));
      $('ocrText').value = p.ocrText;
      $('ocrBar').style.width = '100%';
      $('ocrProgressText').textContent = p.ocrText ? 'تم استخراج النص (' + p.ocrText.split(/\s+/).filter(Boolean).length + ' كلمة)' : 'مفيش نص واضح في الصفحة';
      prog.classList.add('hidden');
      App.saveDocSoon();
      await App.updateThumb(p);
    } catch (e) {
      console.error(e);
      $('ocrProgressText').textContent = 'تعذر استخراج النص: ' + (e.message || '');
      toast('تعذر استخراج النص');
    }
  }

  // ================= التوقيع =================
  async function startSignPlacement(dataUrl) {
    const p = page();
    if (!p) return;
    const layer = $('signLayer');
    const box = $('signBox');
    const img = $('signImg');
    img.src = dataUrl;
    layer.classList.remove('hidden');
    const w = 0.34, x = 0.58, y = 0.78;
    state.placingSign = { dataUrl, x, y, w };
    applySignBox();
    App.setTopActions([
      { label: '✓', title: 'اعتماد التوقيع', onClick: confirmSign },
      { label: '✕', title: 'إلغاء', onClick: cancelSign }
    ]);
    bindSignDrag();
    function applySignBox() {
      const s = state.placingSign;
      box.style.left = (s.x * 100) + '%';
      box.style.top = (s.y * 100) + '%';
      box.style.width = (s.w * 100) + '%';
      box.style.height = 'auto';
    }
    function confirmSign() {
      p.signs = p.signs || [];
      p.signs.push({ dataUrl: state.placingSign.dataUrl, x: state.placingSign.x, y: state.placingSign.y, w: state.placingSign.w });
      state.placingSign = null;
      layer.classList.add('hidden');
      App.setTopActions([]);
      App.saveDocSoon();
      renderEditor();
      App.updateThumb(p);
      toast('تم إضافة التوقيع');
    }
    function cancelSign() {
      state.placingSign = null;
      layer.classList.add('hidden');
      App.setTopActions([]);
    }
  }

  function bindSignDrag() {
    const box = $('signBox');
    const handle = $('signHandle');
    const layer = $('signLayer');
    let mode = null, startX = 0, startY = 0, start = null;

    function norm(evt) {
      const r = layer.getBoundingClientRect();
      return { x: (evt.clientX - r.left) / r.width, y: (evt.clientY - r.top) / r.height };
    }

    box.addEventListener('pointerdown', e => {
      if (e.target === handle) return;
      e.preventDefault();
      mode = 'move';
      const n = norm(e);
      start = { ...state.placingSign };
      startX = n.x; startY = n.y;
      box.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      e.stopPropagation();
      mode = 'resize';
      const n = norm(e);
      start = { ...state.placingSign };
      startX = n.x;
      handle.setPointerCapture(e.pointerId);
    });
    const move = e => {
      if (!mode || !state.placingSign) return;
      const n = norm(e);
      if (mode === 'move') {
        state.placingSign.x = Math.max(0, Math.min(1 - state.placingSign.w, start.x + (n.x - startX)));
        state.placingSign.y = Math.max(0, Math.min(1, start.y + (n.y - startY)));
      } else {
        state.placingSign.w = Math.max(0.08, Math.min(0.9, start.w + (n.x - startX)));
      }
      const s = state.placingSign;
      box.style.left = (s.x * 100) + '%';
      box.style.top = (s.y * 100) + '%';
      box.style.width = (s.w * 100) + '%';
    };
    const end = () => { mode = null; };
    box.addEventListener('pointermove', move);
    handle.addEventListener('pointermove', move);
    box.addEventListener('pointerup', end);
    handle.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
    handle.addEventListener('pointercancel', end);
  }

  async function askSign() {
    const sigs = state.signatures.length ? state.signatures : await DB.allSigs();
    state.signatures = sigs;
    if (!sigs.length) {
      toast('ارسم توقيعك الأول من الأدوات ← توقيع');
      go('tools');
      App.showToolPanel('sign');
      return;
    }
    startSignPlacement(sigs[0].dataUrl);
  }

  // ================= شبكة الصفحات =================
  async function renderPages() {
    const grid = $('pagesGrid');
    const empty = $('pagesEmpty');
    const info = $('pagesInfo');
    const pages = state.doc ? state.doc.pages : [];
    grid.innerHTML = '';
    empty.classList.toggle('hidden', pages.length > 0);
    info.textContent = pages.length ? (state.doc.name || 'مستند') + ' · ' + pages.length + ' صفحة' : 'لا توجد صفحات';

    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (!p.thumb) p.thumb = await App.makeThumb(p);
      const card = document.createElement('div');
      card.className = 'page-card';

      const img = document.createElement('img');
      img.className = 'thumb';
      img.src = p.thumb;
      img.alt = 'صفحة ' + (i + 1);
      img.addEventListener('click', () => {
        state.pageIndex = i;
        go('editor');
        renderEditor();
      });

      const num = document.createElement('div');
      num.className = 'num';
      num.textContent = i + 1;

      if (p.ocrText) {
        const badge = document.createElement('div');
        badge.className = 'ocr-badge';
        badge.textContent = 'نص مستخرج';
        card.appendChild(badge);
      }

      const actions = document.createElement('div');
      actions.className = 'pactions';
      const mkBtn = (label, title, fn) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.title = title;
        b.addEventListener('click', fn);
        return b;
      };
      actions.appendChild(mkBtn('→', 'تحريك لليمين', () => { App.movePage(i, i - 1); renderPages(); }));
      actions.appendChild(mkBtn('←', 'تحريك لليسار', () => { App.movePage(i, i + 1); renderPages(); }));
      actions.appendChild(mkBtn('↻', 'تدوير', async () => {
        p.rotation = ((p.rotation || 0) + 90) % 360;
        await App.updateThumb(p);
        renderPages();
      }));
      actions.appendChild(mkBtn('✕', 'حذف', () => {
        if (!confirm('حذف الصفحة ' + (i + 1) + '؟')) return;
        App.removePageAt(i);
        renderPages();
      }));

      card.appendChild(img);
      card.appendChild(num);
      card.appendChild(actions);
      grid.appendChild(card);
    }
    App.refreshHome();
  }

  function initEdit() {
    document.querySelectorAll('#filtersRow .filter-chip').forEach(chip => {
      chip.addEventListener('click', () => setFilter(chip.dataset.filter));
    });
    $('adjBrightness').addEventListener('input', e => setAdjust(parseInt(e.target.value, 10), parseInt($('adjContrast').value, 10)));
    $('adjContrast').addEventListener('input', e => setAdjust(parseInt($('adjBrightness').value, 10), parseInt(e.target.value, 10)));
    $('btnPageRotate').addEventListener('click', rotatePage);
    $('btnPageRecrop').addEventListener('click', recropPage);
    $('btnPageOcr').addEventListener('click', runOcr);
    $('btnPageSign').addEventListener('click', askSign);
    $('btnPageDelete').addEventListener('click', deletePage);
    $('btnOcrCopy').addEventListener('click', async () => {
      const text = $('ocrText').value || '';
      try { await navigator.clipboard.writeText(text); toast('تم نسخ النص'); }
      catch (e) { $('ocrText').select(); document.execCommand('copy'); toast('تم نسخ النص'); }
    });
    $('btnOcrRerun').addEventListener('click', runOcr);
    $('btnOcrClose').addEventListener('click', () => $('ocrPanel').classList.add('hidden'));
    $('btnAddPage').addEventListener('click', () => { go('camera'); App.startCamera(); });
    $('btnPagesScan').addEventListener('click', () => { go('camera'); App.startCamera(); });
    $('btnGoExport').addEventListener('click', () => {
      if (!state.doc || !state.doc.pages.length) { toast('مفيش صفحات للتصدير'); return; }
      go('export');
    });
    $('btnDocRename').addEventListener('click', () => {
      if (!state.doc) return;
      const name = prompt('اسم المستند', state.doc.name || 'مستند');
      if (name && name.trim()) {
        state.doc.name = name.trim();
        App.saveDocSoon();
        renderPages();
        App.refreshHome();
      }
    });
    $('btnDocClear').addEventListener('click', () => {
      if (!confirm('بدء مستند جديد؟ المستند الحالي هيتحفظ في ملفاتي.')) return;
      App.newDoc();
      App.saveDocSoon();
      renderPages();
      App.refreshHome();
      go('home');
    });

    App._renderPages = renderPages;
    App.renderEditor = renderEditor;
    App.startSignPlacement = startSignPlacement;
  }

  App.initEdit = initEdit;
})();
