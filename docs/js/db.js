/**
 * IndexedDB storage wrapper for Gallery Frame.
 * Separates lightweight metadata from binary image blobs so memory stays low
 * even with hundreds or thousands of photos on iPad Air 3.
 */

const DB_NAME = 'GalleryFrameDB';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_BLOBS = 'blobs';

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        const metaStore = db.createObjectStore(STORE_META, { keyPath: 'id' });
        metaStore.createIndex('addedAt', 'addedAt', { unique: false });
        metaStore.createIndex('takenAt', 'takenAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  return dbPromise;
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persisted) {
      const already = await navigator.storage.persisted();
      if (already) return true;
      if (navigator.storage.persist) {
        return await navigator.storage.persist();
      }
    }
  } catch {
    // Ignore unsupported environments
  }
  return false;
}

export async function getStorageStatus() {
  const result = {
    persisted: false,
    usageBytes: null,
    quotaBytes: null
  };
  try {
    if (navigator.storage) {
      if (navigator.storage.persisted) {
        result.persisted = await navigator.storage.persisted();
      }
      if (navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        result.usageBytes = typeof est.usage === 'number' ? est.usage : null;
        result.quotaBytes = typeof est.quota === 'number' ? est.quota : null;
      }
    }
  } catch {
    // Ignore
  }
  return result;
}

export async function savePhoto(meta, blob, thumbBlob) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).put(meta);
    tx.objectStore(STORE_BLOBS).put({
      id: meta.id,
      blob,
      thumbBlob: thumbBlob || blob
    });
    tx.oncomplete = () => resolve(meta);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export async function getAllMeta() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function getPhotoBlob(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const req = tx.objectStore(STORE_BLOBS).get(id);
    req.onsuccess = () => resolve(req.result ? req.result.blob : null);
    req.onerror = () => reject(req.error);
  });
}

export async function getThumbBlob(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const req = tx.objectStore(STORE_BLOBS).get(id);
    req.onsuccess = () => resolve(req.result ? (req.result.thumbBlob || req.result.blob) : null);
    req.onerror = () => reject(req.error);
  });
}

export async function updatePhotoMeta(id, patch) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readwrite');
    const store = tx.objectStore(STORE_META);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const existing = getReq.result;
      if (!existing) {
        resolve(null);
        return;
      }
      const updated = { ...existing, ...patch };
      store.put(updated);
      tx.oncomplete = () => resolve(updated);
    };
    getReq.onerror = () => reject(getReq.error);
    tx.onerror = () => reject(tx.error);
  });
}

export async function deletePhoto(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).delete(id);
    tx.objectStore(STORE_BLOBS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllPhotos() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).clear();
    tx.objectStore(STORE_BLOBS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearDemoPhotos() {
  const metas = await getAllMeta();
  const demoIds = metas.filter((m) => m.isDemo).map((m) => m.id);
  if (demoIds.length === 0) return 0;

  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    const metaStore = tx.objectStore(STORE_META);
    const blobStore = tx.objectStore(STORE_BLOBS);
    for (const id of demoIds) {
      metaStore.delete(id);
      blobStore.delete(id);
    }
    tx.oncomplete = () => resolve(demoIds.length);
    tx.onerror = () => reject(tx.error);
  });
}
