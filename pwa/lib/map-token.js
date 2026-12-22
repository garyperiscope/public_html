const TOKEN_STORAGE_KEY = 'ayda.mapbox-public-token.v1';
const isPublicToken = value => typeof value === 'string' && value.length < 2048 && /^pk\.[A-Za-z0-9._-]+$/.test(value);

// Read the existing client configuration without executing the original HTML.
// Secret/server tokens are intentionally not accepted.
export function readPublicTokenFromHtml(html) {
  const match = String(html).match(/mapboxgl\.accessToken\s*=\s*(['"])(pk\.[A-Za-z0-9._-]+)\1/);
  return match && isPublicToken(match[2]) ? match[2] : '';
}
export async function resolveMapboxToken(source = '../index.html', options = {}) {
  const fetcher = options.fetcher || globalThis.fetch;
  const baseUrl = options.baseUrl || globalThis.location?.href;
  const online = options.online ?? globalThis.navigator?.onLine !== false;
  let storage = options.storage;
  if (storage === undefined) {
    try { storage = globalThis.localStorage; } catch { storage = null; }
  }
  let cached = '';
  try { cached = storage?.getItem(TOKEN_STORAGE_KEY) || ''; } catch { /* Storage is optional. */ }
  if (!isPublicToken(cached)) cached = '';
  if (!online) return cached;
  const base = new URL(baseUrl);
  const url = new URL(source, base);
  if (url.origin !== base.origin || !/^https?:$/.test(url.protocol)) throw new Error('Настройка Mapbox должна загружаться с адреса исходного проекта.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetcher(url.href, { credentials: 'omit', cache: 'no-cache', signal: controller.signal });
    if (!response.ok) return cached;
    const token = readPublicTokenFromHtml(await response.text());
    if (!token) return cached;
    try { storage?.setItem(TOKEN_STORAGE_KEY, token); } catch { /* The online map still works. */ }
    return token;
  } catch {
    return cached;
  } finally {
    clearTimeout(timer);
  }
}
