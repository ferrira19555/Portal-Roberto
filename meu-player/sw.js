const CACHE = 'meu-player-shell-v3';
const scope = new URL(self.registration.scope);
const entry = new URL('index.html', scope).href;
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/icon-180.png'
];

self.addEventListener('install', (event) => {
  const assets = SHELL.map((path) => new URL(path, scope).href);
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(assets)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith('meu-player-shell-') && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(receiveSharedFiles(event.request));
    return;
  }
  if (event.request.method !== 'GET' || url.origin !== scope.origin ||
      !url.pathname.startsWith(scope.pathname)) return;

  const appEntry = url.pathname === scope.pathname || url.pathname === new URL(entry).pathname;
  const key = appEntry ? entry : event.request;
  event.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(key);
    return cached || fetch(event.request);
  }));
});

async function receiveSharedFiles(request) {
  try {
    const data = await request.formData();
    const files = data.getAll('audio').filter((item) => item instanceof File);
    const db = await openDB();
    for (const file of files) await addInbox(db, file);
    db.close();
    return Response.redirect('./?shared=1', 303);
  } catch (error) {
    return Response.redirect('./?shareError=1', 303);
  }
}

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('meu-player-db', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('playlists')) db.createObjectStore('playlists', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('inbox')) db.createObjectStore('inbox', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function addInbox(db, file) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('inbox', 'readwrite');
    transaction.objectStore('inbox').put({ id: `${Date.now()}-${Math.random()}`, name: file.name, type: file.type, blob: file });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
}
