import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { findPlace } from '../pwa/lib/model.js';

const source = fs.readFileSync(new URL('../pwa/app.js', import.meta.url), 'utf8');
const places = JSON.parse(fs.readFileSync(new URL('../pwa/data/places.json', import.meta.url)));
function between(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
}

test('valid hash selection clears incompatible search before rendering and selecting by ID', () => {
  const place = places.find(item => item.categoryId === 'cinemas');
  const search = { value: 'несовпадающий поиск' };
  const state = { places, selectedId: null, query: search.value, categoryIds: new Set(['foodnation']), mode: 'food' };
  const events = [];
  const context = vm.createContext({ URLSearchParams, state, ready: true,
    location: { hash: `#place=${encodeURIComponent(place.id)}` }, findPlace,
    $: () => search, toast: message => assert.fail(message),
    renderResults: () => { events.push('render'); assert.equal(state.query, ''); assert.ok(state.categoryIds.has(place.categoryId)); },
    selectPlace: (id, options) => { events.push('select'); assert.equal(id, place.id); assert.equal(options.focus, false); }
  });
  vm.runInContext(between('function selectFromHash() {', 'async function getJSON'), context);
  context.selectFromHash();
  assert.equal(search.value, '');
  assert.equal(state.mode, 'all');
  assert.deepEqual(events, ['render', 'select']);
});

test('update handler always enables another attempt after no update or failed activation', async () => {
  const body = between("$('update-button').addEventListener", "$('update-dismiss').addEventListener");
  for (const outcome of ['false', 'throw', 'true', 'not-ready']) {
    const button = { disabled: false };
    const statuses = [];
    let callback;
    const context = vm.createContext({
      $: () => ({ ...button, addEventListener: (_, handler) => { callback = handler; } }),
      pwa: outcome === 'not-ready' ? undefined : { update: async () => {
        assert.equal(button.disabled, true);
        if (outcome === 'throw') throw new Error('Activation failed');
        return outcome === 'true';
      } },
      toast: message => statuses.push(message)
    });
    // Registration and control are a DOM boundary; the actual application callback runs unchanged.
    context.$ = () => Object.assign(button, { addEventListener: (_, handler) => { callback = handler; } });
    vm.runInContext(body, context);
    await callback();
    assert.equal(button.disabled, false, outcome);
    assert.equal(statuses.length, outcome === 'true' ? 0 : 1, outcome);
  }
});

test('closing card resolves freshly rendered list button after the render frame, not stale DOM', () => {
  const state = { selectedId: 'place-test', categoryOpen: false };
  let pending;
  let focusCount = 0;
  let currentItems = [];
  const list = { querySelectorAll: () => currentItems };
  const sheet = { hidden: false };
  const listButton = { setAttribute: (name, value) => assert.equal(value, 'true') };
  const context = vm.createContext({ state, previousFocusPlaceId: 'place-test',
    previousFocus: { isConnected: false, focus: () => assert.fail('Stale element must not be focused') },
    app: { classList: { remove: () => {} } },
    explorer: { classList: { add: value => assert.equal(value, 'list-open') } },
    mobile: { matches: true },
    $: id => ({ 'place-list': list, 'place-sheet': sheet, 'list-button': listButton,
      search: { focus: () => assert.fail('A new list button exists') } })[id],
    updateURL: () => {}, updatePadding: () => {}, requestAnimationFrame: callback => { pending = callback; }
  });
  vm.runInContext(between('function closeCard(', 'function selectPlace('), context);
  context.closeCard();
  assert.equal(state.selectedId, null);
  assert.equal(sheet.hidden, true);
  assert.equal(focusCount, 0);
  currentItems = [{ dataset: { placeId: 'place-test' }, focus: () => { focusCount += 1; } }];
  pending();
  assert.equal(focusCount, 1);
});
