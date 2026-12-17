/* معالجة دفعات كبيرة (مئات الملفات وآلاف الصفحات): بناء PDF على قطع، تجميع، وطباعة.
   مفيش سقف عدد. كل صفحة بتتحرر من الذاكرة بعد ما تتكتب، والملفات الفاشلة بتتخطى. */
(function () {
  'use strict';

  const { state, $, toast } = App;

  const CHUNK = 30;          // ملفات في القطعة قبل ما نسمح للواجهة تتنفس
  const CHUNK_PAGES = 150;   // صفحات في ملف القطعة قبل ما نحفظه ونتحرر من الذاكرة
  let stopRequested = false;
  let running = false;

  const sleep = ms => new Promise(r => setTimeout(r, ms || 0));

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
    const old = box.querySelector('#batchActions');
    if (old) old.remove();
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

  async function loadDocById(id) {
    if (state.doc && state.doc.id === id) return state.doc;
    const raw = await DB.getDoc(id);
    if (!raw) throw new Error('المستند غير موجود');
    if (raw.locked && window.VaultLock) return await VaultLock.openDoc(raw);
    return raw;
  }

  // يبني PDF من قائمة مستندات، على قطع، ويتخطى الفاشل
  async function buildPdfFromDocs(ids, opts) {
    const o = opts || {};
    const maxDim = o.maxDim || 1600;
    const quality = o.quality || 0.8;
    const chunkPages = o.chunkPages || CHUNK_PAGES;
    const { PDFDocument } = window.PDFLib;
    const failed = [];
    const chunks = [];
    let pages = 0;
    let inChunk = 0;
    let out = await PDFDocument.create();
    let peakHeap = 0;
    const heap = () => {
      if (!performance.memory) return 0;
      const mb = Math.round(performance.memory.usedJSHeapSize / 1048576);
      if (mb > peakHeap) peakHeap = mb;
      return mb;
    };
    const total = ids.length;
    stopRequested = false;
    running = true;
    show(o.title || 'جاري تجهيز الملف', total);

    const flush = async () => {
      if (!inChunk) return;
      const bytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
      chunks.push(new Blob([bytes], { type: 'application/pdf' }));
      inChunk = 0;
      out = null;
      await sleep(0);
      heap();
      out = await PDFDocument.create();
    };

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
          inChunk++;
          canvas.width = 0;
          canvas.height = 0;
          if (inChunk >= chunkPages) await flush();
        }
      } catch (e) {
        failed.push({ id: ids[i], name: (doc && doc.name) || 'مستند', reason: e.message || 'خطأ' });
      }
      progress(i + 1, total, 'صفحات: ' + pages + ' · ذاكرة: ' + heap() + ' ميجا' +
        (failed.length ? ' · فشل: ' + failed.length : ''));
      if ((i + 1) % CHUNK === 0) await sleep(0);
    }

    if (inChunk) {
      const bytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
      chunks.push(new Blob([bytes], { type: 'application/pdf' }));
      out = null;
    }

    running = false;
    return { chunks, pages, failed, stopped: stopRequested, total, peakHeap };
  }

  // يجمع قطع PDF في ملف واحد بـqpdf
  async function joinChunks(chunks) {
    if (chunks.length === 1) return chunks[0];
    try {
      const mod = await PDFOps.loadQpdf();
      const names = [];
      for (let i = 0; i < chunks.length; i++) {
        const bytes = new Uint8Array(await chunks[i].arrayBuffer());
        const name = '/chunk-' + i + '.pdf';
        mod.FS.writeFile(name, bytes);
        names.push(name);
      }
      mod.callMain(['--empty', '--pages'].concat(names.flatMap(n => [n, '1-z']), ['--', '/joined.pdf']));
      const outBytes = mod.FS.readFile('/joined.pdf');
      names.forEach(n => { try { mod.FS.unlink(n); } catch (e) { } });
      try { mod.FS.unlink('/joined.pdf'); } catch (e) { }
      if (!outBytes || !outBytes.length) throw new Error('ملف مجمّع فارغ');
      return new Blob([outBytes], { type: 'application/pdf' });
    } catch (e) {
      console.warn('join failed', e);
      return null;
    }
  }

  function printBlobInFrame(blob) {
    const url = URL.createObjectURL(blob);
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;width:1px;height:1px;left:-9999px;opacity:0';
    iframe.src = url;
    document.body.appendChild(iframe);
    return { url, iframe };
  }

  function doPrint(handle) {
    try {
      handle.iframe.contentWindow.focus();
      handle.iframe.contentWindow.print();
      return true;
    } catch (e) {
      return false;
    }
  }

  function stagedPrint(chunks) {
    const box = ui();
    box.classList.remove('hidden');
    box.querySelector('#batchTitle').textContent = 'الطباعة على مراحل';
    box.querySelector('#batchCount').textContent = chunks.length + ' مراحل';
    box.querySelector('#batchStop').classList.add('hidden');
    box.querySelector('#batchNote').textContent = 'الملف كبير على طبعة واحدة في المتصفح. اطبع مرحلة مرحلة بالترتيب.';
    const old = box.querySelector('#batchActions');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'batchActions';
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%;max-height:44vh;overflow:auto';
    chunks.forEach((chunk, i) => {
      const btn = document.createElement('button');
      btn.className = 'btn-sm' + (i === 0 ? ' primary' : '');
      btn.textContent = 'طباعة المرحلة ' + (i + 1) + ' من ' + chunks.length;
      btn.addEventListener('click', async () => {
        const h = printBlobInFrame(chunk);
        await sleep(700);
        const ok = doPrint(h);
        btn.classList.remove('primary');
        btn.textContent = (ok ? '✓ ' : '') + 'إعادة طباعة المرحلة ' + (i + 1);
        box.querySelector('#batchBar').style.width = Math.round(((i + 1) / chunks.length) * 100) + '%';
        setTimeout(() => { try { URL.revokeObjectURL(h.url); h.iframe.remove(); } catch (e) { } }, 120000);
      });
      wrap.appendChild(btn);
    });
    box.querySelector('.overlay-box').insertBefore(wrap, box.querySelector('#batchClose').parentElement);
    box.querySelector('#batchClose').classList.remove('hidden');
  }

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

    let finalBlob = result.chunks.length === 1 ? result.chunks[0] : null;
    if (!finalBlob) {
      const box = ui();
      box.querySelector('#batchTitle').textContent = 'جاري تجميع الملف';
      box.querySelector('#batchNote').textContent = 'تجميع ' + result.chunks.length + ' قطعة في ملف واحد...';
      finalBlob = await joinChunks(result.chunks);
    }

    const failedNote = result.failed.length ? result.failed.length + ' ملف فشل واتخطى. ' : '';
    const stopNote = result.stopped ? 'تم الإيقاف بعد ' + result.pages + ' صفحة. ' : '';

    if (!finalBlob) {
      if (window.__batchPrintHook) {
        window.__batchPrintHook({ pages: result.pages, failed: result.failed, printed: false, staged: result.chunks.length });
      }
      stagedPrint(result.chunks);
      toast('الملف كبير: اطبع على ' + result.chunks.length + ' مراحل');
      return { pages: result.pages, failed: result.failed, staged: result.chunks.length };
    }

    const handle = printBlobInFrame(finalBlob);
    await sleep(800);
    const printed = doPrint(handle);
    if (window.__batchPrintHook) window.__batchPrintHook({ pages: result.pages, failed: result.failed, printed });
    finish(
      printed ? 'تم إرسال ' + result.pages + ' صفحة للطباعة' : 'الملف جاهز للطباعة',
      stopNote + failedNote + (printed
        ? 'لو نافذة الطباعة مظهرتش، اضغط «افتح الملف للطباعة».'
        : 'اضغط «افتح الملف للطباعة» واطبعه من العارض.'),
      [
        { label: 'افتح الملف للطباعة', primary: true, onClick: () => { window.open(handle.url, '_blank'); } },
        { label: 'حفظ الملف', onClick: () => App.downloadBlob(finalBlob, 'print-' + result.pages + '.pdf') }
      ]
    );
    setTimeout(() => { try { URL.revokeObjectURL(handle.url); handle.iframe.remove(); } catch (e) { } }, 180000);
    toast('تم تجهيز ' + result.pages + ' صفحة من ' + ids.length + ' ملف');
    return { pages: result.pages, failed: result.failed, printed };
  }

  // دمج ملفات مرفوعة (PDF/صور) بلا حد، على قطع
  async function mergeFiles(files, opts) {
    const { PDFDocument } = window.PDFLib;
    const failed = [];
    const chunks = [];
    let pages = 0;
    let inChunk = 0;
    let out = await PDFDocument.create();
    stopRequested = false;
    show('جاري الدمج', files.length);

    const flush = async () => {
      if (!inChunk) return;
      const bytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
      chunks.push(new Blob([bytes], { type: 'application/pdf' }));
      inChunk = 0;
      out = null;
      await sleep(0);
      out = await PDFDocument.create();
    };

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
          inChunk += copied.length;
        } else {
          const img = await out.embedJpg(bytes).catch(() => out.embedPng(bytes));
          const dims = await PDFOps.imageDims(bytes);
          const page = out.addPage([dims.w * 0.75, dims.h * 0.75]);
          page.drawImage(img, { x: 0, y: 0, width: dims.w * 0.75, height: dims.h * 0.75 });
          pages++;
          inChunk++;
        }
        if (inChunk >= CHUNK_PAGES) await flush();
      } catch (e) {
        failed.push({ name: file.name, reason: e.message || 'خطأ' });
      }
      progress(i + 1, files.length, 'صفحات: ' + pages + (failed.length ? ' · فشل: ' + failed.length : ''));
      if ((i + 1) % CHUNK === 0) await sleep(0);
    }
    if (inChunk) {
      const bytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
      chunks.push(new Blob([bytes], { type: 'application/pdf' }));
      out = null;
    }

    let blob = chunks.length === 1 ? chunks[0] : await joinChunks(chunks);
    if (!blob) {
      // ما قدرناش نجمع: نرجع ZIP بالقطع
      const entries = [];
      for (let i = 0; i < chunks.length; i++) {
        entries.push({ name: 'part-' + (i + 1) + '.pdf', bytes: new Uint8Array(await chunks[i].arrayBuffer()) });
      }
      blob = PDFOps.zipFiles(entries);
      return { blob, pages, failed, stopped: stopRequested, zipped: true, parts: chunks.length };
    }
    return { blob, pages, failed, stopped: stopRequested };
  }

  window.Batch = {
    buildPdfFromDocs, printDocs, mergeFiles, joinChunks, progress, finish, show, ui,
    isRunning: () => running,
    requestStop: () => { stopRequested = true; }
  };
})();
