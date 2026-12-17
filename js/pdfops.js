/* عمليات PDF و Word: بناء، دمج، تقسيم، ضغط، تشفير، وتحويل docx */
(function () {
  'use strict';

  const A4 = [595.28, 841.89];

  function lib() {
    if (!window.PDFLib) throw new Error('مكتبة PDF غير محمّلة');
    return window.PDFLib;
  }

  function pdfjs() {
    if (!window.pdfjsLib) throw new Error('قارئ PDF غير محمّل');
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.js', location.href).href;
    }
    return window.pdfjsLib;
  }

  async function bytesFromBlob(blob) { return new Uint8Array(await blob.arrayBuffer()); }

  function isJpeg(bytes) { return bytes[0] === 0xff && bytes[1] === 0xd8; }
  function isPng(bytes) { return bytes[0] === 0x89 && bytes[1] === 0x50; }

  async function embedImage(pdf, bytes) {
    if (isPng(bytes)) return pdf.embedPng(bytes);
    return pdf.embedJpg(bytes);
  }

  // طبقة نص مخفية (PDF قابل للبحث) فوق صورة الصفحة
  async function embedTextLayer(pdf, page, font, words, imgW, imgH, pageW, pageH, offX, offY, drawW, drawH) {
    if (!words || !words.length || !font) return;
    for (const w of words) {
      const text = String(w.t || '').replace(/[\u0000-\u001f]/g, '').trim();
      if (!text) continue;
      const sx = drawW / imgW;
      const sy = drawH / imgH;
      const x = offX + w.x0 * sx;
      const yTop = offY + w.y0 * sy;
      const yBottom = offY + w.y1 * sy;
      const h = Math.max(2, yBottom - yTop);
      const size = Math.max(2, h * 0.92);
      try {
        page.drawText(text, {
          x,
          y: pageH - yBottom + h * 0.18,
          size,
          font,
          color: lib().rgb(0, 0, 0),
          opacity: 0
        });
      } catch (e) {
        // بعض الحروف غير المدعومة في الخط: نتخطاها
      }
    }
  }

  async function loadArabicFont(pdf) {
    if (!window.fontkit) return null;
    try {
      pdf.registerFontkit(window.fontkit);
      const res = await fetch(new URL('vendor/fonts/NotoSansArabic-Regular.ttf', location.href).href);
      const bytes = await res.arrayBuffer();
      return await pdf.embedFont(bytes, { subset: true });
    } catch (e) {
      console.warn('font embed failed', e);
      return null;
    }
  }

  // items: [{jpeg: Uint8Array, w, h}]  (w/h = أبعاد الصورة بالبكسل)
  async function imagesToPdf(items, opts) {
    const { PDFDocument } = lib();
    const pdf = await PDFDocument.create();
    const sizeMode = (opts && opts.sizeMode) || 'a4';
    const wantText = !!(opts && opts.textLayer);
    const font = wantText ? await loadArabicFont(pdf) : null;
    for (const it of items) {
      const img = await embedImage(pdf, it.jpeg);
      let pw, ph, dx, dy, dw, dh;
      if (sizeMode === 'image') {
        pw = it.w * 0.75;
        ph = it.h * 0.75;
        dx = 0; dy = 0; dw = pw; dh = ph;
        const page = pdf.addPage([pw, ph]);
        page.drawImage(img, { x: 0, y: 0, width: pw, height: ph });
        if (font && it.words) await embedTextLayer(pdf, page, font, it.words, it.w, it.h, pw, ph, dx, dy, dw, dh);
      } else {
        const portrait = it.h >= it.w;
        pw = portrait ? A4[0] : A4[1];
        ph = portrait ? A4[1] : A4[0];
        const page = pdf.addPage([pw, ph]);
        const scale = Math.min(pw / it.w, ph / it.h);
        dw = it.w * scale;
        dh = it.h * scale;
        dx = (pw - dw) / 2;
        dy = (ph - dh) / 2;
        page.drawImage(img, { x: dx, y: dy, width: dw, height: dh });
        if (font && it.words) await embedTextLayer(pdf, page, font, it.words, it.w, it.h, pw, ph, dx, dy, dw, dh);
      }
    }
    return pdf;
  }

  // يرسم نص عربي على كانفس (تشكيل الحروف يتم في المتصفح) ثم يحوّله لصفحة PDF
  function textPageCanvas(text, opts) {
    const W = 1240, H = 1754;
    const margin = 90;
    const fontSize = (opts && opts.fontSize) || 34;
    const lineH = Math.round(fontSize * 1.9);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#111111';
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.font = `${fontSize}px Cairo, "Noto Naskh Arabic", Arial, sans-serif`;

    const maxW = W - margin * 2;
    const paragraphs = String(text || '').split(/\r?\n/);
    let y = margin;
    for (const para of paragraphs) {
      if (!para.trim()) { y += lineH * 0.6; continue; }
      const words = para.split(/\s+/);
      let line = '';
      for (const word of words) {
        const test = line ? line + ' ' + word : word;
        if (ctx.measureText(test).width > maxW && line) {
          ctx.fillText(line, W - margin, y);
          y += lineH;
          line = word;
          if (y > H - margin) { return { canvas: c, full: true }; }
        } else {
          line = test;
        }
      }
      if (line) { ctx.fillText(line, W - margin, y); y += lineH; }
      if (y > H - margin) return { canvas: c, full: true };
    }
    return { canvas: c, full: false, usedHeight: y };
  }

  function textPagesCanvases(text) {
    const out = [];
    let rest = String(text || '');
    let guard = 0;
    while (rest.trim() && guard < 40) {
      guard++;
      const { canvas, full } = textPageCanvas(rest);
      out.push(canvas);
      if (!full) break;
      // احسب كمية النص اللي اتكتب تقريبًا: نعيد المحاولة بجزء أصغر
      const charsPerPage = 1400;
      if (rest.length <= charsPerPage) break;
      rest = rest.slice(charsPerPage);
    }
    return out;
  }

  async function appendTextPages(pdf, text) {
    if (!text || !text.trim()) return pdf;
    const canvases = textPagesCanvases(text);
    for (const canvas of canvases) {
      const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
      const bytes = await bytesFromBlob(blob);
      const img = await pdf.embedJpg(bytes);
      const pw = A4[0], ph = A4[1];
      const page = pdf.addPage([pw, ph]);
      page.drawImage(img, { x: 0, y: 0, width: pw, height: ph });
    }
    return pdf;
  }

  async function encryptPdf(pdf, password) {
    if (typeof pdf.encrypt !== 'function') throw new Error('التشفير غير متاح في هذه النسخة');
    await pdf.encrypt({
      userPassword: password,
      ownerPassword: password,
      permissions: {
        printing: 'highResolution',
        modifying: false,
        copying: false,
        annotating: false,
        fillingForms: false,
        contentAccessibility: true,
        documentAssembly: false
      }
    });
    return pdf;
  }

  async function savePdf(pdf) {
    const bytes = await pdf.save({ useObjectStreams: true, addDefaultPage: false });
    return new Blob([bytes], { type: 'application/pdf' });
  }

  // ===== دمج =====
  async function mergeFiles(files, onProgress) {
    const { PDFDocument } = lib();
    const out = await PDFDocument.create();
    let done = 0;
    for (const file of files) {
      const bytes = await bytesFromBlob(file);
      if (file.type === 'application/pdf' || (bytes[0] === 0x25 && bytes[1] === 0x50)) {
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach(p => out.addPage(p));
      } else {
        const img = await embedImage(out, bytes);
        const dims = await imageDims(bytes);
        const page = out.addPage([dims.w * 0.75, dims.h * 0.75]);
        page.drawImage(img, { x: 0, y: 0, width: dims.w * 0.75, height: dims.h * 0.75 });
      }
      done++;
      if (onProgress) onProgress(done / files.length);
    }
    return savePdf(out);
  }

  function imageDims(bytes) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([bytes]);
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve({ w: img.naturalWidth, h: img.naturalHeight }); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('صورة غير صالحة')); };
      img.src = url;
    });
  }

  // ===== معلومات الملف =====
  async function pageCount(blob) {
    const bytes = await bytesFromBlob(blob);
    const { PDFDocument } = lib();
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    return doc.getPageCount();
  }

  // ===== تقسيم =====
  function parseRanges(str, total) {
    const parts = String(str || '').split(/[,،\s]+/).filter(Boolean);
    const out = [];
    for (const p of parts) {
      const m = p.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) {
        let a = parseInt(m[1], 10), b = parseInt(m[2], 10);
        if (a > b) [a, b] = [b, a];
        a = Math.max(1, a); b = Math.min(total, b);
        if (a <= b) out.push([a, b]);
      } else if (/^\d+$/.test(p)) {
        const n = parseInt(p, 10);
        if (n >= 1 && n <= total) out.push([n, n]);
      }
    }
    return out;
  }

  function chunkRanges(total, every) {
    const out = [];
    for (let i = 1; i <= total; i += every) out.push([i, Math.min(total, i + every - 1)]);
    return out;
  }

  async function splitPdf(blob, ranges) {
    const { PDFDocument } = lib();
    const bytes = await bytesFromBlob(blob);
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const results = [];
    for (let i = 0; i < ranges.length; i++) {
      const [a, b] = ranges[i];
      const out = await PDFDocument.create();
      const idx = [];
      for (let p = a; p <= b; p++) idx.push(p - 1);
      const pages = await out.copyPages(src, idx);
      pages.forEach(p => out.addPage(p));
      const outBytes = await out.save();
      results.push({
        name: `part-${i + 1}_${a}-${b}.pdf`,
        bytes: new Uint8Array(outBytes)
      });
    }
    return results;
  }

  // ===== ضغط =====
  async function compressPdf(blob, quality, maxDim, onProgress) {
    const pdfjsLib = pdfjs();
    const bytes = await bytesFromBlob(blob);
    const doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
    const { PDFDocument } = lib();
    const out = await PDFDocument.create();

    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(maxDim / Math.max(base.width, base.height), 3);
      const viewport = page.getViewport({ scale: scale * 1.35 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const jpgBlob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', quality));
      const jpgBytes = await bytesFromBlob(jpgBlob);
      const img = await out.embedJpg(jpgBytes);
      const pw = base.width, ph = base.height;
      const p = out.addPage([pw, ph]);
      p.drawImage(img, { x: 0, y: 0, width: pw, height: ph });
      if (onProgress) onProgress(i / doc.numPages);
      page.cleanup();
    }
    try { doc.destroy(); } catch (e) { /* تجاهل */ }
    return savePdf(out);
  }

  async function encryptFile(blob, password) {
    // الأولوية: qpdf-wasm بتشفير AES-256 (R=6)، ولو فشل نرجع لـpdf-lib
    try {
      const out = await encryptWithQpdf(blob, password);
      if (out) return out;
    } catch (e) {
      console.warn('qpdf AES-256 failed, falling back', e);
    }
    const { PDFDocument } = lib();
    const bytes = await bytesFromBlob(blob);
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    await encryptPdf(pdf, password);
    return savePdf(pdf);
  }

  // ===== qpdf-wasm: تشفير AES-256 =====
  let qpdfPromise = null;

  function loadScriptTag(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('تعذر تحميل ' + src));
      document.head.appendChild(s);
    });
  }

  function loadQpdf() {
    if (qpdfPromise) return qpdfPromise;
    qpdfPromise = (async () => {
      if (!window.Module) await loadScriptTag('vendor/qpdf.js');
      const wasmUrl = new URL('vendor/qpdf.wasm', location.href).href;
      const mod = await window.Module({ locateFile: () => wasmUrl, noInitialRun: true });
      if (!mod || !mod.FS) throw new Error('qpdf غير جاهز');
      return mod;
    })();
    return qpdfPromise;
  }

  async function encryptWithQpdf(blob, password) {
    const mod = await loadQpdf();
    const bytes = await bytesFromBlob(blob);
    const inName = '/satr-in-' + Date.now() + '.pdf';
    const outName = '/satr-out-' + Date.now() + '.pdf';
    mod.FS.writeFile(inName, bytes);
    try {
      mod.callMain([inName, '--encrypt', password, password, '256', '--', outName]);
      const out = mod.FS.readFile(outName);
      if (!out || !out.length) throw new Error('ملف ناتج فارغ');
      return new Blob([out], { type: 'application/pdf' });
    } finally {
      try { mod.FS.unlink(inName); } catch (e) { /* تجاهل */ }
      try { mod.FS.unlink(outName); } catch (e) { /* تجاهل */ }
    }
  }

  // ===== تحويل PDF إلى صور (لاستيراد PDF كمستند) =====
  async function pdfToCanvases(blob, maxDim, onProgress) {
    const pdfjsLib = pdfjs();
    const bytes = await bytesFromBlob(blob);
    const doc = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
    const canvases = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min((maxDim || 2200) / Math.max(base.width, base.height), 4);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      canvases.push(canvas);
      if (onProgress) onProgress(i / doc.numPages);
      page.cleanup();
    }
    try { doc.destroy(); } catch (e) { /* تجاهل */ }
    return canvases;
  }

  // ===== Word =====
  async function makeDocx(pages, opts) {
    const d = window.docx;
    if (!d) throw new Error('مكتبة Word غير محمّلة');
    const { Document, Packer, Paragraph, TextRun, ImageRun, AlignmentType, PageBreak } = d;

    const children = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (i > 0) children.push(new Paragraph({ children: [new PageBreak()] }));
      if (p.jpeg) {
        const maxW = 560;
        const ratio = p.h / p.w;
        const width = Math.min(maxW, p.w);
        const height = Math.round(width * ratio);
        children.push(new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new ImageRun({
            type: 'jpg',
            data: p.jpeg,
            transformation: { width, height }
          })]
        }));
      }
      if (p.text && p.text.trim()) {
        children.push(new Paragraph({
          alignment: AlignmentType.RIGHT,
          bidirectional: true,
          spacing: { before: 200, after: 120 },
          children: [new TextRun({
            text: 'النص المستخرج - صفحة ' + (i + 1),
            bold: true,
            rightToLeft: true,
            size: 24
          })]
        }));
        const lines = p.text.split(/\r?\n/);
        for (const line of lines) {
          children.push(new Paragraph({
            alignment: AlignmentType.RIGHT,
            bidirectional: true,
            children: [new TextRun({ text: line, rightToLeft: true, size: 24 })]
          }));
        }
      }
    }
    if (!children.length) {
      children.push(new Paragraph({
        alignment: AlignmentType.RIGHT,
        bidirectional: true,
        children: [new TextRun({ text: 'لا يوجد محتوى', rightToLeft: true })]
      }));
    }

    const doc = new Document({
      creator: 'ماسح النجوم',
      styles: {
        default: {
          document: { run: { font: 'Arial', size: 24 } }
        }
      },
      sections: [{
        properties: {
          page: { size: { width: 11906, height: 16838 }, margin: { top: 720, bottom: 720, left: 720, right: 720 } }
        },
        children
      }]
    });
    return Packer.toBlob(doc);
  }

  function zipFiles(entries) {
    if (!window.fflate) throw new Error('مكتبة ZIP غير محمّلة');
    const obj = {};
    entries.forEach(e => { obj[e.name] = e.bytes; });
    const zipped = window.fflate.zipSync(obj, { level: 6 });
    return new Blob([zipped], { type: 'application/zip' });
  }

  window.PDFOps = {
    imagesToPdf,
    appendTextPages,
    encryptPdf,
    savePdf,
    mergeFiles,
    pageCount,
    parseRanges,
    chunkRanges,
    splitPdf,
    compressPdf,
    encryptFile,
    pdfToCanvases,
    makeDocx,
    zipFiles,
    imageDims,
    bytesFromBlob,
    loadQpdf,
    encryptWithQpdf
  };
})();
