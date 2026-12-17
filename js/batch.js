/* معالجة دفعات كبيرة (مئات الملفات): بناء PDF أو طباعة على قطع، مع تقدّم وإيقاف.
   مفيش سقف عدد. كل مستند بيتعالج لوحده وبيتحرر من الذاكرة بعده. */
(function () {
  'use strict';

  const { state, $, toast } = App;

  const CHUNK = 30;          // عدد الملفات في القطعة قبل ما نسمح للواجهة تتنفس
  let stopRequested = false;
  let running = false;

  function ui() {
    let box = document.getElementById('batchUI');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'batchUI';
    box.className = 'overlay hidden';
    box.style.zIndex = 140;
    box.innerHTML =
      '<div class="overlay-box" style="text-align:right">' +
      '  <div id="batchTitle" style="font-weight:800;font-size:16px;color:#0a1622">جاري المعالجة</div>' +
      '  <div id="batchCount" style="font-size:13px;color:#43586a">0 من 0</div>' +
      '  <div class="bar" style="width:100%"><div id="batchBar" style="width:0%"></div></div>' +
      '  <div id="batchNote" class="hint" style="text-align:right"></div>' +
      '  <div class="row-2" style="width:100%">' +
      '    <button id="batchStop" class="btn-sm" style="color:#c0392b">إيقاف</button>' +
      '    <button id="batchClose" class="btn-sm primary hidden">تم</button>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(box);
    box.querySelector('#batchStop').addEventListener('click', () => {
      stopRequested = true;
      box.querySelector('#batchNote').textContent = 'جاري الإيقاف بعد الملف الحالي...';
    });
    box.querySelector('#batchClose').addEventListener('click', () => box.classList.add('hidden'));
    return box;
  }

  function show(title, total) {
    const box = ui();
    box.classList.remove('hidden');
    box.querySelector('#batchTitle').textContent = title;
    box.querySelector('#batchCount').textContent = '0 من ' + total;
    box.querySelector('#batchBar').style.width = '0%';
    box.querySelector('#batchNote').textContent = '';
    box.querySelector('#batchStop').classList.remove('hidden');
    box.querySelector('#batchClose').classList.add('hidden');
  }

  function progress(done, total, note) {
    const box = ui();
    box.querySelector('#batchCount').textContent = done + ' من ' + total;
    box.querySelector('#batchBar').style.width = Math.round((done / total) * 100) + '%';
    if (note) box.querySelector('#batchNote').textContent = note;
  }

  function finish(title, note, actions) {
    const box = ui();
    box.querySelector('#batchTitle').textContent = title;
    box.querySelector('#batchNote').textContent = note || '';
    box.querySelector('#batchStop').classList.add('hidden');
    box.querySelector('#batchClose').classList.remove('hidden');
    const old = box.querySelector('#batchActions');
    if (old) old.remove();
    if (actions && actions.length) {
      const row = document.createElement('div');
      row.id = 'batchActions';
      row.className = 'row-2';
      row.style.width = '100%';
      actions.forEach(a => {
        const btn = document.createElement('button');
        btn.className = 'btn-sm' + (a.primary ? ' primary' : '');
        btn.textContent = a.label;
        btn.addEventListener('click', a.onClick);
        row.appendChild(btn);
      });
      box.querySelector('.overlay-box').insertBefore(row, box.querySelector('#batchClose').parentElement);
    }
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms || 0));

  async function loadDocById(id) {
    if (state.doc && state.doc.id === id) return state.doc;
    const raw = await DB.getDoc(id);
    if (!raw) throw new Error('المستند غير موجود');
    if (raw.locked && window.VaultLock) return await VaultLock.openDoc(raw);
    return raw;
  }

  // يبني PDF واحد من قائمة مستندات، على قطع، ويتخطى الفاشل
  async function buildPdfFromDocs(ids, opts) {
    const o = opts || {};
    const maxDim = o.maxDim || 1600;
    const quality = o.quality || 0.8;
    const { PDFDocument } = window.PDFLib;
    const out = await PDFDocument.create();
    const failed = [];
    let pages = 0;
    const total = ids.length;
    stopRequested = false;
    running = true;
    show(o.title || 'جاري تجهيز الملف', total);

    for (let i = 0; i < ids.length; i++) {
      if (stopRequested) break;
      let doc = null;
      try {
        doc = await loadDocById(ids[i]);
        if (!doc || !doc.pages || !doc.pages.length) throw new Error('مفيش صفحات');
        for (const pg of doc.pages) {
          if (stopRequested) break;
          const canvas = await App.renderPageCanvas(pg, { maxDim });
          const blob = await Imaging.canvasToBlob(canvas, 'image/jpeg', quality);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const img = await out.embedJpg(bytes);
          const portrait = canvas.height >= canvas.width;
          const pw = portrait ? 595.28 : 841.89;
          const ph = portrait ? 841.89 : 595.28;
          const page = out.addPage([pw, ph]);
          const scale = Math.min(pw / canvas.width, ph / canvas.height);
          const dw = canvas.width * scale;
          const dh = canvas.height * scale;
          page.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
          pages++;
          canvas.width = 0; canvas.height = 0;   // تحرير الذاكرة
        }
      } catch (e) {
        failed.push({ id: ids[i], name: (doc && doc.name) || 'مستند', reason: e.message || 'خطأ' });
      }
      progress(i + 1, total, 'صفحات: ' + pages + (failed.length ? ' · فشل: ' + failed.length : ''));
      if ((i + 1) % CHUNK === 0) await sleep(0);
    }

    const bytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
    const blob = new Blob([bytes], { type: 'application/pdf' });
    running = false;
    return { blob, pages, failed, stopped: stopRequested, total };
  }

  // طباعة: نبني PDF واحد كبير ثم نطبعه من عارض PDF بتاع المتصفح (نافذة طباعة واحدة)
  async function printDocs(ids, opts) {
    if (!ids || !ids.length) { toast('اختار مستند واحد على الأقل'); return; }
    let result;
    try {
      result = await buildPdfFromDocs(ids, Object.assign({ title: 'جاري تجهيز الطباعة' }, opts));
    } catch (e) {
      finish('تعذر التجهيز', e.message || '');
      return;
    }
    if (!result.pages) {
      finish('مفيش صفحات', 'كل الملفات المختارة فشلت');
      return;
    }
    // نطبع الملف الناتج في إطار مخفي: نافذة طباعة واحدة لكل الصفحات
    const url = URL.createObjectURL(result.blob);
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;width:1px;height:1px;left:-9999px;opacity:0';
    iframe.src = url;
    document.body.appendChild(iframe);
    await sleep(700);
    let printed = false;
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
      printed = true;
    } catch (e) {
      printed = false;
    }
    if (window.__batchPrintHook) window.__batchPrintHook({ pages: result.pages, failed: result.failed, printed });
    const actions = [
      { label: 'افتح الملف للطباعة', primary: true, onClick: () => { window.open(url, '_blank'); } },
      { label: 'حفظ الملف', onClick: () => App.downloadBlob(result.blob, 'print-' + result.pages + '.pdf') }
    ];
    finish(
      printed ? 'تم إرسال ' + result.pages + ' صفحة للطباعة' : 'الملف جاهز للطباعة',
      (result.stopped ? 'تم الإيقاف بعد ' + result.pages + ' صفحة. ' : '') +
      (result.failed.length ? result.failed.length + ' ملف فشل واتخطى. ' : '') +
      (printed ? 'لو نافذة الطباعة مظهرتش، اضغط «افتح الملف للطباعة».' : 'اضغط «افتح الملف للطباعة» واطبعه من العارض.'),
      actions
    );
    setTimeout(() => {
      try { URL.revokeObjectURL(url); iframe.remove(); } catch (e) { /* تجاهل */ }
    }, 120000);
    toast('تم تجهيز ' + result.pages + ' صفحة من ' + ids.length + ' ملف');
    return result;
  }

  // دمج ملفات مرفوعة (PDF/صور) بلا حد
  async function mergeFiles(files, opts) {
    const o = opts || {};
    const { PDFDocument } = window.PDFLib;
    const out = await PDFDocument.create();
    const failed = [];
    let pages = 0;
    stopRequested = false;
    show('جاري الدمج', files.length);
    for (let i = 0; i < files.length; i++) {
      if (stopRequested) break;
      const file = files[i];
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (file.type === 'application/pdf' || (bytes[0] === 0x25 && bytes[1] === 0x50)) {
          const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
          const copied = await out.copyPages(src, src.getPageIndices());
          copied.forEach(p => out.addPage(p));
          pages += copied.length;
        } else {
          const img = await out.embedJpg(bytes).catch(() => out.embedPng(bytes));
          const dims = await PDFOps.imageDims(bytes);
          const page = out.addPage([dims.w * 0.75, dims.h * 0.75]);
          page.drawImage(img, { x: 0, y: 0, width: dims.w * 0.75, height: dims.h * 0.75 });
          pages++;
        }
      } catch (e) {
        failed.push({ name: file.name, reason: e.message || 'خطأ' });
      }
      progress(i + 1, files.length, 'صفحات: ' + pages + (failed.length ? ' · فشل: ' + failed.length : ''));
      if ((i + 1) % CHUNK === 0) await sleep(0);
    }
    const bytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
    const blob = new Blob([bytes], { type: 'application/pdf' });
    return { blob, pages, failed, stopped: stopRequested };
  }

  window.Batch = { buildPdfFromDocs, printDocs, mergeFiles, progress, finish, show, ui,
    isRunning: () => running, requestStop: () => { stopRequested = true; } };
})();
