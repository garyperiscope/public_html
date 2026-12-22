/** Canonical IDs are persisted in data/places.json; never infer identity from a title. */
const CULTURE = 'Культура и история';
const NATURE = 'Природа и прогулки';
const SERVICE = 'Инфраструктура и питание';
const LEISURE = 'Развлечения и отдых';

function category(id, label, group, icon, color, layerIds = [`ayda-${id}`]) {
  return Object.freeze({ id, label, group, icon, color, layerIds: Object.freeze(layerIds) });
}

/** icon is a filename, resolved by the app under ./assets/categories/. */
export const CATEGORIES = Object.freeze([
  category('interestingplaces', 'Музеи', CULTURE, 'museum.svg', '#696969'),
  category('theatre', 'Театры', CULTURE, 'theatre.svg', '#bf318b'),
  category('monuments', 'Памятники и городское искусство', CULTURE, 'monument.svg', '#9b7549'),
  category('mosque', 'Мечети', CULTURE, 'mosque.svg', '#6d4a95'),
  category('church', 'Церкви и храмы', CULTURE, 'church.svg', '#9f4652'),
  category('viewpoints', 'Смотровые площадки', CULTURE, 'view.svg', '#9370db'),
  category('murals', 'Муралы', CULTURE, 'mural.svg', '#bb6b2c'),
  category('nationparks', 'Национальные парки', NATURE, 'nationpark.svg', '#388c51',
    ['national-park', 'national-park_tint-band']),
  category('parks', 'Городские парки и скверы', NATURE, 'park.svg', '#389254',
    ['ayda-parks-fill', 'ayda-parks-line', 'ayda-parks']),
  category('embankment', 'Набережные', NATURE, 'embankment.svg', '#4682b4'),
  category('hostdolp', 'Хостелы и гостиницы', SERVICE, 'hostel.svg', '#c15c3b'),
  category('infos', 'Визит-центры', SERVICE, 'info.svg', '#327bac'),
  category('foodnation', 'Кафе и рестораны национальной кухни', SERVICE, 'cafe.svg', '#ed1e79'),
  category('amusements', 'Аттракционы', LEISURE, 'amusement.svg', '#ed704f'),
  category('cinemas', 'Кинотеатры', LEISURE, 'cinema.svg', '#7562a8'),
  category('dolphins', 'Дельфинарий', LEISURE, 'dolphin.svg', '#218cba'),
  category('beach', 'Пляжи', LEISURE, 'beach.svg', '#c49a28'),
  category('micros', 'Музыка и сцена', LEISURE, 'micro.svg', '#b54894'),
  category('transport', 'Аэропорт и железнодорожные станции', 'Транспорт', 'jd.svg', '#347cb5'),
  category('other', 'Другие объекты', 'Другие объекты', 'info.svg', '#6d7782'),
]);

const asSet = (values) => values instanceof Set ? values : new Set(values ?? []);
const normalized = (value) => String(value ?? '').normalize('NFKC')
  .toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/\s+/gu, ' ').trim();

/** Omitted categoryIds means all; an explicitly empty collection means none. */
export function filterPlaces(places, {
  categoryIds, query = '', favoritesOnly = false, favoriteIds = [],
} = {}) {
  const categories = categoryIds == null ? null : asSet(categoryIds);
  const favorites = asSet(favoriteIds);
  const needle = normalized(query);
  return places.filter((place) =>
    (!categories || categories.has(place.categoryId)) &&
    (!favoritesOnly || favorites.has(place.id)) &&
    (!needle || normalized([place.title, place.address, place.description].join(' ')).includes(needle)));
}

/** Exact persisted ID lookup, never a name fallback. */
export function findPlace(places, id) {
  return places.find((place) => place.id === id) ?? null;
}

function validAnchor(anchor) {
  return Array.isArray(anchor) && anchor.length === 2 && anchor.every(Number.isFinite) &&
    Math.abs(anchor[0]) <= 180 && Math.abs(anchor[1]) <= 90;
}

/** Every mapped place gets an anchor point; polygon places additionally retain their actual area. */
export function buildFeatureCollections(places) {
  const points = { type: 'FeatureCollection', features: [] };
  const areas = { type: 'FeatureCollection', features: [] };
  for (const place of places) {
    if (!validAnchor(place.anchor)) continue;
    const properties = { placeId: place.id, title: place.title, categoryId: place.categoryId };
    points.features.push({ type: 'Feature', id: place.id, properties: { ...properties },
      geometry: { type: 'Point', coordinates: [...place.anchor] } });
    if (['Polygon', 'MultiPolygon'].includes(place.geometry?.type)) {
      areas.features.push({ type: 'Feature', id: place.id, properties: { ...properties },
        geometry: place.geometry });
    }
  }
  return { points, areas };
}

/** A safe href/src or ''. No protocol-relative URLs, credentials, traversal or arbitrary relatives. */
export function safeUrl(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || /[\u0000-\u0020\u007f\\]/u.test(value) ||
      /^(нет данных|нет информации|без данных|null|undefined|n\/?a|none|#|-)$/iu.test(value)) return '';
  if (value.startsWith('./assets/')) {
    try {
      const path = decodeURIComponent(value.split(/[?#]/u)[0]);
      if (/[\\\u0000-\u0020\u007f]/u.test(path) ||
          path.split('/').some((part, i) => i > 0 && ['.', '..'].includes(part)) ||
          path === './assets/') return '';
      const url = new URL(value, 'https://ayda.invalid/pwa/');
      return url.pathname.startsWith('/pwa/assets/') ? value : '';
    } catch { return ''; }
  }
  if (!/^https?:\/\//iu.test(value)) return '';
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password
      ? value : '';
  } catch { return ''; }
}

/** up / +1 expands, down / -1 contracts, one step at a time and clamped. */
export function sheetNextState(current, direction) {
  const states = ['compact', 'medium', 'full'];
  const index = Math.max(0, states.indexOf(current));
  const delta = direction === 'up' || direction === 'expand' || direction === 1 ? 1
    : direction === 'down' || direction === 'collapse' || direction === -1 ? -1 : 0;
  return states[Math.max(0, Math.min(states.length - 1, index + delta))];
}

/** Covers every registry layer exactly once, including polygon and basemap overlay layers. */
export function categoryLayerChanges(selectedIds) {
  const selected = asSet(selectedIds);
  const layers = new Map();
  for (const item of CATEGORIES) {
    for (const layerId of item.layerIds) {
      // A shared layer is visible if any owning category is selected.
      layers.set(layerId, layers.get(layerId) === 'visible' || selected.has(item.id) ? 'visible' : 'none');
    }
  }
  return [...layers].map(([layerId, visibility]) => ({ layerId, visibility }));
}
