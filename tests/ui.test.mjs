import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../pwa/index.html', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../pwa/app.js', import.meta.url), 'utf8');
const ui = fs.readFileSync(new URL('../pwa/lib/ui.js', import.meta.url), 'utf8');

test('all concrete UI element references exist, with no duplicate IDs', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size);
  const refs = [...(app + ui).matchAll(/\$\('([^']+)'\)/g)].map(match => match[1]);
  refs.forEach(id => assert.ok(ids.includes(id), `missing ${id}`));
});
test('cards never interpolate source data as HTML', () => {
  assert.ok(!/\.innerHTML\s*=|\.setHTML\(|insertAdjacentHTML/.test(app + ui));
  assert.match(ui, /\.textContent\s*=/);
  assert.match(ui, /link\.rel = 'noopener noreferrer'/);
  assert.match(ui, /safeUrl\(url\)/);
});
test('PWA resource links stay relative and originals are not embedded', () => {
  assert.match(html, /href="\.\/manifest\.webmanifest"/);
  assert.match(html, /src="\.\/vendor\/mapbox-gl\.js"/);
  assert.match(html, /src="\.\/app\.js"/);
  assert.ok(!html.includes('<iframe'));
  assert.match(html, /viewport-fit=cover/);
});
test('sheet drag is isolated to handle, not scrolling content', () => {
  assert.match(app, /\$\('sheet-handle'\)\.addEventListener\('pointerdown'/);
  assert.ok(!/\$\('sheet-content'\)\.addEventListener\('pointerdown'/.test(app));
  assert.match(app, /state\.selectedId = id/);
  assert.match(app, /findPlace\(state\.places, id\)/);
});
