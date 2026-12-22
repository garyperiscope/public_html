/* Bump VERSION whenever the application shell, bundled libraries, or places change. */
const VERSION = 'v3';
const SCOPE_URL = new URL(self.registration.scope);
const CACHE_PREFIX = `ayda-pwa:${SCOPE_URL.pathname}:`;
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;

// These are local, final build files. Installation is atomic: missing shell files
// fail installation rather than presenting a partially functional offline app.
const SHELL_FILES = [
  'index.html',
  'app.js',
  'styles.css',
  'lib/map.js',
  'lib/model.js',
  'lib/ui.js',
  'lib/pwa.js',
  'lib/map-token.js',
  'data/places.json',
  'data/basemap.json',
  'data/map-config.json',
  'vendor/mapbox-gl.js',
  'vendor/mapbox-gl.css',
  'manifest.webmanifest',
  'assets/icon-192.png',
  'assets/icon-512.png',
  'assets/icon-maskable-512.png',
  'assets/apple-touch-icon.png',
  'assets/favicon.svg',
  'assets/images/icon.png',
  'assets/gorplaj.jpg',
  'assets/categories/airport.svg',
  'assets/categories/amusement.svg',
  'assets/categories/beach.svg',
  'assets/categories/cafe.svg',
  'assets/categories/church.svg',
  'assets/categories/cinema.svg',
  'assets/categories/dolphin.svg',
  'assets/categories/embankment.svg',
  'assets/categories/hostel.svg',
  'assets/categories/info.svg',
  'assets/categories/jd.svg',
  'assets/categories/micro.svg',
  'assets/categories/monument.svg',
  'assets/categories/mosque.svg',
  'assets/categories/mural.svg',
  'assets/categories/museum.svg',
  'assets/categories/nationpark.svg',
  'assets/categories/park.svg',
  'assets/categories/theatre.svg',
  'assets/categories/transport_airport.svg',
  'assets/categories/transport_bus_stop.svg',
  'assets/categories/transport_bus_stop2.svg',
  'assets/categories/transport_port.svg',
  'assets/categories/transport_train_station.svg',
  'assets/categories/transport_train_station2.svg',
  'assets/categories/transport_tram_stop.svg',
  'assets/categories/view.svg',
];
const SHELL_URLS = SHELL_FILES.map((path) => new URL(path, SCOPE_URL).href);
const SHELL_PATHS = new Set(SHELL_URLS.map((url) => new URL(url).pathname));
const INDEX_URL = new URL('index.html', SCOPE_URL).href;

function isWithinScope(url) {
  return url.origin === SCOPE_URL.origin && url.pathname.startsWith(SCOPE_URL.pathname);
}

function isLocalResource(url) {
  if (!isWithinScope(url)) return false;
  if (SHELL_PATHS.has(url.pathname)) return true;
  const path = url.pathname.slice(SCOPE_URL.pathname.length);
  // Never build an offline tile/glyph/sprite store, including via local proxies.
  if (/(?:^|\/)(?:tiles?|glyphs?|sprites?)(?:\/|[.-]|$)/i.test(path)) return false;
  return (/^assets\/.+\.(?:png|jpe?g|webp|svg|ico|woff2?)$/i.test(path)
    || /^data\/.+\.(?:json|geojson)$/i.test(path));
}

function mayCache(response) {
  if (!response.ok || response.type === 'opaque' || response.type === 'opaqueredirect') return false;
  return !response.url || isWithinScope(new URL(response.url));
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL_URLS.map((url) => new Request(url, { cache: 'reload' })));
    // No skipWaiting: an update is applied only when the user requests it.
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) {
      const url = new URL(request.url);
      if ((url.pathname === SCOPE_URL.pathname || url.pathname === new URL(INDEX_URL).pathname)
        && mayCache(response) && /text\/html/i.test(response.headers.get('content-type') || '')) {
        try { await cache.put(INDEX_URL, response.clone()); } catch { /* Quota must not break navigation. */ }
      }
      return response;
    }
    return (await cache.match(INDEX_URL)) || response;
  } catch {
    return (await cache.match(INDEX_URL)) || new Response(
      'Айда пока недоступна без интернета. Откройте приложение один раз с подключением. Подложка карты работает только онлайн.',
      { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    );
  }
}

async function cacheFirstLocal(request) {
  const cache = await caches.open(CACHE_NAME);
  const url = new URL(request.url);
  // Query variants of versioned local files share the same stable offline copy.
  const key = `${url.origin}${url.pathname}`;
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await fetch(request);
  if (mayCache(response)) {
    try { await cache.put(key, response.clone()); } catch { /* Return a good response even when storage is full. */ }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (!isWithinScope(url)) return;
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
  } else if (isLocalResource(url)) {
    event.respondWith(cacheFirstLocal(request));
  }
  // Mapbox APIs, tiles, glyphs, sprites, remote photos, and the original root
  // application bypass this worker. The basemap itself is online-only.
});
