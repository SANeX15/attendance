const STORAGE_KEY = 'sanex_device_id';
const IDB_NAME = 'sanex_device_store';
const IDB_STORE = 'meta';
const IDB_KEY = 'device_id';
const DEVICE_ID_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

let cachedDeviceId = null;
let initPromise = null;

function generateDeviceId() {
  const bytes = new Uint8Array(16); // 128-bit random id
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function readLocal() {
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    return val && DEVICE_ID_REGEX.test(val) ? val : null;
  } catch {
    return null;
  }
}

function writeLocal(id) {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Ignore storage quota/privacy errors
  }
}

function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function readIdb() {
  try {
    const db = await openIdb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        const val = req.result;
        db.close();
        resolve(typeof val === 'string' && DEVICE_ID_REGEX.test(val) ? val : null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

async function writeIdb(id) {
  try {
    const db = await openIdb();
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(id, IDB_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignore IndexedDB errors
  }
}

/**
 * Returns a persistent 128-bit device ID stored in both localStorage and IndexedDB.
 * Restores the missing store from the surviving one if only one remains.
 */
export async function getDeviceId() {
  if (cachedDeviceId) return cachedDeviceId;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const [fromLocal, fromIdb] = await Promise.all([
      Promise.resolve(readLocal()),
      readIdb(),
    ]);

    const id = fromLocal || fromIdb || generateDeviceId();

    if (fromLocal !== id) writeLocal(id);
    if (fromIdb !== id) await writeIdb(id);

    cachedDeviceId = id;
    return id;
  })();

  return initPromise;
}
