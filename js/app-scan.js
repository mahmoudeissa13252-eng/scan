/* التصوير، المعرض، استيراد PDF، وشاشة القص */
(function () {
  'use strict';

  const { state, $, go, toast, overlay, setOverlayProgress } = App;

  // ================= الكاميرا =================
  async function startCamera() {
    const video = $('camVideo');
    const errBox = $('camError');
    const errText = $('camErrorText');
    errBox.classList.add('hidden');
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCamError('المتصفح مش بيسمح بالوصول للكاميرا. لازم الصفحة تكون مفتوحة على https.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: state.camFacing },
          width: { ideal: 2560 },
          height: { ideal: 1440 }
        }
      });
      state.camStream = stream;
      video.srcObject = stream;
      await video.play().catch(() => { });
      $('camHint').classList.remove('hidden');
    } catch (e) {
      let msg = 'مش قادر أفتح الكاميرا. ';
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
        msg += 'لازم تسمح للموقع باستخدام الكاميرا من إعدادات المتصفح.';
      } else if (e && e.name === 'NotFoundError') {
        msg += 'مفيش كاميرا متاحة على الجهاز.';
      } else {
        msg += (e && e.message ? e.message : 'خطأ غير معروف');
      }
      showCamError(msg);
    }
  }

  function showCamError(msg) {
    const errBox = $('camError');
    $('camErrorText').textContent = msg;
    errBox.classList.remove('hidden');
  }

  function stopCamera() {
    if (state.camStream) {
      state.camStream.getTracks().forEach(t => t.stop());
      state.camStream = null;
    }
    const v = $('camVideo');
    if (v) v.srcObject = null;
  }

  function capture() {
    const video = $('camVideo');
    if (!video || !video.videoWidth) { toast('الكاميرا لسه بتجهز'); return; }
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(video, 0, 0);
    c.toBlob(blob => {
      state.camShots++;
      $('camDoneCount').textContent = state.camShots;
      $('camCount').textContent = state.camShots;
      $('camCount').classList.remove('hidden');
      enqueueForCrop(blob);
    }, 'image/jpeg', 0.95);
  }

  async function toggleTorch() {
    if (!state.camStream) { toast('الكاميرا مش شغالة'); return; }
    const track = state.camStream.getVideoTracks()[0];
    if (!track) return;
    state.camTorch = !state.camTorch;
    try {
      await track.applyConstraints({ advanced: [{ torch: state.camTorch }] });
      $('btnTorch').style.background = state.camTorch ? '#00b8a9' : '';
    } catch (e) {
      state.camTorch = false;
      toast('الفلاش مش متاح على الكاميرا دي');
    }
  }

  async function flipCamera() {
    state.camFacing = state.camFacing === 'environment' ? 'user' : 'environment';
    await startCamera();
  }

  // ================= الاستيراد =================
  async function handleGalleryFiles(files) {
    const imgs = Array.from(files).filter(f => f.type.startsWith('image/'));
    if (!imgs.length) return;
    overlay(true, 'جاري تحضير الصور...');
    try {
      for (const f of imgs) enqueueForCrop(f);
    } finally {
      overlay(false);
    }
  }

  async function handlePdfFile(file) {
    overlay(true, 'جاري قراءة ملف PDF...');
    try {
      const canvases = await PDFOps.pdfToCanvases(file, 2200, p => setOverlayProgress(p, 'جاري قراءة الصفحات ' + Math.round(p * 100) + '%'));
      const pages = [];
      for (const canvas of canvases) {
        const blob = await Imaging.canvasToBlob(canvas, 'image/jpeg', 0.92);
        pages.push(App.makePage(blob, { filter: 'original' }));
      }
      if (!pages.length) { toast('الملف مفيهوش صفحات'); return; }
      if (!state.doc || !state.doc.pages.length) App.newDoc(file.name.replace(/\.pdf$/i, ''));
      for (const p of pages) App.addPage(p);
      await Promise.all(pages.map(p => App.updateThumb(p)));
      App.saveDocSoon();
      toast('تم استيراد ' + pages.length + ' صفحة من PDF');
      go('pages');
    } catch (e) {
      console.error(e);
      toast('تعذر قراءة ملف PDF: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  // ================= القص =================
  function enqueueForCrop(blob) {
    state.cropQueue.push(blob);
    if (!state.crop) openNextCrop();
  }

  async function openNextCrop() {
    if (!state.cropQueue.length) {
      state.crop = null;
      go('editor');
      if (App.renderEditor) App.renderEditor();
      return;
    }
    const blob = state.cropQueue[0];
    overlay(true, 'جاري كشف الحواف...');
    try {
      Imaging.loadOpenCV(); // تسخين المحرك في الخلفية بدون انتظار
      const img = await Imaging.loadImageFromBlob(blob);
      const full = Imaging.canvasFromImage(img);
      // نسخة معاينة للقص (أسرع)
      const previewScale = Math.min(1, 1400 / Math.max(full.width, full.height));
      const preview = document.createElement('canvas');
      preview.width = Math.round(full.width * previewScale);
      preview.height = Math.round(full.height * previewScale);
      preview.getContext('2d').drawImage(full, 0, 0, preview.width, preview.height);

      state.crop = { blob, full, preview, scale: previewScale, corners: null };
      go('crop');
      setupCropCanvas();
      autoDetect();
      renderCropQueue();
    } catch (e) {
      console.error(e);
      toast('تعذر تحضير الصورة: ' + (e.message || ''));
      state.cropQueue.shift();
      openNextCrop();
    } finally {
      overlay(false);
    }
  }

  function setupCropCanvas() {
    const canvas = $('cropCanvas');
    const svg = $('cropOverlay');
    if (!state.crop) return;
    canvas.width = state.crop.preview.width;
    canvas.height = state.crop.preview.height;
    canvas.getContext('2d').drawImage(state.crop.preview, 0, 0);
    svg.setAttribute('viewBox', '0 0 ' + canvas.width + ' ' + canvas.height);
    svg.setAttribute('preserveAspectRatio', 'none');
  }

  function autoDetect() {
    const loading = $('cropLoading');
    loading.classList.remove('hidden');
    setTimeout(async () => {
      try {
        const corners = await Imaging.detectQuad(state.crop.preview);
        state.crop.corners = corners;
        drawCorners();
      } catch (e) {
        console.warn(e);
        const w = state.crop.preview.width, h = state.crop.preview.height;
        state.crop.corners = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
        drawCorners();
      } finally {
        loading.classList.add('hidden');
      }
    }, 30);
  }

  function drawCorners() {
    const corners = state.crop && state.crop.corners;
    if (!corners) return;
    const poly = $('cropPoly');
    poly.setAttribute('points', corners.map(c => c.x + ',' + c.y).join(' '));
    document.querySelectorAll('.crop-handle').forEach((h, i) => {
      h.setAttribute('cx', corners[i].x);
      h.setAttribute('cy', corners[i].y);
    });
  }

  function bindCropHandles() {
    const svg = $('cropOverlay');
    const lens = $('cropLens');
    let dragIndex = -1;

    function toCanvas(evt) {
      const rect = svg.getBoundingClientRect();
      const x = ((evt.clientX - rect.left) / rect.width) * state.crop.preview.width;
      const y = ((evt.clientY - rect.top) / rect.height) * state.crop.preview.height;
      return { x, y };
    }

    function drawLens(pt) {
      const zoom = 2.6;
      const size = 120;
      const ctx = lens.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, size, size);
      const sw = size / zoom;
      ctx.drawImage(state.crop.preview, pt.x - sw / 2, pt.y - sw / 2, sw, sw, 0, 0, size, size);
      ctx.strokeStyle = '#6ee7d7';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(size / 2, 0); ctx.lineTo(size / 2, size);
      ctx.moveTo(0, size / 2); ctx.lineTo(size, size / 2);
      ctx.stroke();
      lens.classList.remove('hidden');
    }

    svg.querySelectorAll('.crop-handle').forEach(handle => {
      handle.addEventListener('pointerdown', e => {
        e.preventDefault();
        dragIndex = parseInt(handle.dataset.i, 10);
        handle.setPointerCapture(e.pointerId);
        drawLens(state.crop.corners[dragIndex]);
      });
      handle.addEventListener('pointermove', e => {
        if (dragIndex !== parseInt(handle.dataset.i, 10)) return;
        const pt = toCanvas(e);
        const c = state.crop.corners[dragIndex];
        c.x = Math.max(0, Math.min(state.crop.preview.width, pt.x));
        c.y = Math.max(0, Math.min(state.crop.preview.height, pt.y));
        drawCorners();
        drawLens(c);
      });
      const end = e => {
        if (dragIndex === parseInt(handle.dataset.i, 10)) dragIndex = -1;
        lens.classList.add('hidden');
      };
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });
  }

  function renderCropQueue() {
    const wrap = $('cropQueue');
    wrap.innerHTML = '';
    if (state.cropQueue.length <= 1) return;
    state.cropQueue.forEach((blob, i) => {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(blob);
      if (i === 0) img.classList.add('active');
      img.addEventListener('click', () => {
        // إعادة ترتيب: الصورة المختارة تبقى في المقدمة
        const [b] = state.cropQueue.splice(i, 1);
        state.cropQueue.unshift(b);
        state.crop = null;
        openNextCrop();
      });
      wrap.appendChild(img);
    });
  }

  async function applyCrop() {
    if (!state.crop) return;
    const corners = state.crop.corners.map(c => ({ x: c.x / state.crop.scale, y: c.y / state.crop.scale }));
    overlay(true, 'جاري تصحيح الميل...');
    try {
      const warped = await Imaging.warpQuad(state.crop.full, corners, 3200);
      const blob = await Imaging.canvasToBlob(warped, 'image/jpeg', 0.94);
      const replacing = state.crop.replacePage;
      if (replacing) {
        replacing.srcBlob = blob;
        replacing.rotation = 0;
        replacing.thumb = '';
        await App.updateThumb(replacing);
        state.crop = null;
        App.saveDocSoon();
        toast('تم تحديث القص');
        go('editor');
        if (App.renderEditor) App.renderEditor();
        return;
      }
      const page = App.makePage(blob, { filter: 'original' });
      if (!state.doc || !state.doc.pages.length) App.newDoc();
      App.addPage(page);
      await App.updateThumb(page);
      if (App.suggestLock && state.doc.pages.length === 1) App.suggestLock();
      state.cropQueue.shift();
      state.crop = null;
      if (state.cropQueue.length) {
        await openNextCrop();
      } else {
        toast('تمت إضافة الصفحة');
        go('editor');
        if (App.renderEditor) App.renderEditor();
      }
    } catch (e) {
      console.error(e);
      toast('تعذر القص: ' + (e.message || ''));
    } finally {
      overlay(false);
    }
  }

  function cancelCrop() {
    state.crop = null;
    state.cropQueue = [];
    if (state.doc && state.doc.pages.length) go('pages');
    else go('home');
  }

  function initScan() {
    $('btnShutter').addEventListener('click', capture);
    $('btnTorch').addEventListener('click', toggleTorch);
    $('btnFlipCam').addEventListener('click', flipCamera);
    $('btnCamGallery').addEventListener('click', () => $('galleryInput').click());
    $('btnCamDone').addEventListener('click', () => {
      state.camShots = 0;
      $('camDoneCount').textContent = '0';
      $('camCount').classList.add('hidden');
      if (state.crop) return;
      if (state.doc && state.doc.pages.length) go('pages');
      else go('home');
    });
    $('btnCamFallback').addEventListener('click', () => $('cameraFallbackInput').click());

    $('galleryInput').addEventListener('change', e => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length) handleGalleryFiles(files);
    });
    $('cameraFallbackInput').addEventListener('change', e => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length) handleGalleryFiles(files);
    });
    $('pdfInput').addEventListener('change', e => {
      const file = (e.target.files || [])[0];
      e.target.value = '';
      if (file) handlePdfFile(file);
    });

    $('btnAutoDetect').addEventListener('click', autoDetect);
    $('btnFullFrame').addEventListener('click', () => {
      const w = state.crop.preview.width, h = state.crop.preview.height;
      state.crop.corners = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
      drawCorners();
    });
    $('btnRotate90').addEventListener('click', () => {
      if (!state.crop) return;
      const { preview } = state.crop;
      const rotated = Imaging.rotateCanvas(preview, 90);
      state.crop.preview = rotated;
      state.crop.full = Imaging.rotateCanvas(state.crop.full, 90);
      state.crop.corners = null;
      setupCropCanvas();
      autoDetect();
    });
    $('btnCropCancel').addEventListener('click', cancelCrop);
    $('btnCropApply').addEventListener('click', applyCrop);
    bindCropHandles();

    App._startCamera = startCamera;
    App._stopCamera = stopCamera;
    App.handleGalleryFiles = handleGalleryFiles;
    App.handlePdfFile = handlePdfFile;
    App.enqueueForCrop = enqueueForCrop;
  }

  App.initScan = initScan;
})();
