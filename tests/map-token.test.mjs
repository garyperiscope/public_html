import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readPublicTokenFromHtml, resolveMapboxToken } from '../pwa/lib/map-token.js';

const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const publicToken = readPublicTokenFromHtml(source);
const baseUrl = 'https://example.test/public_html/pwa/';
function storage(initial = '') {
  let value = initial;
  return { getItem: () => value, setItem: (_, next) => { value = next; }, get value() { return value; } };
}
test('loader reads existing public client setting without copying it into new configuration', () => {
  assert.ok(publicToken.startsWith('pk.'));
  assert.equal(readPublicTokenFromHtml('mapboxgl.accessToken = "sk.example-server-token";'), '');
  assert.equal(readPublicTokenFromHtml('mapboxgl.accessToken = "javascript:alert(1)";'), '');
  const config = JSON.parse(fs.readFileSync(new URL('../pwa/data/map-config.json', import.meta.url)));
  assert.ok(!Object.hasOwn(config, 'accessToken'));
  assert.equal(config.tokenSource, '../index.html');
});
test('online resolver reads same-origin original HTML without executing it and saves public setting', async () => {
  const saved = storage();
  let requests = 0;
  const token = await resolveMapboxToken('../index.html', { baseUrl, storage: saved, online: true,
    fetcher: async (url, options) => {
      requests += 1;
      assert.equal(url, 'https://example.test/public_html/index.html');
      assert.equal(options.credentials, 'omit');
      return { ok: true, text: async () => source };
    }
  });
  assert.equal(token, publicToken);
  assert.equal(saved.value, publicToken);
  assert.equal(requests, 1);
});
test('offline resolver uses local public setting without requesting original HTML', async () => {
  const token = await resolveMapboxToken('../index.html', { baseUrl, storage: storage(publicToken), online: false,
    fetcher: () => assert.fail('Offline must not fetch') });
  assert.equal(token, publicToken);
});
test('unavailable storage and original HTML degrade to empty setting, preserving list fallback', async () => {
  const blocked = { getItem: () => { throw new Error('Blocked'); }, setItem: () => { throw new Error('Blocked'); } };
  assert.equal(await resolveMapboxToken('../index.html', { baseUrl, storage: blocked, online: true,
    fetcher: async () => { throw new Error('Offline'); } }), '');
  assert.equal(await resolveMapboxToken('../index.html', { baseUrl, storage: storage('sk.example-server-token'), online: false }), '');
});
test('runtime configuration cannot send requests to another origin', async () => {
  await assert.rejects(() => resolveMapboxToken('https://other.test/index.html', { baseUrl, storage: storage(), online: true,
    fetcher: () => assert.fail('Cross-origin must not fetch') }), /исходного проекта/);
});
