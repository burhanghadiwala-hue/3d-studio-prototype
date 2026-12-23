// Service worker: lets the installed app open without a connection.
// The build (vite.config.js) fills in the two lists, so each release is a new worker.
const SHELL = __SHELL__;   // needed to open the app
const ASSETS = __ASSETS__; // every versioned file in this release
const CACHE = '3d-studio';
const scope = self.registration.scope;
const url = (p) => new URL(p, scope).href;
const current = new Set(ASSETS.map(url));

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([new Request(scope, { cache: 'reload' }), ...SHELL.map(url)])));
});

// Runs once no window uses the previous release, so its files are safe to drop.
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const req of await cache.keys()) if (req.url.startsWith(url('assets/')) && !current.has(req.url)) await cache.delete(req);
    await self.clients.claim();
  })());
});

async function fromNetwork(req, cache) {
  const res = await fetch(req);
  if (res.status === 200 && res.type === 'basic') await cache.put(req, res.clone()).catch(() => {}); // storage may be full
  return res;
}

// These two headers let the AI models use every processor core. Adding them here works on any host.
async function isolated(answer) {
  const res = await answer;
  if (res.type !== 'basic' && res.type !== 'default' || res.redirected || !res.body) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(scope) || req.headers.has('range')) return;
  e.respondWith(isolated((async () => {
    const cache = await caches.open(CACHE);
    if (current.has(req.url)) return (await cache.match(req.url)) ?? fromNetwork(req, cache); // versioned: never changes
    try { return await fromNetwork(req, cache); } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })()));
});
