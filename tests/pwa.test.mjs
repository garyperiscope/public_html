import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import http from 'node:http';
import { readFile, readdir, mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticServer } from '../tools/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workerSource = await readFile(path.join(root, 'pwa/sw.js'), 'utf8');
const pwaSource = await readFile(path.join(root, 'pwa/lib/pwa.js'), 'utf8');
const nestedScope = 'https://example.org/public_html/pwa/';

function workerHarness({ scope = nestedScope, network = async () => new Response('network'), failInstall = false } = {}) {
  const listeners = new Map();
  const stores = new Map();
  const fetched = [];
  let installUrls = [];
  let claimed = 0;
  let skipped = 0;
  const keyOf = (input) => typeof input === 'string' ? input : input.url;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async addAll(requests) {
          installUrls = requests.map(keyOf);
          if (failInstall) throw new Error('Missing final shell file');
          for (const url of installUrls) store.set(url, new Response('installed shell'));
        },
        async match(input) { return store.get(keyOf(input))?.clone(); },
        async put(input, response) { store.set(keyOf(input), response.clone()); },
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
  };
  const context = vm.createContext({
    URL, Request, Response, Headers, Set, Promise, caches,
    fetch: async (request) => { fetched.push(keyOf(request)); return network(request); },
    self: {
      registration: { scope },
      clients: { claim: async () => { claimed += 1; } },
      skipWaiting: async () => { skipped += 1; },
      addEventListener: (name, callback) => listeners.set(name, callback),
    },
  });
  vm.runInContext(`${workerSource}\nglobalThis.internals = { CACHE_NAME, CACHE_PREFIX, SHELL_FILES, isWithinScope, isLocalResource };`, context);
  async function lifecycle(name, extra = {}) {
    let work;
    listeners.get(name)({ ...extra, waitUntil: (promise) => { work = promise; } });
    await work;
  }
  function fetchEvent(url, { method = 'GET', mode = 'cors', headers = {} } = {}) {
    let result;
    listeners.get('fetch')({ request: { url, method, mode, headers: new Headers(headers) },
      respondWith: (promise) => { result = Promise.resolve(promise); } });
    return result;
  }
  return { lifecycle, fetchEvent, caches, stores, fetched, internals: context.internals,
    get installUrls() { return installUrls; }, get claimed() { return claimed; }, get skipped() { return skipped; } };
}

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(callback);
    },
    removeEventListener(name, callback) { listeners.get(name)?.delete(callback); },
    dispatch(name, event = {}) { for (const callback of [...(listeners.get(name) || [])]) callback(event); },
  };
}

function pwaHarness({ secure = true, supported = true, failedRegistration = false, existingController = false } = {}) {
  const window = eventTarget();
  const serviceWorker = eventTarget();
  const registration = Object.assign(eventTarget(), { waiting: null, installing: null });
  let reloads = 0;
  let registered;
  window.isSecureContext = secure;
  window.location = { reload: () => { reloads += 1; } };
  serviceWorker.controller = existingController ? {} : null;
  serviceWorker.register = async (url, options) => {
    registered = { url, options };
    if (failedRegistration) throw new Error('Registration failed');
    return registration;
  };
  const navigator = { onLine: true, ...(supported ? { serviceWorker } : {}) };
  const context = vm.createContext({ window, navigator, URL, Promise, setTimeout, clearTimeout });
  vm.runInContext(pwaSource.replace('export async function setupPwa', 'async function setupPwa')
    .replaceAll('import.meta.url', JSON.stringify(`${nestedScope}lib/pwa.js`)) + '\nglobalThis.setup = setupPwa;', context);
  return { window, navigator, registration, serviceWorker, setup: context.setup,
    get reloads() { return reloads; }, get registered() { return registered; } };
}

