/* نواة التطبيق: الحالة، التنقل، التخزين، رسم الصفحات */
(function () {
  'use strict';

  const state = {
    doc: null,
    pageIndex: 0,
    filter: 'original',
    brightness: 0,
    contrast: 0,
    lastResult: null,
    installPrompt: null,
    signatures: [],
    cropQueue: [],
    crop: null,
    camStream: null,
    camFacing: 'environment',
    camShots: 0,
    camTorch: false,
    placingSign: null,
    mergeFiles: [],
    splitBlob: null,
    splitCount: 0,
    compressBlob: null,
    protectBlob: null,
    busy: false
  };

  const $ = id => document.getElementById(id);

  const els = {
    boot: $('boot'), bootBar: $('bootBar'), bootMsg: $('bootMsg'), bootOffline: $('bootOffline'),
    topbar: $('topbar'), btnBack: $('btnBack'), topTitle: $('topTitle'), topActions: $('topActions'),
    main: $('main'), tabbar: $('tabbar'),
    toast: $('toast'), overlay: $('overlay'), overlayText: $('overlayText'), overlayBar: $('overlayBar'),
    galleryInput: $('galleryInput'), pdfInput: $('pdfInput'), cameraFallbackInput: $('cameraFallbackInput')
  };

  const TITLES = {
    home: 'ماسح النجوم', camera: 'التصوير', crop: 'قص الحواف', editor: 'تعديل الصفحة',
    pages: 'الصفحات', export: 'تصدير المستند', tools: 'أدوات PDF', docs: 'ملفاتي'
  };
  const TAB_OF = { home: 'home', camera: 'camera', pages: 'pages', tools: 'tools', docs: 'docs', export: 'pages', editor: 'pages' };

  let navStack = ['home'];

  // ===== أدوات مساعدة =====
  let toastTimer = null;
  function toast(msg, ms) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms || 2600);
  }

  function overlay(show, text, pct) {
    els.overlay.classList.toggle('hidden', !show);
    if (text) els.overlayText.textContent = text;
    els.overlayBar.style.width = pct === undefined ? '0%' : Math.round(pct * 100) + '%';
  }

  function setOverlayProgress(pct, text) {
    els.overlayBar.style.width = Math.round(Math.max(0, Math.min(1, pct)) * 100) + '%';
    if (text) els.overlayText.textContent = text;
  }

  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 4000);
  }

  async function shareBlob(blob, name, title) {
    let file;
    try {
      file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    } catch (e) {
      downloadBlob(blob, name);
      return 'downloaded';
    }
    if (navigator.share && navigator.canShare) {
      let can = false;
      try { can = navigator.canShare({ files: [file] }); } catch (e) { can = false; }
      if (can) {
        try {
          await navigator.share({ files: [file], title: title || name });
          return 'shared';
        } catch (e) {
          if (e && e.name === 'AbortError') return 'cancelled';
        }
      }
    }
    downloadBlob(blob, name);
    return 'downloaded';
  }

  function formatBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' بايت';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' كيلو';
    return (n / (1024 * 1024)).toFixed(2) + ' ميجا';
  }

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  // ===== التنقل =====
  function renderPagesGrid() { if (App._renderPages) App._renderPages(); }
  function showToolPanel(t) { if (App._showToolPanel) App._showToolPanel(t); }
  function stopCamera() { if (App._stopCamera) App._stopCamera(); }

  function go(name, opts) {
    const options = opts || {};
    if (!options.replace) {
      if (navStack[navStack.length - 1] !== name) navStack.push(name);
    } else {
      navStack[navStack.length - 1] = name;
    }
    showScreen(name);
  }

  function back() {
    if (navStack.length > 1) navStack.pop();
    showScreen(navStack[navStack.length - 1]);
  }

  function showScreen(name) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    const el = $('screen-' + name);
    if (el) el.classList.add('active');
    els.topTitle.textContent = TITLES[name] || 'الماسح';
    els.btnBack.classList.toggle('invisible', navStack.length <= 1);
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === TAB_OF[name]));
    if (name !== 'camera') stopCamera();
    if (name === 'pages') renderPagesGrid();
    if (name === 'docs') { if (App._renderDocs) App._renderDocs(); else renderDocsList(); }
    if (name === 'home') refreshHome();
    if (name === 'tools') showToolPanel('merge');
    window.scrollTo(0, 0);
  }

  function setTopActions(buttons) {
    els.topActions.innerHTML = '';
    (buttons || []).forEach(b => {
      const btn = document.createElement('button');
      btn.className = 'icon-btn';
      btn.textContent = b.label;
      btn.title = b.title || b.label;
      btn.addEventListener('click', b.onClick);
      els.topActions.appendChild(btn);
    });
  }

  // ===== المستند =====
  function newDoc(name) {
    state.doc = {
      id: uid('doc'),
      name: name || 'مستند',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pages: []
    };
    state.pageIndex = 0;
    return state.doc;
  }

  function ensureDoc() {
    if (!state.doc) newDoc();
    return state.doc;
  }

  let saveTimer = null;
  function saveDocSoon() {
    if (!state.doc) return;
    state.doc.updatedAt = Date.now();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        const sealed = window.VaultLock ? await VaultLock.sealDoc(state.doc) : state.doc;
        await DB.saveDoc(sealed);
        await DB.setMeta('lastDocId', state.doc.id);
      } catch (e) {
        console.warn('save failed', e);
      }
    }, 700);
  }

  async function loadDoc(id) {
    const raw = await DB.getDoc(id);
    if (!raw) return false;
    try {
      state.doc = window.VaultLock ? await VaultLock.openDoc(raw) : raw;
    } catch (e) {
      state.doc = raw.locked ? null : raw;
      if (raw.locked) toast('المكتبة مقفولة، افتحها بكلمة السر الأول');
      return false;
    }
    state.pageIndex = 0;
    return true;
  }

  function currentPage() {
    if (!state.doc || !state.doc.pages.length) return null;
    const i = Math.max(0, Math.min(state.pageIndex, state.doc.pages.length - 1));
    return state.doc.pages[i];
  }

  function addPage(page) {
    ensureDoc();
    state.doc.pages.push(page);
    state.pageIndex = state.doc.pages.length - 1;
    saveDocSoon();
    return page;
  }

  function removePageAt(i) {
    if (!state.doc) return;
    state.doc.pages.splice(i, 1);
    state.pageIndex = Math.max(0, Math.min(state.pageIndex, state.doc.pages.length - 1));
    saveDocSoon();
  }

  function movePage(from, to) {
    if (!state.doc) return;
    const pages = state.doc.pages;
    if (to < 0 || to >= pages.length) return;
    const [p] = pages.splice(from, 1);
    pages.splice(to, 0, p);
    saveDocSoon();
  }

  function makePage(srcBlob, extra) {
    return Object.assign({
      id: uid('pg'),
      srcBlob,
      filter: 'original',
      brightness: 0,
      contrast: 0,
      rotation: 0,
      ocrText: '',
      signs: [],
      thumb: ''
    }, extra || {});
  }

  // ===== رسم الصفحة =====
  async function compositeSigns(canvas, signs) {
    if (!signs || !signs.length) return canvas;
    const ctx = canvas.getContext('2d');
    for (const s of signs) {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('توقيع غير صالح'));
        im.src = s.dataUrl;
      });
      const w = canvas.width * s.w;
      const h = w * (img.naturalHeight / img.naturalWidth);
      ctx.drawImage(img, canvas.width * s.x, canvas.height * s.y, w, h);
    }
    return canvas;
  }

  async function renderPageCanvas(page, opts) {
    const o = opts || {};
    const img = await Imaging.loadImageFromBlob(page.srcBlob);
    let canvas = Imaging.canvasFromImage(img);
    if (o.maxDim) canvas = Imaging.scaleCanvas(canvas, o.maxDim);
    if (o.filter !== false) {
      canvas = Imaging.filterCanvas(canvas, page.filter || 'original', page.brightness || 0, page.contrast || 0);
    }
    if (page.rotation) canvas = Imaging.rotateCanvas(canvas, page.rotation);
    if (page.signs && page.signs.length) canvas = await compositeSigns(canvas, page.signs);
    return canvas;
  }

  async function makeThumb(page) {
    const canvas = await renderPageCanvas(page, { maxDim: 360 });
    return canvas.toDataURL('image/jpeg', 0.72);
  }

  async function updateThumb(page) {
    try {
      page.thumb = await makeThumb(page);
      saveDocSoon();
    } catch (e) { /* تجاهل */ }
  }

  // ===== المشاركة / النتيجة =====
  function showResult(container, blob, name, title) {
    state.lastResult = { blob, name };
    container.classList.remove('hidden');
    const kb = formatBytes(blob.size);
    container.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'result-card';
    const head = document.createElement('div');
    head.className = 'result-row';
    head.innerHTML = '<b>تم إنشاء الملف</b><span>' + name + '</span>';
    const size = document.createElement('div');
    size.className = 'result-row';
    size.innerHTML = '<b>الحجم</b><span>' + kb + '</span>';
    const actions = document.createElement('div');
    actions.className = 'row-2';
    const shareBtn = document.createElement('button');
    shareBtn.className = 'btn-sm primary';
    shareBtn.textContent = 'مشاركة';
    shareBtn.addEventListener('click', async () => {
      const r = await shareBlob(blob, name, title);
      if (r === 'downloaded') toast('المشاركة غير متاحة على المتصفح ده، تم حفظ الملف في التنزيلات');
    });
    const dlBtn = document.createElement('button');
    dlBtn.className = 'btn-sm';
    dlBtn.textContent = 'حفظ في الجهاز';
    dlBtn.addEventListener('click', () => {
      downloadBlob(blob, name);
      toast('تم حفظ الملف في التنزيلات');
    });
    actions.appendChild(shareBtn);
    actions.appendChild(dlBtn);
    card.appendChild(head);
    card.appendChild(size);
    card.appendChild(actions);
    container.appendChild(card);
  }

  // ===== التشغيل =====
  async function boot() {
    els.btnBack.addEventListener('click', back);
    document.querySelectorAll('.tab').forEach(t => {
      t.addEventListener('click', () => {
        const tab = t.dataset.tab;
        navStack = [tab];
        showScreen(tab);
      });
    });
    wireHome();
    if (App.initScan) App.initScan();
    if (App.initEdit) App.initEdit();
    if (App.initExport) App.initExport();
    if (App.initLibrary) App.initLibrary();

    // تسجيل service worker
    if ('serviceWorker' in navigator) {
      try { await navigator.serviceWorker.register('sw.js'); } catch (e) { console.warn('SW', e); }
    }

    // تجهيز الأصول للعمل بدون إنترنت
    let ok = true;
    try {
      const res = await Precache.ensure((pct, url) => {
        els.bootBar.style.width = Math.round(pct * 100) + '%';
        els.bootMsg.textContent = 'جاري تجهيز التطبيق للعمل بدون إنترنت ' + Math.round(pct * 100) + '%';
      });
      if (res.failed.length) {
        ok = false;
        els.bootMsg.textContent = 'تعذر تجهيز بعض الملفات (' + res.failed.length + '). افتح الصفحة والنت شغال مرة تانية.';
      }
    } catch (e) {
      ok = false;
    }

    if (ok) {
      els.bootBar.style.width = '100%';
      els.bootMsg.textContent = 'تم';
      els.bootOffline.classList.remove('hidden');
    }

    // فتح آخر مستند (بعد فتح القفل لو مفعّل)
    try {
      if (window.VaultLock) {
        const st = await VaultLock.status();
        if (st.enabled && !st.unlocked) {
          const res = await VaultLock.askPassphrase('unlock');
          if (!res.ok) {
            const dot = $('offlineDot');
            if (dot) { dot.className = 'dot bad'; }
            const t = $('offlineText');
            if (t) t.textContent = 'المكتبة مقفولة، افتحها من «ملفاتي» بكلمة السر';
            toast('المكتبة مقفولة. افتحها من «ملفاتي» عشان تشوف مستنداتك.', 4200);
          }
        }
      }
      const lastId = await DB.getMeta('lastDocId');
      if (lastId) {
        const raw = await DB.getDoc(lastId);
        if (raw && raw.pages && raw.pages.length) {
          state.doc = raw.locked ? null : raw;
        }
      }
    } catch (e) { /* تجاهل */ }

    setTimeout(() => {
      els.boot.classList.add('done');
      els.topbar.classList.remove('hidden');
      els.main.classList.remove('hidden');
      els.tabbar.classList.remove('hidden');
      showScreen('home');
      refreshHome();
      checkOfflineStatus();
    }, ok ? 550 : 1200);
  }

  async function checkOfflineStatus() {
    const dot = $('offlineDot'), text = $('offlineText');
    if (!dot) return;
    dot.className = 'dot busy';
    text.textContent = 'جاري التحقق من التجهيز للعمل بدون إنترنت';
    const missing = await Precache.missing();
    if (!missing.length) {
      dot.className = 'dot ok';
      text.textContent = 'جاهز للعمل بدون إنترنت: كل المكتبات والخطوط مخزّنة على جهازك';
    } else {
      dot.className = 'dot bad';
      text.textContent = 'فيه ' + missing.length + ' ملف مش مخزّن. اضغط إعادة التجهيز والنت شغال.';
    }
  }

  function refreshHome() {
    const card = $('lastDocCard');
    if (!card) return;
    if (state.doc && state.doc.pages.length) {
      card.classList.remove('hidden');
      $('lastDocTitle').textContent = state.doc.name || 'مستند';
      $('lastDocSub').textContent = state.doc.pages.length + ' صفحة · آخر تعديل ' + new Date(state.doc.updatedAt || Date.now()).toLocaleString('ar-EG', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
    } else {
      card.classList.add('hidden');
    }
  }

  function wireHome() {
    $('btnCamera').addEventListener('click', () => { go('camera'); if (App.startCamera) App.startCamera(); });
    $('btnGallery').addEventListener('click', () => els.galleryInput.click());
    $('btnPdfIn').addEventListener('click', () => els.pdfInput.click());
    $('btnResume').addEventListener('click', () => go('pages'));
    $('btnRecache').addEventListener('click', async () => {
      toast('جاري إعادة التجهيز...');
      const res = await Precache.ensure(pct => { });
      await checkOfflineStatus();
      toast(res.failed.length ? 'فيه ملفات مش اتخزنت، جرّب والنت شغال' : 'تم التجهيز بالكامل');
    });
    document.querySelectorAll('#toolsGrid .tool-card').forEach(btn => {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.tool;
        go('tools');
        showToolPanel(tool);
      });
    });
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      state.installPrompt = e;
      const hero = document.querySelector('.home-hero');
      if (hero && !$('btnInstall')) {
        const b = document.createElement('button');
        b.id = 'btnInstall';
        b.className = 'btn-sm primary wide';
        b.textContent = 'تثبيت التطبيق على الشاشة الرئيسية';
        b.addEventListener('click', async () => {
          if (state.installPrompt) {
            state.installPrompt.prompt();
            state.installPrompt = null;
          }
        });
        hero.appendChild(b);
      }
    });
  }

  // ===== ملفاتي =====
  async function renderDocsList() {
    const list = $('docsList'), empty = $('docsEmpty');
    const docs = (await DB.allDocs()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    list.innerHTML = '';
    empty.classList.toggle('hidden', docs.length > 0);
    docs.forEach(doc => {
      const item = document.createElement('div');
      item.className = 'doc-item';
      const info = document.createElement('div');
      info.className = 'd-info';
      const name = document.createElement('div');
      name.className = 'd-name';
      name.textContent = doc.name || 'مستند';
      const sub = document.createElement('div');
      sub.className = 'd-sub';
      sub.textContent = (doc.pages ? doc.pages.length : 0) + ' صفحة · ' + new Date(doc.updatedAt || Date.now()).toLocaleDateString('ar-EG');
      info.appendChild(name);
      info.appendChild(sub);
      const openBtn = document.createElement('button');
      openBtn.className = 'btn-sm primary';
      openBtn.textContent = 'فتح';
      openBtn.addEventListener('click', async () => {
        await loadDoc(doc.id);
        await DB.setMeta('lastDocId', doc.id);
        go('pages');
      });
      const delBtn = document.createElement('button');
      delBtn.className = 'btn-sm';
      delBtn.textContent = 'حذف';
      delBtn.addEventListener('click', async () => {
        if (!confirm('حذف المستند نهائيًا؟')) return;
        await DB.delDoc(doc.id);
        if (state.doc && state.doc.id === doc.id) state.doc = null;
        renderDocsList();
      });
      item.appendChild(info);
      item.appendChild(openBtn);
      item.appendChild(delBtn);
      list.appendChild(item);
    });
  }

  window.App = {
    state, els, $,
    go, back, showScreen, setTopActions, toast, overlay, setOverlayProgress,
    downloadBlob, shareBlob, formatBytes, uid,
    newDoc, ensureDoc, saveDocSoon, loadDoc, currentPage, addPage, removePageAt, movePage, makePage,
    renderPageCanvas, makeThumb, updateThumb, showResult, refreshHome,
    renderPagesGrid: function () { if (App._renderPages) App._renderPages(); },
    showToolPanel: function (t) { if (App._showToolPanel) App._showToolPanel(t); },
    startCamera: function () { if (App._startCamera) App._startCamera(); },
    stopCamera: function () { if (App._stopCamera) App._stopCamera(); },
    checkOfflineStatus,
    boot
  };

  document.addEventListener('DOMContentLoaded', boot);
})();
