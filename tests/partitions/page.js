// Run on a loopback origin in a disposable profile. No real account data.
async function database(value) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('porta', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('lab');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('lab', value ? 'readwrite' : 'readonly');
      const store = tx.objectStore('lab');
      const request = value ? store.put(value, 'marker') : store.get('marker');
      tx.oncomplete = () => resolve(request.result ?? null);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

window.saveMarker = async (value) => {
  const response = await fetch('/login/' + value, { method: 'POST' });
  if (!response.ok) throw Error('Test login failed');
  localStorage.setItem('marker', value);
  await database(value);
  await (await caches.open('lab')).put('/item', new Response(value));
  const script = '/sw-' + value + '.js';
  const registration = await navigator.serviceWorker.register(script);
  for (let tick = 0; tick < 100; tick++) {
    const worker = registration.active;
    if (worker?.state === 'activated' && worker.scriptURL === location.origin + script) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error('Service worker activation timeout');
};

window.readMarkers = async () => {
  const cache = await caches.match('/item');
  const registration = await navigator.serviceWorker.getRegistration('/');
  return {
    cookie: (await (await fetch('/who')).text()) || null,
    localStorage: localStorage.getItem('marker'),
    indexedDB: await database(),
    cacheStorage: cache ? await cache.text() : null,
    serviceWorker: registration?.active?.scriptURL.split('/').pop() ?? null,
  };
};
