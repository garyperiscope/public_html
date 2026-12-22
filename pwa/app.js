import { CATEGORIES, filterPlaces, findPlace, sheetNextState } from './lib/model.js';
import { $, renderCategories, updateCategoryChecks, renderList, renderCard } from './lib/ui.js';
import { createTouristMap, viewPadding } from './lib/map.js';
import { resolveMapboxToken } from './lib/map-token.js';
import { setupPwa } from './lib/pwa.js';

const PREFERENCES_KEY = 'ayda.preferences.v1';
const FAVORITES_KEY = 'ayda.favorites.v1';
const VIEW_KEY = 'ayda.view.v1';
const app = document.querySelector('.map-app');
const explorer = document.querySelector('.explorer');
const mobile = window.matchMedia('(max-width: 768px)');
const categoriesById = new Map(CATEGORIES.map(category => [category.id, category]));
const allCategoryIds = CATEGORIES.map(category => category.id);
function loadStored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveStored(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { toast('Браузер не разрешил сохранение. Изменения доступны только до закрытия приложения.'); }
}
const saved = loadStored(PREFERENCES_KEY, {});
const params = new URLSearchParams(location.search);
const state = {
  places: [], visible: [], categoryIds: new Set(Array.isArray(saved.categoryIds) ? saved.categoryIds.filter(id => categoriesById.has(id)) : allCategoryIds),
  favoriteIds: new Set((() => { const list = loadStored(FAVORITES_KEY, []); return Array.isArray(list) ? list.filter(id => typeof id === 'string') : []; })()),
  mode: params.get('mode') === 'food' ? 'food' : 'all', query: '', selectedId: null, sheetState: 'compact', categoryOpen: false, map: null
};
if (state.mode === 'food') state.categoryIds = new Set(['foodnation']);
let previousFocus = null;
let previousFocusPlaceId = null;
let toastTimer;
let ready = false;
let dataError = false;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}
function savePreferences() { saveStored(PREFERENCES_KEY, { categoryIds: [...state.categoryIds] }); }
function status(message) {
  $('network-status').textContent = message;
  $('network-status').hidden = !message;
}
function networkStatus() {
  if (!navigator.onLine) status('Нет сети. Список, карточки и избранное доступны из сохранённых данных. Уличная подложка и внешние фото требуют интернета.');
  else if (state.map?.localOnly) status('Показаны локальные места без уличной подложки. Подложка Mapbox требует сети.');
  else status('');
}
function updateURL() {
  const url = new URL(location.href);
  if (state.mode === 'food') url.searchParams.set('mode', 'food'); else url.searchParams.delete('mode');
  url.hash = state.selectedId ? `place=${encodeURIComponent(state.selectedId)}` : '';
  history.replaceState(null, '', url);
}
function updatePadding() {
  const height = $('place-sheet').hidden ? 0 : $('place-sheet').getBoundingClientRect().height;
  app.style.setProperty('--sheet-height', mobile.matches ? `${height}px` : '0px');
  state.map?.setPadding(viewPadding({ mobile: mobile.matches, sheetHeight: height, categoryOpen: state.categoryOpen, width: window.innerWidth }));
}
function setSheetState(next) {
  state.sheetState = next;
  $('place-sheet').dataset.state = next;
  $('sheet-handle').setAttribute('aria-label', next === 'full' ? 'Свернуть карточку' : 'Развернуть карточку');
  $('sheet-expand').textContent = next === 'compact' ? 'Подробнее' : 'Всё о месте';
  requestAnimationFrame(updatePadding);
}
function closeCard({ restoreFocus = true, rewriteURL = true } = {}) {
  state.selectedId = null;
  $('place-sheet').hidden = true;
  app.classList.remove('has-selection');
  state.map?.select(null);
  if (rewriteURL) updateURL();
  updatePadding();
  if (restoreFocus) requestAnimationFrame(() => {
    if (state.selectedId || state.categoryOpen) return;
    const listItem = [...$('place-list').querySelectorAll('[data-place-id]')]
      .find(item => item.dataset.placeId === previousFocusPlaceId);
    if (listItem && mobile.matches) {
      explorer.classList.add('list-open');
      $('list-button').setAttribute('aria-expanded', 'true');
    }
    const target = listItem || (previousFocus?.isConnected && previousFocus.getClientRects().length ? previousFocus : $('search'));
    target.focus({ preventScroll: true });
  });
}
function selectPlace(id, { focus = true } = {}) {
  const place = findPlace(state.places, id);
  if (!place) { toast('Это место не найдено в текущем наборе данных.'); return; }
  const wasOpen = Boolean(state.selectedId);
  previousFocus = document.activeElement;
  previousFocusPlaceId = previousFocus?.closest?.('[data-place-id]')?.dataset.placeId || null;
  state.selectedId = id;
  setCategoryOpen(false);
  explorer.classList.remove('list-open');
  $('list-button').setAttribute('aria-expanded', 'false');
  $('place-sheet').hidden = false;
  app.classList.add('has-selection');
  renderCard(place, categoriesById.get(place.categoryId), state.favoriteIds.has(id));
  setSheetState(wasOpen ? state.sheetState : 'compact');
  state.map?.select(place);
  updateURL();
  renderResults();
  if (focus) $(state.sheetState === 'full' ? 'sheet-collapse' : 'sheet-expand').focus({ preventScroll: true });
}
function renderResults() {
  if (!ready) return;
  state.visible = filterPlaces(state.places, { categoryIds: state.categoryIds, query: state.query, favoritesOnly: state.mode === 'favorites', favoriteIds: state.favoriteIds });
  const ids = state.visible.map(place => place.id);
  if (state.selectedId && !ids.includes(state.selectedId)) closeCard({ restoreFocus: false });
  const emptyText = state.mode === 'favorites' ? 'Добавьте место в избранное из карточки.' : 'Попробуйте другой запрос или включите больше категорий.';
  renderList(state.visible, CATEGORIES, state.favoriteIds, state.selectedId, selectPlace, emptyText);
  state.map?.setVisible(ids, state.categoryIds);
  updateCategoryChecks(state.categoryIds);
  $('category-count').textContent = state.categoryIds.size === allCategoryIds.length ? '' : state.categoryIds.size;
  $('favorite-count').textContent = state.favoriteIds.size;
  $('clear-search').hidden = !state.query;
  for (const mode of ['all', 'food', 'favorites']) {
    const active = state.mode === mode;
    $(`mode-${mode}`).classList.toggle('active', active);
    $(`mode-${mode}`).setAttribute('aria-pressed', String(active));
  }
}
function setCategoryOpen(open) {
  state.categoryOpen = open;
  $('category-panel').hidden = !open;
  $('category-button').setAttribute('aria-expanded', String(open));
  if (open) {
    closeCard({ restoreFocus: false });
    explorer.classList.remove('list-open');
    $('list-button').setAttribute('aria-expanded', 'false');
  }
  updatePadding();
}
function setMode(mode) {
  state.mode = mode;
  state.categoryIds = new Set(mode === 'food' ? ['foodnation'] : allCategoryIds);
  closeCard({ restoreFocus: false });
  savePreferences();
  updateURL();
  renderResults();
}
$('search').addEventListener('input', event => {
  state.query = event.target.value;
  renderResults();
  if (mobile.matches && state.query) {
    setCategoryOpen(false);
    explorer.classList.add('list-open');
    $('list-button').setAttribute('aria-expanded', 'true');
  }
});
$('clear-search').addEventListener('click', () => { state.query = ''; $('search').value = ''; renderResults(); $('search').focus(); });
['all', 'food', 'favorites'].forEach(mode => $(`mode-${mode}`).addEventListener('click', () => setMode(mode)));
$('reset-button').addEventListener('click', () => {
  state.query = ''; $('search').value = '';
  setMode('all'); setCategoryOpen(false); state.map?.overview();
});
$('category-button').addEventListener('click', () => setCategoryOpen(!state.categoryOpen));
for (const id of ['category-close', 'categories-done']) $(id).addEventListener('click', () => { setCategoryOpen(false); $('category-button').focus(); });
for (const [id, values] of [['categories-all', allCategoryIds], ['categories-none', []]]) $(id).addEventListener('click', () => {
  state.categoryIds = new Set(values); state.mode = 'all'; savePreferences(); updateURL(); renderResults();
});
$('list-button').addEventListener('click', () => {
  const open = !explorer.classList.contains('list-open');
  if (open) { closeCard({ restoreFocus: false }); setCategoryOpen(false); }
  explorer.classList.toggle('list-open', open);
  $('list-button').setAttribute('aria-expanded', String(open));
  if (open) $('place-list').focus({ preventScroll: true });
});
$('sheet-close').addEventListener('click', () => { closeCard(); renderResults(); });
$('sheet-expand').addEventListener('click', () => setSheetState(sheetNextState(state.sheetState, 'up')));
$('sheet-collapse').addEventListener('click', () => setSheetState(sheetNextState(state.sheetState, 'down')));
$('sheet-handle').addEventListener('click', () => setSheetState(sheetNextState(state.sheetState, state.sheetState === 'full' ? 'down' : 'up')));
$('sheet-favorite').addEventListener('click', () => {
  const id = state.selectedId;
  if (!id) return;
  if (state.favoriteIds.has(id)) state.favoriteIds.delete(id); else state.favoriteIds.add(id);
  saveStored(FAVORITES_KEY, [...state.favoriteIds]);
  const place = findPlace(state.places, id);
  if (place) {
    $('sheet-favorite').textContent = state.favoriteIds.has(id) ? 'В избранном ♥' : 'В избранное';
    $('sheet-favorite').setAttribute('aria-pressed', String(state.favoriteIds.has(id)));
  }
  renderResults();
});
let dragStart = null;
let dragged = false;
$('sheet-handle').addEventListener('pointerdown', event => {
  if (!mobile.matches) return;
  dragStart = event.clientY; dragged = false;
  $('sheet-handle').setPointerCapture(event.pointerId);
});
$('sheet-handle').addEventListener('pointerup', event => {
  if (dragStart === null) return;
  const delta = event.clientY - dragStart;
  dragStart = null;
  if (Math.abs(delta) > 30) {
    dragged = true;
    setSheetState(sheetNextState(state.sheetState, delta < 0 ? 'up' : 'down'));
  }
});
$('sheet-handle').addEventListener('click', event => {
  if (dragged) { event.stopImmediatePropagation(); event.preventDefault(); dragged = false; }
}, true);
$('sheet-handle').addEventListener('pointercancel', () => { dragStart = null; });
$('overview-button').addEventListener('click', () => state.map ? state.map.overview() : toast('Карта недоступна. Выберите место в списке.'));
$('locate-button').addEventListener('click', () => {
  if (!state.map) { toast('Карта недоступна. Геолокация не запрашивается.'); return; }
  if (!navigator.geolocation) { toast('Геолокация не поддерживается этим браузером.'); return; }
  const button = $('locate-button');
  button.disabled = true;
  navigator.geolocation.getCurrentPosition(position => {
    button.disabled = false;
    state.map.locate([position.coords.longitude, position.coords.latitude]);
  }, () => { button.disabled = false; toast('Не удалось определить местоположение. Проверьте разрешение браузера.'); }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
});
$('help-button').addEventListener('click', () => $('help-dialog').showModal());
let pwa;
$('install-button').addEventListener('click', async () => {
  if (!pwa || !await pwa.install()) $('help-dialog').showModal();
});
$('update-button').addEventListener('click', async () => {
  const button = $('update-button');
  button.disabled = true;
  try {
    if (!await pwa?.update()) toast('Обновление пока не применено. Можно попробовать ещё раз.');
  } catch {
    toast('Не удалось обновить приложение. Попробуйте ещё раз при наличии сети.');
  } finally {
    button.disabled = false;
  }
});
$('update-dismiss').addEventListener('click', () => { $('update-banner').hidden = true; });
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('help-dialog').open) return;
  if (state.categoryOpen) { setCategoryOpen(false); $('category-button').focus(); }
  else if (state.selectedId) { closeCard(); renderResults(); }
  else { explorer.classList.remove('list-open'); $('list-button').setAttribute('aria-expanded', 'false'); }
});
window.addEventListener('online', () => { state.map?.reconnect(); networkStatus(); });
window.addEventListener('offline', networkStatus);
window.addEventListener('resize', () => { updatePadding(); state.map?.resize(); });
mobile.addEventListener('change', updatePadding);
if ('ResizeObserver' in window) new ResizeObserver(updatePadding).observe($('place-sheet'));
window.addEventListener('hashchange', selectFromHash);
function selectFromHash() {
  const id = new URLSearchParams(location.hash.slice(1)).get('place');
  if (!id) { if (state.selectedId) { closeCard({ rewriteURL: false }); renderResults(); } return; }
  if (!ready || id === state.selectedId) return;
  const place = findPlace(state.places, id);
  if (!place) { toast('Ссылка указывает на место, которого нет в текущем наборе.'); return; }
  state.query = '';
  $('search').value = '';
  state.categoryIds.add(place.categoryId);
  state.mode = 'all';
  renderResults();
  selectPlace(id, { focus: false });
}
async function getJSON(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Не удалось загрузить ${path}`);
  return response.json();
}
async function initialize() {
  try {
    state.places = await getJSON('./data/places.json');
    if (!Array.isArray(state.places)) throw new Error('Неверный формат данных');
    ready = true;
    state.favoriteIds = new Set([...state.favoriteIds].filter(id => findPlace(state.places, id)));
    renderCategories(CATEGORIES, state.places, state.categoryIds, (id, checked) => {
      if (checked) state.categoryIds.add(id); else state.categoryIds.delete(id);
      state.mode = 'all'; savePreferences(); updateURL(); renderResults();
    });
    renderResults(); selectFromHash();
    $('data-status').textContent = `${state.places.length} мест из исходного проекта`;
    networkStatus();
  } catch {
    dataError = true;
    $('results-count').textContent = 'Не удалось загрузить места';
    $('place-list').textContent = 'Проверьте соединение и откройте приложение ещё раз. Для офлайн-режима нужен первый успешный запуск с сетью.';
    explorer.classList.add('list-open');
    status('Данные мест пока недоступны. Обновите страницу при наличии сети.');
    return;
  }
  try {
    const [config, style] = await Promise.all([getJSON('./data/map-config.json'), getJSON('./data/basemap.json')]);
    config.accessToken = await resolveMapboxToken(config.tokenSource);
    const view = loadStored(VIEW_KEY, null);
    if (Array.isArray(view?.center) && view.center.length === 2 && view.center.every(Number.isFinite) && view.center[0] >= -180 && view.center[0] <= 180 && view.center[1] >= -85 && view.center[1] <= 85 && Number.isFinite(view.zoom) && view.zoom >= 7 && view.zoom <= 18) config.savedView = view;
    state.map = await createTouristMap({ places: state.places, config, style, onSelect: selectPlace, onStatus: status,
      onReady: () => { updatePadding(); if (state.selectedId) state.map?.select(findPlace(state.places, state.selectedId)); renderResults(); networkStatus(); },
      onViewChange: value => { try { localStorage.setItem(VIEW_KEY, JSON.stringify(value)); } catch { /* The map still works without storage. */ } }
    });
    renderResults(); updatePadding();
    if (state.selectedId) state.map.select(findPlace(state.places, state.selectedId));
  } catch (error) {
    $('map-unavailable').hidden = false;
    explorer.classList.add('list-open');
    $('list-button').setAttribute('aria-expanded', 'true');
    status(error.message || 'Карта недоступна. Поиск и карточки работают через список.');
  }
}
initialize();
setupPwa({
  onStatus: message => { if (message && !dataError) toast(message); },
  onInstallAvailable: available => { $('install-button').textContent = available ? 'Установить приложение' : 'На экран телефона'; },
  onUpdateAvailable: () => { $('update-banner').hidden = false; }
}).then(result => { pwa = result; }).catch(() => toast('Установка и офлайн-кэш сейчас недоступны. Карта работает как обычный сайт.'));