test('manifest identity, start URL, scope, and icons resolve under nested public_html hosting', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'pwa/manifest.webmanifest'), 'utf8'));
  const base = `${nestedScope}manifest.webmanifest`;
  for (const key of ['id', 'scope', 'start_url']) {
    assert.equal(manifest[key], './');
    assert.equal(new URL(manifest[key], base).href, nestedScope);
  }
  assert.equal(manifest.name, 'Айда — карта Набережных Челнов');
  assert.equal(manifest.short_name, 'Айда');
  assert.equal(manifest.lang, 'ru');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.orientation, 'portrait');
  assert.equal(manifest.theme_color, '#ed1e79');
  assert.equal(manifest.background_color, '#f4f3ef');
  assert.equal(manifest.icons.length, 3);
  for (const icon of manifest.icons) {
    assert.ok(!icon.src.startsWith('/') && !icon.src.includes('://'));
    assert.ok(new URL(icon.src, base).href.startsWith(nestedScope));
    const bytes = await readFile(path.join(root, 'pwa', icon.src));
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes);
  }
  assert.equal(manifest.icons.find((icon) => icon.purpose === 'maskable').sizes, '512x512');
  const apple = await readFile(path.join(root, 'pwa/assets/apple-touch-icon.png'));
  assert.equal(apple.readUInt32BE(16), 180);
  assert.equal(apple.readUInt32BE(20), 180);
  assert.deepEqual(await readFile(path.join(root, 'pwa/assets/images/icon.png')),
    await readFile(path.join(root, 'pwa/assets/icon-512.png')));
  const favicon = await readFile(path.join(root, 'pwa/assets/favicon.svg'), 'utf8');
  assert.match(favicon, /Айда/);
  assert.match(favicon, /#ed1e79/);
});

test('all original category symbols and the canonical beach photo are copied unchanged', async () => {
  const categories = (await readdir(path.join(root, 'svg'))).filter((name) => name.endsWith('.svg'));
  for (const name of categories) {
    assert.deepEqual(await readFile(path.join(root, 'svg', name)),
      await readFile(path.join(root, 'pwa/assets/categories', name)), name);
  }
  assert.deepEqual(await readFile(path.join(root, 'img/gorplaj.jpg')),
    await readFile(path.join(root, 'pwa/assets/gorplaj.jpg')));
});

test('worker installs the explicit shell entirely within its own nested scope without skipping waiting', async () => {
  const worker = workerHarness();
  await worker.lifecycle('install');
  assert.equal(worker.skipped, 0);
  assert.ok(worker.installUrls.length > 20);
  for (const url of worker.installUrls) assert.ok(url.startsWith(nestedScope), url);
  for (const required of ['index.html', 'app.js', 'styles.css', 'lib/map.js', 'lib/model.js', 'lib/ui.js', 'lib/pwa.js',
    'data/places.json', 'data/basemap.json', 'data/map-config.json', 'vendor/mapbox-gl.js', 'vendor/mapbox-gl.css']) {
    assert.ok(worker.installUrls.includes(`${nestedScope}${required}`), required);
  }
  assert.equal(worker.installUrls.some((url) => url.includes('api.mapbox.com')), false);
  assert.equal(worker.installUrls.some((url) => url.endsWith('sw.js')), false);
  for (const name of worker.internals.SHELL_FILES) {
    const contents = await readFile(path.join(root, 'pwa', name));
    assert.ok(contents.byteLength > 0, `Final precache file must exist and be nonempty: ${name}`);
  }
});

test('missing shell rejects installation, and activation deletes only old caches of this deployment', async () => {
  const broken = workerHarness({ failInstall: true });
  await assert.rejects(broken.lifecycle('install'), /Missing final shell file/);
  assert.equal(broken.skipped, 0);
  const worker = workerHarness();
  const old = `${worker.internals.CACHE_PREFIX}v0`;
  await worker.caches.open(old);
  await worker.caches.open(worker.internals.CACHE_NAME);
  await worker.caches.open('unrelated-site-cache');
  await worker.caches.open('ayda-pwa:/pwa/:v0');
  await worker.lifecycle('activate');
  assert.equal(worker.stores.has(old), false);
  assert.equal(worker.stores.has(worker.internals.CACHE_NAME), true);
  assert.equal(worker.stores.has('unrelated-site-cache'), true);
  assert.equal(worker.stores.has('ayda-pwa:/pwa/:v0'), true);
  assert.equal(worker.claimed, 1);
});

