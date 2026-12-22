import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('project branding points to a real committed root-relative PNG', () => {
  const config = fs.readFileSync(new URL('../app.config.ts', import.meta.url), 'utf8');
  const logo = config.match(/logoUrl:\s*['"]([^'"]+)['"]/)?.[1];
  assert.equal(logo, './assets/images/icon.png');
  const bytes = fs.readFileSync(new URL(`../${logo}`, import.meta.url));
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual(bytes, fs.readFileSync(new URL('../pwa/assets/icon-512.png', import.meta.url)));
});
