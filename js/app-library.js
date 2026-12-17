/* المكتبة، البحث، النسخ الاحتياطي، الطباعة، تنظيم الصفحات، السحب والإفلات، والاختصارات */
(function () {
  'use strict';

  const { state, $, go, toast, overlay, setOverlayProgress } = App;

  // ================= أدوات المكتبة =================
  const PREFIX = 'scanapp-v1-';

  async function getFolders() {
    const f = await DB.getMeta('folders');
    return Array.isArray(f) && f.length ? f : ['عام'];
  }

  async function setFolders(list) { await DB.setMeta('folders', list); }

  function searchBlob(doc) {
    const parts = [doc.name || ''];
    (doc.pages || []).forEach(p => { if (p.ocrText) parts.push(p.ocrText); });
    return parts.join(' \n ').toLowerCase();
  }

  async function renderDocs() {
    const host = $('docsList');
    const empty = $('docsEmpty');
    if (!host) return;
    const folders = await getFolders();
    const docs = (await DB.allDocs()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    // فك نصوص OCR فقط (بدون الصور) عشان البحث يشتغل، ولو المكتبة مقفولة يفشل بهدوء
    if (window.VaultLock) {
      for (const d of docs) {
        if (!d.locked) continue;
        for (const p of d.pages || []) {
          if (p.encOcr && !p.ocrText) {
            try { p.ocrText = await VaultLock.decryptText(p.encOcr); } catch (e) { /* مقفولة */ }
          }
        }
      }
    }

    const q = (state.libQuery || '').trim().toLowerCase();
    const activeFolder = state.libFolder || 'الكل';
    const filtered = docs.filter(d => {
      if (activeFolder !== 'الكل' && (d.folder || 'عام') !== activeFolder) return false;
      if (q && searchBlob(d).indexOf(q) === -1) return false;
      return true;
    });

    host.innerHTML = '';

    // تنبيه الأمان: التخزين على أصل مشترك + دعوة للقفل
    if (window.VaultLock) {
      const st = await VaultLock.status();
      const note = document.createElement('div');
      note.className = 'security-note';
      const txt = document.createElement('div');
      txt.className = 'sn-text';
      txt.innerHTML = st.enabled
        ? '<b>المكتبة مقفولة بكلمة سر.</b> مستنداتك متشفّرة على الجهاز (AES-256-GCM). التطبيق على أصل استضافة مشترك مع مشاريع تانية، والقفل بيمنع أي صفحة تانية تقرا محتواك. لو نسيت كلمة السر، المستندات مش هتفتح تاني.'
        : '<b>تنبيه:</b> التطبيق على أصل استضافة مشترك (نفس الدومين بتاع مشاريع تانية)، وأي صفحة على نفس الدومين تقدر تقرا تخزين المتصفح. اقفل مكتبتك بكلمة سر عشان مستنداتك تتخزن مشفّرة. لو نسيت كلمة السر، المستندات مش هتفتح تاني.';
      const act = document.createElement('button');
      act.className = 'btn-xs primary';
      if (st.enabled) {
        act.textContent = st.unlocked ? 'القفل مفعّل' : 'افتح المكتبة';
        act.addEventListener('click', async () => {
          if (st.unlocked) { toast('المكتبة مفتوحة'); return; }
          const r = await VaultLock.askPassphrase('unlock');
          if (r.ok) renderDocs();
        });
      } else {
        act.textContent = 'اقفل المكتبة';
        act.addEventListener('click', async () => {
          const r = await VaultLock.askPassphrase('setup');
          if (!r.ok) return;
          const all = await DB.allDocs();
          let n = 0;
          for (const d of all) { if (!d.locked) { await DB.saveDoc(await VaultLock.sealDoc(d)); n++; } }
          toast('اتقفلت المكتبة وتشفّر ' + n + ' مستند');
          renderDocs();
        });
      }
      note.appendChild(txt);
      note.appendChild(act);
      host.appendChild(note);
    }

    // شريط البحث
    const searchWrap = document.createElement('div');
    searchWrap.className = 'lib-search';
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'input';
    input.placeholder = 'ابحث في الاسم أو النص المستخرج...';
    input.value = state.libQuery || '';
    input.addEventListener('input', e => {
      state.libQuery = e.target.value;
      clearTimeout(state._libTimer);
      state._libTimer = setTimeout(renderDocs, 250);
    });
    searchWrap.appendChild(input);
    host.appendChild(searchWrap);

    // مجلدات
    const chips = document.createElement('div');
    chips.className = 'lib-chips';
    ['الكل'].concat(folders).forEach(name => {
      const b = document.createElement('button');
      b.className = 'chip' + (activeFolder === name ? ' active' : '');
      b.textContent = name;
      b.addEventListener('click', () => { state.libFolder = name; renderDocs(); });
      chips.appendChild(b);
    });
    const addFolder = document.createElement('button');
    addFolder.className = 'chip dashed';
    addFolder.textContent = '+ مجلد';
    addFolder.addEventListener('click', async () => {
      const name = prompt('اسم المجلد الجديد');
      if (!name || !name.trim()) return;
      const list = await getFolders();
      if (!list.includes(name.trim())) { list.push(name.trim()); await setFolders(list); }
      renderDocs();
    });
    chips.appendChild(addFolder);
    host.appendChild(chips);

    // أدوات التحديد
    const bar = document.createElement('div');
    bar.className = 'lib-bar';
    const selInfo = document.createElement('span');
    selInfo.className = 'lib-selinfo';
    const selCount = () => Object.keys(state.libSelected || {}).length;
    const updateSel = () => { selInfo.textContent = selCount() ? selCount() + ' مختار' : ''; };
    const selectAll = document.createElement('button');
    selectAll.className = 'btn-xs';
    selectAll.textContent = 'تحديد الكل';
    selectAll.addEventListener('click', () => {
      const all = filtered.length && filtered.every(d => state.libSelected[d.id]);
      state.libSelected = {};
      if (!all) filtered.forEach(d => { state.libSelected[d.id] = true; });
      renderDocs();
    });
    const printBtn = document.createElement('button');
    printBtn.className = 'btn-xs primary';
    printBtn.textContent = 'اطبع المختار';
    printBtn.addEventListener('click', async () => {
      const ids = Object.keys(state.libSelected || {});
      if (!ids.length) { toast('اختار مستند واحد على الأقل'); return; }
      await printDocs(ids);
    });
    const backupBtn = document.createElement('button');
    backupBtn.className = 'btn-xs';
    backupBtn.textContent = 'نسخة احتياطية';
    backupBtn.addEventListener('click', exportBackup);
    const importBtn = document.createElement('button');
    importBtn.className = 'btn-xs';
    importBtn.textContent = 'استيراد';
    importBtn.addEventListener('click', () => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.zip,application/zip';
      inp.onchange = () => { if (inp.files[0]) importBackup(inp.files[0]); };
      inp.click();
    });
    const lockBtn = document.createElement('button');
    lockBtn.className = 'btn-xs';
    lockBtn.textContent = 'قفل المكتبة';
    lockBtn.addEventListener('click', async () => {
      if (!window.VaultLock) return;
      const st = await VaultLock.status();
      if (st.enabled) { toast('قفل المكتبة مفعّل. المستندات متشفّرة على الجهاز.'); return; }
      const r = await VaultLock.askPassphrase('setup');
      if (!r.ok) return;
      // نعيد تشفير كل المستندات الموجودة
      const all = await DB.allDocs();
      let n = 0;
      for (const d of all) {
        if (d.locked) continue;
        await DB.saveDoc(await VaultLock.sealDoc(d));
        n++;
      }
      toast('اتقفلت المكتبة وتشفّر ' + n + ' مستند');
      renderDocs();
    });
    bar.appendChild(printBtn);
    bar.appendChild(selectAll);
    bar.appendChild(backupBtn);
    bar.appendChild(importBtn);
    bar.appendChild(lockBtn);
    bar.appendChild(selInfo);
    host.appendChild(bar);

    state.libSelected = state.libSelected || {};
    empty.classList.toggle('hidden', filtered.length > 0);
    if (!filtered.length && (q || activeFolder !== 'الكل')) {
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = 'مفيش نتائج مطابقة للبحث.';
    }

    filtered.forEach(doc => {
      const item = document.createElement('div');
      item.className = 'doc-item';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'lib-check';
      cb.checked = !!state.libSelected[doc.id];
      cb.addEventListener('change', () => {
        if (cb.checked) state.libSelected[doc.id] = true; else delete state.libSelected[doc.id];
        updateSel();
      });

      const info = document.createElement('div');
      info.className = 'd-info';
      const name = document.createElement('div');
      name.className = 'd-name';
      name.textContent = doc.name || 'مستند';
      const sub = document.createElement('div');
      sub.className = 'd-sub';
      const ocrPages = (doc.pages || []).filter(p => p.ocrText).length;
      sub.textContent = (doc.pages ? doc.pages.length : 0) + ' صفحة · ' + (doc.folder || 'عام') +
        (ocrPages ? ' · نص ' + ocrPages : '') + ' · ' +
        new Date(doc.updatedAt || Date.now()).toLocaleDateString('ar-EG');
      info.appendChild(name);
      info.appendChild(sub);

      const openBtn = document.createElement('button');
      openBtn.className = 'btn-sm primary';
      openBtn.textContent = 'فتح';
      openBtn.addEventListener('click', async () => {
        await App.loadDoc(doc.id);
        await DB.setMeta('lastDocId', doc.id);
        go('pages');
      });

      const moreBtn = document.createElement('button');
      moreBtn.className = 'btn-sm';
      moreBtn.textContent = '⋮';
      moreBtn.addEventListener('click', () => docMenu(doc, folders));

      item.appendChild(cb);
      item.appendChild(info);
      item.appendChild(openBtn);
      item.appendChild(moreBtn);
      host.appendChild(item);
    });
    updateSel();
  }

  async function docMenu(doc, folders) {
    const action = prompt('اكتب رقم العملية:\n1 إعادة تسمية\n2 نقل إلى مجلد\n3 طباعة\n4 حذف', '1');
    if (!action) return;
    if (action === '1') {
      const name = prompt('الاسم الجديد', doc.name || 'مستند');
      if (name && name.trim()) { doc.name = name.trim(); doc.updatedAt = Date.now(); await DB.saveDoc(doc); renderDocs(); }
    } else if (action === '2') {
      const folder = prompt('اسم المجلد (الموجود: ' + folders.join('، ') + ')', doc.folder || 'عام');
      if (folder && folder.trim()) {
        const list = await getFolders();
        if (!list.includes(folder.trim())) { list.push(folder.trim()); await setFolders(list); }
        doc.folder = folder.trim();
        doc.updatedAt = Date.now();
        await DB.saveDoc(doc);
        renderDocs();
      }
    } else if (action === '3') {
      await printDocs([doc.id]);
    } else if (action === '4') {
      if (!confirm('حذف "' + (doc.name || 'مستند') + '" نهائيًا؟')) return;
      await DB.delDoc(doc.id);
      if (state.doc && state.doc.id === doc.id) state.doc = null;
      renderDocs();
      App.refreshHome();
    }
  }

  // ================= الطباعة =================
  function ensurePrintArea() {
    let area = document.getElementById('printArea');
    if (!area) {
      area = document.createElement('div');
      area.id = 'printArea';
      document.body.appendChild(area);
    }
    return area;
  }

  async function printDocs(ids) {
    if (window.Batch) return Batch.printDocs(ids);
    // مسار احتياطي لو ملف الدفعات لم يحمل
    overlay(true, 'جاري تجهيز الطباعة...');
    try {
      const docs = [];
      for (const id of ids) {
        const d = (state.doc && state.doc.id === id) ? state.doc : await DB.getDoc(id);
        if (d && d.pages && d.pages.length) docs.push(d);
      }
      if (!docs.length) { toast('مفيش صفحات للطباعة'); return; }
      const area = ensurePrintArea();
      area.innerHTML = '';
      let total = 0;
      for (const d of docs) {
        for (let i = 0; i < d.pages.length; i++) {
          total++;
          setOverlayProgress(total / (docs.reduce((s, x) => s + x.pages.length, 0)), 'تجهيز صفحة ' + total);
          const canvas = await App.renderPageCanvas(d.pages[i], { maxDim: 1600 });
          const img = document.createElement('img');
          img.src = canvas.toDataURL('image/jpeg', 0.85);
          img.className = 'print-page';
          area.appendChild(img);
        }
      }
      document.body.classList.add('printing');
      await new Promise(r => setTimeout(r, 250));
      window.print();
      setTimeout(() => {
        document.body.classList.remove('printing');
        area.innerHTML = '';
      }, 1500);
      toast('تم إرسال ' + total + ' صفحة للطباعة في نافذة واحدة');
    } catch (e) {
      console.error(e);
      toast('تعذر الطباعة: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ================= النسخ الاحتياطي =================
  async function exportBackup() {
    overlay(true, 'جاري تجهيز النسخة الاحتياطية...');
    try {
      const docs = await DB.allDocs();
      const sigs = await DB.allSigs();
      const folders = await getFolders();
      const files = {};
      const manifest = { version: 1, createdAt: Date.now(), folders, docs: [], sigs: [] };

      let i = 0;
      for (const doc of docs) {
        i++;
        setOverlayProgress(i / (docs.length + 1), 'تجهيز مستند ' + i + ' من ' + docs.length);
        const outDoc = {
          id: doc.id, name: doc.name, folder: doc.folder || 'عام',
          createdAt: doc.createdAt, updatedAt: doc.updatedAt, pages: []
        };
        for (const p of doc.pages || []) {
          const key = 'blobs/' + p.id + '.jpg';
          const buf = new Uint8Array(await p.srcBlob.arrayBuffer());
          files[key] = buf;
          outDoc.pages.push({
            id: p.id, filter: p.filter, brightness: p.brightness, contrast: p.contrast,
            rotation: p.rotation, ocrText: p.ocrText || '', signs: p.signs || [], blob: key
          });
        }
        manifest.docs.push(outDoc);
      }
      for (const s of sigs) {
        const key = 'sigs/' + s.id + '.png';
        const res = await fetch(s.dataUrl);
        files[key] = new Uint8Array(await res.arrayBuffer());
        manifest.sigs.push({ id: s.id, createdAt: s.createdAt, blob: key });
      }
      const enc = new TextEncoder();
      files['library.json'] = enc.encode(JSON.stringify(manifest));
      const blob = PDFOps.zipFiles(Object.keys(files).map(k => ({ name: k, bytes: files[k] })));
      const name = PREFIX + 'backup-' + new Date().toISOString().slice(0, 10) + '.zip';
      App.showResult($('docsList'), blob, name, 'نسخة احتياطية');
      toast('النسخة جاهزة: ' + docs.length + ' مستند');
    } catch (e) {
      console.error(e);
      toast('تعذر تجهيز النسخة: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  async function importBackup(file) {
    overlay(true, 'جاري استيراد النسخة...');
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const entries = window.fflate.unzipSync(buf);
      const manifest = JSON.parse(new TextDecoder().decode(entries['library.json']));
      if (!manifest || !manifest.docs) throw new Error('ملف نسخة احتياطية غير صالح');
      let count = 0;
      for (const d of manifest.docs) {
        const pages = [];
        for (const p of d.pages || []) {
          const bytes = entries[p.blob];
          if (!bytes) continue;
          pages.push(Object.assign({}, p, {
            srcBlob: new Blob([bytes], { type: 'image/jpeg' }),
            thumb: ''
          }));
        }
        const doc = {
          id: d.id, name: d.name, folder: d.folder || 'عام',
          createdAt: d.createdAt, updatedAt: d.updatedAt, pages
        };
        await DB.saveDoc(doc);
        count++;
      }
      for (const s of manifest.sigs || []) {
        const bytes = entries[s.blob];
        if (!bytes) continue;
        const b64 = btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
        await DB.saveSig({ id: s.id, createdAt: s.createdAt, dataUrl: 'data:image/png;base64,' + b64 });
      }
      if (manifest.folders) await setFolders(manifest.folders);
      toast('تم استيراد ' + count + ' مستند');
      renderDocs();
      App.refreshHome();
    } catch (e) {
      console.error(e);
      toast('تعذر الاستيراد: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ================= تنظيم الصفحات =================
  async function openOrganizer() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = true;
    inp.accept = 'application/pdf,image/*';
    inp.onchange = async () => {
      const files = Array.from(inp.files || []);
      if (!files.length) return;
      overlay(true, 'جاري قراءة الملفات...');
      try {
        const pages = [];
        for (const f of files) {
          if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
            const canvases = await PDFOps.pdfToCanvases(f, 1800, p => setOverlayProgress(p, 'قراءة ' + f.name));
            canvases.forEach((c, i) => pages.push({ canvas: c, label: f.name + ' · ' + (i + 1) }));
          } else {
            const img = await Imaging.loadImageFromBlob(f);
            pages.push({ canvas: Imaging.canvasFromImage(img), label: f.name });
          }
        }
        if (!pages.length) { toast('مفيش صفحات'); return; }
        showOrganizer(pages);
      } catch (e) {
        console.error(e);
        toast('تعذر القراءة: ' + (e.message || ''));
      } finally {
        overlay(false);
      }
    };
    inp.click();
  }

  function showOrganizer(pages) {
    let screen = document.getElementById('screen-organizer');
    if (!screen) {
      screen = document.createElement('section');
      screen.id = 'screen-organizer';
      screen.className = 'screen';
      $('main').appendChild(screen);
    }
    const chosen = new Set(pages.map((p, i) => i));
    screen.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'pages-head';
    head.innerHTML = '<div class="pages-info">اختر الصفحات اللي عايزها في الملف الجديد، والترتيب زي ما هو</div>';
    screen.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'pages-grid';
    pages.forEach((p, i) => {
      const card = document.createElement('div');
      card.className = 'page-card org-card' + (chosen.has(i) ? ' selected' : '');
      const img = document.createElement('img');
      img.className = 'thumb';
      img.src = p.canvas.toDataURL('image/jpeg', 0.6);
      const num = document.createElement('div');
      num.className = 'num';
      num.textContent = i + 1;
      card.appendChild(img);
      card.appendChild(num);
      card.addEventListener('click', () => {
        if (chosen.has(i)) chosen.delete(i); else chosen.add(i);
        card.classList.toggle('selected', chosen.has(i));
      });
      grid.appendChild(card);
    });
    screen.appendChild(grid);

    const foot = document.createElement('div');
    foot.className = 'pages-foot';
    const mk = document.createElement('button');
    mk.className = 'btn-sm primary wide';
    mk.textContent = 'إنشاء مستند من المختار';
    mk.addEventListener('click', async () => {
      const idx = Array.from(chosen).sort((a, b) => a - b);
      if (!idx.length) { toast('اختار صفحة واحدة على الأقل'); return; }
      overlay(true, 'جاري إنشاء المستند...');
      try {
        App.newDoc('مستند مجمّع');
        for (let k = 0; k < idx.length; k++) {
          setOverlayProgress(k / idx.length, 'إضافة صفحة ' + (k + 1));
          const blob = await Imaging.canvasToBlob(pages[idx[k]].canvas, 'image/jpeg', 0.92);
          const page = App.makePage(blob, { filter: 'original' });
          App.addPage(page);
          await App.updateThumb(page);
        }
        App.saveDocSoon();
        toast('تم إنشاء مستند من ' + idx.length + ' صفحة');
        go('pages');
      } catch (e) {
        toast('تعذر الإنشاء: ' + (e.message || ''));
      } finally {
        overlay(false);
      }
    });
    foot.appendChild(mk);
    screen.appendChild(foot);

    App.go('organizer', { replace: false });
    App.els.topTitle.textContent = 'تنظيم الصفحات';
  }

  // ================= السحب والإفلات =================
  function initDragDrop() {
    const main = $('main');
    let depth = 0;
    const overlayEl = document.createElement('div');
    overlayEl.className = 'drop-hint hidden';
    overlayEl.textContent = 'أفلت الملفات هنا لاستيرادها';
    document.body.appendChild(overlayEl);

    document.addEventListener('dragenter', e => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      depth++;
      overlayEl.classList.remove('hidden');
    });
    document.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) overlayEl.classList.add('hidden');
    });
    document.addEventListener('dragover', e => { e.preventDefault(); });
    document.addEventListener('drop', async e => {
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      e.preventDefault();
      depth = 0;
      overlayEl.classList.add('hidden');
      const files = Array.from(e.dataTransfer.files);
      const pdfs = files.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
      const imgs = files.filter(f => f.type.startsWith('image/'));
      if (pdfs.length) {
        for (const f of pdfs) await App.handlePdfFile(f);
      }
      if (imgs.length) await App.handleGalleryFiles(imgs);
      if (!pdfs.length && !imgs.length) toast('الملفات دي مش PDF ولا صور');
    });
  }

  // ================= اختصارات الكيبورد =================
  function initShortcuts() {
    document.addEventListener('keydown', e => {
      const tag = (e.target && e.target.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
      const active = document.querySelector('.screen.active');
      const id = active ? active.id : '';

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (state.doc && state.doc.pages.length) printDocs([state.doc.id]);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        if (state.doc && state.doc.pages.length) go('export');
        return;
      }
      if (id === 'screen-editor') {
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); $('btnPageDelete').click(); }
        if (e.key.toLowerCase() === 'r') { e.preventDefault(); $('btnPageRotate').click(); }
        if (e.key === 'Escape') { go('pages'); }
      }
      if (id === 'screen-pages') {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const n = state.doc ? state.doc.pages.length : 0;
          if (!n) return;
          state.pageIndex = Math.max(0, Math.min(n - 1, state.pageIndex + (e.key === 'ArrowRight' ? -1 : 1)));
          go('editor');
          if (App.renderEditor) App.renderEditor();
        }
      }
    });
  }

  // عرض اقتراح قفل المكتبة بعد أول حفظ (مرة واحدة)
  async function suggestLock() {
    if (!window.VaultLock) return;
    try {
      const done = await DB.getMeta('lockSuggested');
      if (done) return;
      const st = await VaultLock.status();
      if (st.enabled) return;
      await DB.setMeta('lockSuggested', true);
      const wrap = document.createElement('div');
      wrap.className = 'overlay';
      wrap.style.zIndex = 125;
      const box = document.createElement('div');
      box.className = 'overlay-box';
      box.style.textAlign = 'right';
      box.innerHTML = '<div style="font-weight:800;font-size:16px;color:#0a1622">مستندك اتحفظ على الجهاز</div>' +
        '<div class="hint" style="text-align:right">التطبيق مستضاف على دومين مشترك مع مشاريع تانية، وأي صفحة عليه تقدر تقرا تخزين المتصفح. تحب نقفل المكتبة بكلمة سر، فتتخزن مستنداتك مشفّرة؟<br><b>لو نسيت كلمة السر، المستندات مش هتفتح تاني.</b></div>';
      const row = document.createElement('div');
      row.className = 'row-2';
      const yes = document.createElement('button');
      yes.className = 'btn-sm primary';
      yes.textContent = 'اقفل بكلمة سر';
      const no = document.createElement('button');
      no.className = 'btn-sm';
      no.textContent = 'بعدين';
      row.appendChild(yes);
      row.appendChild(no);
      box.appendChild(row);
      wrap.appendChild(box);
      document.body.appendChild(wrap);
      no.addEventListener('click', () => wrap.remove());
      yes.addEventListener('click', async () => {
        wrap.remove();
        const r = await VaultLock.askPassphrase('setup');
        if (!r.ok) return;
        const all = await DB.allDocs();
        let n = 0;
        for (const d of all) { if (!d.locked) { await DB.saveDoc(await VaultLock.sealDoc(d)); n++; } }
        toast('اتقفلت المكتبة وتشفّر ' + n + ' مستند');
      });
    } catch (e) { /* تجاهل */ }
  }

  function init() {
    initDragDrop();
    initShortcuts();
    App.renderDocsLibrary = renderDocs;
    App.printDocs = printDocs;
    App.exportBackup = exportBackup;
    App.importBackup = importBackup;
    App.openOrganizer = openOrganizer;
    App.suggestLock = suggestLock;
    state.libSelected = {};
    // زر الطباعة وتنظيم الصفحات في شاشة الصفحات
    const pagesFoot = document.querySelector('#screen-pages .pages-foot');
    if (pagesFoot && !document.getElementById('btnPrintDoc')) {
      const row = document.createElement('div');
      row.className = 'row-2';
      const printBtn = document.createElement('button');
      printBtn.id = 'btnPrintDoc';
      printBtn.className = 'btn-sm';
      printBtn.textContent = 'طباعة A4';
      printBtn.addEventListener('click', () => {
        if (!state.doc || !state.doc.pages.length) { toast('مفيش صفحات'); return; }
        printDocs([state.doc.id]);
      });
      const orgBtn = document.createElement('button');
      orgBtn.id = 'btnOrganizer';
      orgBtn.className = 'btn-sm';
      orgBtn.textContent = 'تنظيم صفحات من ملفات';
      orgBtn.addEventListener('click', openOrganizer);
      row.appendChild(printBtn);
      row.appendChild(orgBtn);
      pagesFoot.appendChild(row);
    }
    const homeTools = document.getElementById('toolsGrid');
    if (homeTools && !document.getElementById('toolOrganizer')) {
      const b = document.createElement('button');
      b.className = 'tool-card';
      b.id = 'toolOrganizer';
      b.dataset.tool = 'organizer';
      b.innerHTML = '<span class="tool-ico"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7h6l2 2h10v10H3z"/><path d="M3 7V5h6l2 2"/></svg></span><span class="tool-name">تنظيم الصفحات</span><span class="tool-desc">اجمع صفحات مختارة من ملفات مختلفة في مستند واحد</span>';
      b.addEventListener('click', openOrganizer);
      homeTools.appendChild(b);
      const p = document.createElement('button');
      p.className = 'tool-card';
      p.id = 'toolPrint';
      p.innerHTML = '<span class="tool-ico"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M7 8V4h10v4"/><rect x="4" y="8" width="16" height="8" rx="2"/><path d="M7 14h10v6H7z"/></svg></span><span class="tool-name">طباعة</span><span class="tool-desc">اطبع مستند أو عدة مستندات A4 في مرة واحدة</span>';
      p.addEventListener('click', () => {
        go('docs');
        toast('اختار المستندات من مكتبتك واضغط "اطبع المختار"');
      });
      homeTools.appendChild(p);
    }
  }

  App.initLibrary = init;
  App._renderDocs = renderDocs;
})();