test('worker never intercepts outside scope, Mapbox, tiles, glyphs, sprites, non-GET, or range requests', () => {
  const worker = workerHarness();
  for (const url of [
    'https://api.mapbox.com/styles/v1/mapbox/streets-v12/sprite.json',
    'https://api.mapbox.com/fonts/v1/mapbox/OpenSans/0-255.pbf',
    'https://tiles.mapbox.com/tiles/1/2/3.pbf',
    'https://example.org/index.html',
    'https://example.org/svg/info.svg',
    'https://example.org/public_html/pwa-other/data/places.json',
    `${nestedScope}tiles/1/2/3.pbf`, `${nestedScope}data/tiles.json`,
    `${nestedScope}assets/sprite.png`, `${nestedScope}glyphs/font.json`,
    `${nestedScope}unknown.js`,
  ]) assert.equal(worker.fetchEvent(url), undefined, url);
  assert.equal(worker.fetchEvent(`${nestedScope}data/places.json`, { method: 'POST' }), undefined);
  assert.equal(worker.fetchEvent(`${nestedScope}assets/icon-192.png`, { headers: { Range: 'bytes=0-3' } }), undefined);
  assert.equal(worker.fetched.length, 0);
});

test('local stable data and assets are cache-first including query variants', async () => {
  const worker = workerHarness();
  const cache = await worker.caches.open(worker.internals.CACHE_NAME);
  await cache.put(`${nestedScope}data/places.json`, new Response('canonical places'));
  const response = await worker.fetchEvent(`${nestedScope}data/places.json?mode=favorites`);
  assert.equal(await response.text(), 'canonical places');
  assert.equal(worker.fetched.length, 0);
  const first = await worker.fetchEvent(`${nestedScope}assets/local-photo.jpg`);
  assert.equal(await first.text(), 'network');
  const second = await worker.fetchEvent(`${nestedScope}assets/local-photo.jpg`);
  assert.equal(await second.text(), 'network');
  assert.equal(worker.fetched.length, 1);
});

test('navigation is network-first and falls back to the indexed shell for query-mode pages', async () => {
  const online = workerHarness({ network: async () => new Response('fresh shell', { headers: { 'Content-Type': 'text/html' } }) });
  const cache = await online.caches.open(online.internals.CACHE_NAME);
  await cache.put(`${nestedScope}index.html`, new Response('old shell'));
  assert.equal(await (await online.fetchEvent(`${nestedScope}?mode=map`, { mode: 'navigate' })).text(), 'fresh shell');
  assert.equal(await (await cache.match(`${nestedScope}index.html`)).text(), 'fresh shell');
  const offline = workerHarness({ network: async () => { throw new Error('Offline'); } });
  const offlineCache = await offline.caches.open(offline.internals.CACHE_NAME);
  await offlineCache.put(`${nestedScope}index.html`, new Response('offline shell'));
  assert.equal(await (await offline.fetchEvent(`${nestedScope}?mode=saved`, { mode: 'navigate' })).text(), 'offline shell');
  const empty = workerHarness({ network: async () => { throw new Error('Offline'); } });
  const unavailable = await empty.fetchEvent(nestedScope, { mode: 'navigate' });
  assert.equal(unavailable.status, 503);
  assert.match(await unavailable.text(), /только онлайн/);
});

