function recordingsDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("packlink-practice-recordings", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("audio");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function practiceRecording(key, action, blob) {
  const db = await recordingsDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("audio", action === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("audio");
      const request = action === "put" ? store.put(blob, key) : store[action](key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
