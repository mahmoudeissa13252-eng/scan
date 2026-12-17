/* قفل المكتبة: تشفير المستندات المخزّنة بمفتاح مشتق من كلمة سر المستخدم.
   الهدف: لو أي صفحة تانية على نفس أصل الاستضافة قرأت IndexedDB، تلاقي بيانات مشفّرة.
   الخوارزمية: PBKDF2-SHA256 (150 ألف تكرار) ثم AES-GCM 256. */
(function () {
  'use strict';

  const META_KEY = 'lock';
  const VERIFY_TEXT = 'satr-lock-v1';
  let cryptoKey = null;
  let saltB64 = null;

  function b64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }

  function unb64(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function deriveKey(pass, salt) {
    const enc = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptBytes(bytes) {
    if (!cryptoKey) throw new Error('المكتبة مقفولة');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, bytes);
    return { iv: b64(iv), ct: b64(ct) };
  }

  async function decryptBytes(pack) {
    if (!cryptoKey) throw new Error('المكتبة مقفولة');
    const iv = unb64(pack.iv);
    const ct = unb64(pack.ct);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, ct));
  }

  async function encryptText(text) {
    return encryptBytes(new TextEncoder().encode(text || ''));
  }

  async function decryptText(pack) {
    return new TextDecoder().decode(await decryptBytes(pack));
  }

  async function status() {
    const meta = await DB.getMeta(META_KEY);
    return { enabled: !!(meta && meta.enabled), unlocked: !!cryptoKey };
  }

  async function setup(pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    saltB64 = b64(salt);
    cryptoKey = await deriveKey(pass, salt);
    const verifier = await encryptText(VERIFY_TEXT);
    await DB.setMeta(META_KEY, { enabled: true, salt: saltB64, verifier });
  }

  async function unlock(pass) {
    const meta = await DB.getMeta(META_KEY);
    if (!meta || !meta.enabled) return true;
    const key = await deriveKey(pass, unb64(meta.salt));
    const prev = cryptoKey;
    cryptoKey = key;
    try {
      const text = await decryptText(meta.verifier);
      if (text !== VERIFY_TEXT) throw new Error('كلمة السر غير صحيحة');
      saltB64 = meta.salt;
      return true;
    } catch (e) {
      cryptoKey = prev;
      return false;
    }
  }

  function lock() { cryptoKey = null; }

  // يحوّل مستندًا عاديًا إلى نسخة مشفّرة للتخزين
  async function sealDoc(doc) {
    if (!cryptoKey) return doc;
    const out = {
      id: doc.id, name: doc.name, folder: doc.folder,
      createdAt: doc.createdAt, updatedAt: doc.updatedAt, locked: true, pages: []
    };
    for (const p of doc.pages || []) {
      const page = {
        id: p.id, filter: p.filter, brightness: p.brightness, contrast: p.contrast,
        rotation: p.rotation, signs: p.signs || [], thumb: p.thumb || ''
      };
      if (p.srcBlob) page.enc = await encryptBytes(new Uint8Array(await p.srcBlob.arrayBuffer()));
      else if (p.enc) page.enc = p.enc;
      if (p.ocrText) page.encOcr = await encryptText(p.ocrText);
      else if (p.encOcr) page.encOcr = p.encOcr;
      out.pages.push(page);
    }
    return out;
  }

  // يرجّع مستندًا صالحًا للاستخدام في الذاكرة
  async function openDoc(doc) {
    if (!doc || !doc.locked) return doc;
    if (!cryptoKey) throw new Error('المكتبة مقفولة');
    const out = Object.assign({}, doc, { locked: false, pages: [] });
    for (const p of doc.pages || []) {
      const page = Object.assign({}, p);
      if (p.enc) {
        const bytes = await decryptBytes(p.enc);
        page.srcBlob = new Blob([bytes], { type: 'image/jpeg' });
        delete page.enc;
      }
      if (p.encOcr) {
        page.ocrText = await decryptText(p.encOcr);
        delete page.encOcr;
      }
      out.pages.push(page);
    }
    return out;
  }

  // نافذة كلمة السر
  function askPassphrase(mode) {
    return new Promise(resolve => {
      const wrap = document.createElement('div');
      wrap.className = 'overlay';
      wrap.style.zIndex = 130;
      const box = document.createElement('div');
      box.className = 'overlay-box';
      box.style.textAlign = 'right';
      const title = document.createElement('div');
      title.style.cssText = 'font-weight:800;font-size:16px;color:#0a1622';
      title.textContent = mode === 'setup' ? 'اقفل مكتبتك بكلمة سر' : 'المكتبة مقفولة';
      const note = document.createElement('div');
      note.className = 'hint';
      note.style.textAlign = 'right';
      note.textContent = mode === 'setup'
        ? 'المستندات هتتخزن مشفّرة على الجهاز. لو نسيت كلمة السر مش هينفع نسترجعها.'
        : 'اكتب كلمة السر لفتح مستنداتك.';
      const input = document.createElement('input');
      input.type = 'password';
      input.className = 'input';
      input.placeholder = 'كلمة السر';
      const input2 = document.createElement('input');
      input2.type = 'password';
      input2.className = 'input';
      input2.placeholder = 'تأكيد كلمة السر';
      if (mode !== 'setup') input2.style.display = 'none';
      const err = document.createElement('div');
      err.className = 'hint';
      err.style.color = '#c0392b';
      const row = document.createElement('div');
      row.className = 'row-2';
      const ok = document.createElement('button');
      ok.className = 'btn-sm primary';
      ok.textContent = mode === 'setup' ? 'تفعيل القفل' : 'فتح';
      const cancel = document.createElement('button');
      cancel.className = 'btn-sm';
      cancel.textContent = mode === 'setup' ? 'بعدين' : 'إلغاء';
      row.appendChild(ok);
      row.appendChild(cancel);
      box.appendChild(title);
      box.appendChild(note);
      box.appendChild(input);
      box.appendChild(input2);
      box.appendChild(err);
      box.appendChild(row);
      wrap.appendChild(box);
      document.body.appendChild(wrap);
      setTimeout(() => input.focus(), 100);

      ok.addEventListener('click', async () => {
        const pass = input.value || '';
        if (pass.length < 4) { err.textContent = 'كلمة السر ٤ حروف على الأقل'; return; }
        if (mode === 'setup') {
          if (pass !== input2.value) { err.textContent = 'التأكيد مش مطابق'; return; }
          await setup(pass);
          wrap.remove();
          resolve({ ok: true, mode });
        } else {
          const good = await unlock(pass);
          if (!good) { err.textContent = 'كلمة السر غير صحيحة'; return; }
          wrap.remove();
          resolve({ ok: true, mode });
        }
      });
      cancel.addEventListener('click', () => { wrap.remove(); resolve({ ok: false, mode }); });
    });
  }

  window.VaultLock = { status, setup, unlock, lock, sealDoc, openDoc, askPassphrase, encryptText, decryptText };
})();