test('failed navigation uses cached shell and external redirects or opaque responses are not cached', async () => {
  const failed = workerHarness({ network: async () => new Response('Server unavailable', { status: 503 }) });
  const cache = await failed.caches.open(failed.internals.CACHE_NAME);
  await cache.put(`${nestedScope}index.html`, new Response('usable cached shell'));
  assert.equal(await (await failed.fetchEvent(nestedScope, { mode: 'navigate' })).text(), 'usable cached shell');
  for (const opaque of [false, true]) {
    const worker = workerHarness({ network: async () => {
      const response = new Response('do not store');
      Object.defineProperty(response, opaque ? 'type' : 'url', { value: opaque ? 'opaque' : 'https://remote.example/photo.jpg' });
      return response;
    } });
    await worker.fetchEvent(`${nestedScope}assets/photo.jpg`);
    const local = await worker.caches.open(worker.internals.CACHE_NAME);
    assert.equal(await local.match(`${nestedScope}assets/photo.jpg`), undefined);
  }
});

test('SKIP_WAITING is only honored for an explicit typed update message', async () => {
  const worker = workerHarness();
  await worker.lifecycle('message', { data: { type: 'OTHER' } });
  assert.equal(worker.skipped, 0);
  await worker.lifecycle('message', { data: { type: 'SKIP_WAITING' } });
  assert.equal(worker.skipped, 1);
});

test('PWA registration is subdirectory-safe, callbacks are strings, and first install never reloads', async () => {
  const pwa = pwaHarness();
  const statuses = [];
  const updates = [];
  const api = await pwa.setup({ onStatus: (text) => statuses.push(text), onUpdateAvailable: (text) => updates.push(text) });
  assert.equal(api.supported, true);
  assert.equal(pwa.registered.url, `${nestedScope}sw.js`);
  assert.equal(pwa.registered.options.scope, nestedScope);
  assert.equal(pwa.registered.options.updateViaCache, 'none');
  const installing = Object.assign(eventTarget(), { state: 'installing' });
  pwa.registration.installing = installing;
  pwa.registration.dispatch('updatefound');
  installing.state = 'installed';
  installing.dispatch('statechange');
  pwa.serviceWorker.controller = {};
  pwa.serviceWorker.dispatch('controllerchange');
  assert.equal(pwa.reloads, 0);
  assert.equal(updates.length, 0);
  assert.equal(await api.install(), false);
  assert.equal(await api.update(), false);
  pwa.navigator.onLine = false;
  pwa.window.dispatch('offline');
  assert.ok(statuses.every((status) => typeof status === 'string'));
  assert.match(statuses.at(-1), /подложка карты работает только онлайн/);
});

