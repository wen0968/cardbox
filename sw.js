// 離線支援：
// - App 本身：先用快取立刻開啟，同時在背景向網路抓新版（下次開啟生效），網路差時不會卡住
// - 辨識引擎與語言模型（vendor/，約 12 MB）：第一次用到時存進快取，之後離線也能辨識
const SHELL_CACHE = 'cardbox-shell-v7';
const VENDOR_CACHE = 'cardbox-vendor-v1';
const SHELL = ['./', './index.html', './style.css', './app.js', './parser.js', './fixer.js', './data/tw-roads.json', './imaging.js', './ocr.js', './db.js', './manifest.webmanifest',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL)));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== SHELL_CACHE && k !== VENDOR_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes('/vendor/')) {
    // 檔名含版本、內容不會變：快取優先
    e.respondWith(caches.open(VENDOR_CACHE).then(async c => {
      const hit = await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
    return;
  }

  // App 本身：stale-while-revalidate
  e.respondWith(caches.open(SHELL_CACHE).then(async c => {
    const hit = await c.match(req, { ignoreSearch: true });
    const network = fetch(req).then(res => {
      if (res.ok) c.put(req, res.clone());
      return res;
    });
    if (hit) {
      e.waitUntil(network.catch(() => {}));
      return hit;
    }
    return network;
  }));
});
