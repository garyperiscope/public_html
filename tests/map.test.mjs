import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { viewPadding } from '../pwa/lib/map.js';

test('PWA basemap removes old application layers and unused sources', () => {
  const original = JSON.parse(fs.readFileSync(new URL('../style.json', import.meta.url)));
  const style = JSON.parse(fs.readFileSync(new URL('../pwa/data/basemap.json', import.meta.url)));
  assert.equal(original.layers.length, 191);
  assert.equal(style.layers.length, 173);
  assert.ok(!Object.keys(style.sources).some(id => id.startsWith('local-')));
  assert.ok(!style.sources.composite.url.includes('miigaik.'));
  assert.equal(style.layers.filter(layer => layer.id.startsWith('national-park')).length, 2);
  assert.ok(!style.layers.some(layer => /processed|points-6l41lp|ponts-899/.test(layer.id)));
  assert.ok(style.layers.every(layer => !layer.source || style.sources[layer.source]));
});
test('full mobile sheet keeps camera padding valid on narrow viewport', () => {
  global.window = { innerHeight: 844 };
  const padding = viewPadding({ mobile: true, sheetHeight: 760, width: 390 });
  assert.ok(padding.top + padding.bottom < window.innerHeight);
  assert.ok(padding.left + padding.right < 390);
  assert.equal(padding.bottom, 464);
});
test('desktop sidebar and card padding remains valid', () => {
  const padding = viewPadding({ mobile: false, sheetHeight: 500, width: 1024, categoryOpen: true });
  assert.ok(padding.left + padding.right < 1024);
  assert.ok(padding.top + padding.bottom < 768);
});