test('native install is prompted only on install(), and update reloads only after requested controllerchange', async () => {
  const pwa = pwaHarness({ existingController: true });
  const available = [];
  const updates = [];
  let prompts = 0;
  let prevented = false;
  const messages = [];
  pwa.registration.waiting = { postMessage: (message) => messages.push(message.type) };
  const api = await pwa.setup({ onInstallAvailable: (text) => available.push(text), onUpdateAvailable: (text) => updates.push(text) });
  assert.equal(updates.length, 1);
  pwa.window.dispatch('beforeinstallprompt', { preventDefault: () => { prevented = true; },
    prompt: async () => { prompts += 1; }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
  assert.equal(prevented, true);
  assert.equal(prompts, 0);
  assert.equal(typeof available[0], 'string');
  assert.equal(await api.install(), true);
  assert.equal(prompts, 1);
  assert.equal(await api.install(), false);
  const requested = api.update();
  assert.deepEqual(messages, ['SKIP_WAITING']);
  assert.equal(pwa.reloads, 0);
  pwa.serviceWorker.dispatch('controllerchange');
  assert.equal(await requested, true);
  assert.equal(pwa.reloads, 1);
  pwa.serviceWorker.dispatch('controllerchange');
  assert.equal(pwa.reloads, 1);
});

test('insecure, unsupported, and failed registrations gracefully retain browser-only operation', async () => {
  for (const options of [{ secure: false }, { supported: false }, { failedRegistration: true }]) {
    const pwa = pwaHarness(options);
    const statuses = [];
    const api = await pwa.setup({ onStatus: (text) => statuses.push(text) });
    assert.equal(api.supported, false);
    assert.equal(await api.install(), false);
    assert.equal(await api.update(), false);
    assert.ok(statuses.every((status) => typeof status === 'string'));
    assert.ok(statuses.length > 0);
    assert.equal(pwa.reloads, 0);
  }
});

test('metadata declares only real routes, the literal local logo URL, and no package dependencies', async () => {
  const routes = JSON.parse(await readFile(path.join(root, 'manus-routes.json'), 'utf8'));
  assert.deepEqual(routes.routes.map((route) => route.path), ['/pwa/', '/index.html']);
  for (const route of routes.routes) assert.match(route.title, /[А-Яа-яЁё]/);
  const config = await readFile(path.join(root, 'app.config.ts'), 'utf8');
  assert.match(config, /logoUrl: '\.\/assets\/images\/icon\.png'/);
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.type, 'module');
  assert.equal(manifest.dependencies, undefined);
  assert.equal(manifest.devDependencies, undefined);
  assert.equal(manifest.scripts.dev, 'node tools/server.mjs');
  assert.equal(manifest.scripts.build, 'node tools/build.mjs');
  assert.equal(manifest.scripts.test, 'node --test tests/*.test.mjs');
});

function requestServer(port, pathname, method = 'GET') {
  return new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: pathname, method }, (response) => {
      const parts = [];
      response.on('data', (chunk) => parts.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts).toString() }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('static preview preserves original HTML, exposes PWA routes and MIME types, and prevents traversal', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ayda-pwa-server-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'ayda-pwa-private-'));
  let server;
  try {
    await mkdir(path.join(directory, 'pwa'), { recursive: true });
    const fixtures = { 'index.html': '<h1>Original</h1>', 'pwa/index.html': '<h1>Айда</h1>',
      'pwa/app.js': 'export const test = true;', 'pwa/manifest.webmanifest': '{}',
      'pwa/test.geojson': '{}', 'pwa/icon.svg': '<svg/>', 'pwa/test.css': 'body {}',
      'pwa/icon.png': 'PNG', 'manus-routes.json': '{"routes":[]}' };
    for (const [name, contents] of Object.entries(fixtures)) await writeFile(path.join(directory, name), contents);
    await writeFile(path.join(outside, 'secret.txt'), 'private');
    await symlink(path.join(outside, 'secret.txt'), path.join(directory, 'leak.txt'));
    server = createStaticServer({ root: directory });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const home = await requestServer(port, '/');
    assert.equal(home.status, 302);
    assert.equal(home.headers.location, '/pwa/');
    assert.equal((await requestServer(port, '/index.html')).body, '<h1>Original</h1>');
    assert.equal((await requestServer(port, '/pwa/?mode=saved')).body, '<h1>Айда</h1>');
    assert.equal((await requestServer(port, '/pwa')).headers.location, '/pwa/');
    for (const [name, expected] of [['app.js', 'text/javascript'], ['manifest.webmanifest', 'application/manifest+json'],
      ['test.geojson', 'application/geo+json'], ['icon.svg', 'image/svg+xml'], ['test.css', 'text/css'], ['icon.png', 'image/png']]) {
      const response = await requestServer(port, `/pwa/${name}`);
      assert.equal(response.status, 200);
      assert.ok(response.headers['content-type'].startsWith(expected));
      assert.equal(response.headers['x-frame-options'], undefined);
      assert.equal(response.headers['content-security-policy'], undefined);
    }
    assert.equal((await requestServer(port, '/manus-routes.json')).status, 200);
    for (const unsafe of ['/../secret.txt', '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/.git/config', '/leak.txt', '/%00', '/%5c..%5csecret.txt']) {
      assert.equal((await requestServer(port, unsafe)).status, 403, unsafe);
    }
    assert.equal((await requestServer(port, '/%ZZ')).status, 400);
    assert.equal((await requestServer(port, '/missing-file')).status, 404);
    assert.equal((await requestServer(port, '/index.html', 'POST')).status, 405);
    assert.equal((await requestServer(port, '/index.html', 'HEAD')).body, '');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
