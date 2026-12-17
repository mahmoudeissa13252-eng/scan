/* تخزين محلي للمستندات والتوقيعات في IndexedDB */
(function () {
  'use strict';

  const DB_NAME = 'scanapp-v1-db';
  const DB_VERSION = 1;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('sigs')) db.createObjectStore('sigs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(store, mode) {
    return open().then(db => db.transaction(store, mode).objectStore(store));
  }

  function reqToPromise(req) {
    return new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }

  async function put(store, value) {
    const s = await tx(store, 'readwrite');
    await reqToPromise(s.put(value));
    return value;
  }

  async function get(store, key) {
    const s = await tx(store, 'readonly');
    return reqToPromise(s.get(key));
  }

  async function del(store, key) {
    const s = await tx(store, 'readwrite');
    return reqToPromise(s.delete(key));
  }

  async function all(store) {
    const s = await tx(store, 'readonly');
    return reqToPromise(s.getAll());
  }

  window.DB = {
    saveDoc: doc => put('docs', doc),
    getDoc: id => get('docs', id),
    allDocs: () => all('docs'),
    delDoc: id => del('docs', id),
    saveSig: sig => put('sigs', sig),
    allSigs: () => all('sigs'),
    delSig: id => del('sigs', id),
    setMeta: (k, v) => put('meta', { k, v }),
    getMeta: async k => {
      const row = await get('meta', k);
      return row ? row.v : undefined;
    }
  };
})();
