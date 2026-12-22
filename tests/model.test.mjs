import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  CATEGORIES, buildFeatureCollections, filterPlaces, findPlace, safeUrl,
  sheetNextState, categoryLayerChanges,
} from '../pwa/lib/model.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8'));
const places = readJSON(join(root, 'pwa/data/places.json'));
const review = readJSON(join(root, 'pwa/data/review.json'));
const summary = readJSON(join(root, 'pwa/data/import-summary.json'));
const categoryPlaces = (id) => places.filter((p) => p.categoryId === id);
const sourceNames = ['interestingplaces', 'foodnation', 'parks', 'hostdolp'];
const categories = [
  'interestingplaces', 'theatre', 'monuments', 'mosque', 'church', 'viewpoints',
  'murals', 'nationparks', 'parks', 'embankment', 'hostdolp', 'infos', 'foodnation',
  'amusements', 'cinemas', 'dolphins', 'beach', 'micros', 'transport', 'other',
];

function importData(projectRoot = root, outputDir) {
  const args = [join(root, 'tools/import-places.py'), '--project-root', projectRoot];
  if (outputDir) args.push('--output-dir', outputDir);
  return execFileSync('python3', args, { cwd: root, encoding: 'utf8' });
}

function fixture(callback) {
  const dir = mkdtempSync(join(tmpdir(), 'ayda-import-'));
  const output = join(dir, 'data');
  mkdirSync(join(dir, 'geo'));
  for (const name of sourceNames) cpSync(join(root, `geo/${name}.geojson`), join(dir, `geo/${name}.geojson`));
  cpSync(join(root, 'index.html'), join(dir, 'index.html'));
  mkdirSync(output);
  cpSync(join(root, 'pwa/data/places.json'), join(output, 'places.json'));
  try { callback(dir, output); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function modifyJSON(path, callback) {
  const value = readJSON(path);
  callback(value);
  writeFileSync(path, JSON.stringify(value));
}

function pointInRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]; const b = ring[j];
    if ((a[1] > point[1]) !== (b[1] > point[1]) &&
        point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function pointInPolygon(point, rings) {
  return pointInRing(point, rings[0]) && rings.slice(1).every((ring) => !pointInRing(point, ring));
}

test('persisted places.json is a canonical ARRAY with 261 unique nonempty IDs and complete records', () => {
  assert.ok(Array.isArray(places));
  assert.equal(places.length, 261);
  assert.equal(new Set(places.map((p) => p.id)).size, places.length);
  const fields = ['id', 'title', 'categoryId', 'description', 'images', 'address', 'website', 'phone', 'rating', 'geometry', 'anchor', 'provenance'];
  for (const place of places) {
    assert.deepEqual(Object.keys(place).sort(), [...fields].sort());
    for (const field of ['id', 'title', 'categoryId', 'description', 'address', 'website', 'phone']) assert.equal(typeof place[field], 'string');
    assert.ok(place.id.length > 0 && place.title.length > 0);
    assert.ok(categories.includes(place.categoryId));
    assert.ok(Array.isArray(place.images));
    assert.ok(place.rating === null || Number.isFinite(place.rating));
    assert.ok(place.geometry && ['Point', 'Polygon', 'MultiPolygon'].includes(place.geometry.type));
    assert.equal(place.anchor.length, 2);
    assert.ok(place.anchor.every(Number.isFinite));
    assert.ok(Math.abs(place.anchor[0]) <= 180 && Math.abs(place.anchor[1]) <= 90);
    assert.ok(place.provenance.length > 0);
    assert.ok(place.provenance.every((p) => p.source && p.snapshotHash && p.snapshot));
  }
});

test('all original category IDs and icon filenames are available with Russian labels/groups', () => {
  assert.deepEqual(CATEGORIES.map((c) => c.id), categories);
  assert.equal(new Set(CATEGORIES.map((c) => c.id)).size, 20);
  for (const item of CATEGORIES) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'label', 'group', 'icon', 'color', 'layerIds'].sort());
    assert.match(item.label, /[А-Яа-яЁё]/u);
    assert.match(item.group, /[А-Яа-яЁё]/u);
    assert.match(item.color, /^#[\da-f]{6}$/iu);
    assert.match(item.icon, /^[a-z_]+\.svg$/u);
    assert.doesNotThrow(() => readFileSync(join(root, 'svg', item.icon)));
    if (!['parks', 'nationparks'].includes(item.id)) assert.deepEqual(item.layerIds, [`ayda-${item.id}`]);
  }
  assert.equal(CATEGORIES.find((c) => c.id === 'monuments').label, 'Памятники и городское искусство');
  assert.equal(CATEGORIES.find((c) => c.id === 'micros').label, 'Музыка и сцена');
});

test('actual category counts preserve music 3, cinemas 3, all food 63, hostels 27 and amusements 20', () => {
  const expected = { interestingplaces: 6, theatre: 8, monuments: 37, mosque: 14, church: 19,
    viewpoints: 1, murals: 1, nationparks: 0, parks: 45, embankment: 1, hostdolp: 27,
    infos: 1, foodnation: 63, amusements: 20, cinemas: 3, dolphins: 1, beach: 7,
    micros: 3, transport: 3, other: 1 };
  for (const [id, count] of Object.entries(expected)) assert.equal(categoryPlaces(id).length, count, id);
  assert.deepEqual(summary.categoryCounts, expected);
  assert.ok(categoryPlaces('micros').some((p) => p.title === 'Амфитеатр'));
  assert.equal(findPlace(places, categoryPlaces('foodnation').find((p) => p.title === 'Агдаш').id).rating, 5);
  assert.equal(categoryPlaces('foodnation').find((p) => p.title === 'Чечевица').rating, 4.6);
  assert.equal(categoryPlaces('hostdolp').find((p) => p.title === 'Отель Open City').rating, null);
});

test('same-name originals remain separate records, selected and retrieved only by ID', () => {
  for (const [title, count] of [['Ключ', 2], ['Возрождение', 2], ['Дикий пляж', 2], ['Халяль', 4], ['Базар Мазар', 2]]) {
    const matches = places.filter((p) => p.title === title);
    assert.equal(matches.length, count, title);
    assert.equal(new Set(matches.map((p) => p.id)).size, count);
    assert.equal(new Set(matches.map((p) => JSON.stringify(p.anchor))).size, count);
    for (const item of matches) assert.equal(findPlace(places, item.id), item);
  }
  assert.equal(findPlace(places, 'Ключ'), null);
  assert.equal(findPlace(places, 'missing-id'), null);
  assert.equal(findPlace(places, undefined), null);
});

test('the three transport records preserve exact original names and coordinates with stable persisted IDs', () => {
  const transport = categoryPlaces('transport');
  assert.deepEqual(transport.map((p) => [p.id, p.title, p.anchor]), [
    ['transport-begishevo', 'Аэропорт Бегишево', [52.101333, 55.564404]],
    ['transport-chelny-railway', 'Набережные Челны, вокзал станции КбшЖД', [52.276329, 55.672221]],
    ['transport-railway-station', 'Железнодорожная станция', [52.173562, 55.619446]],
  ]);
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  for (const p of transport) {
    assert.ok(html.includes(p.title));
    assert.ok(html.includes(p.anchor.join(', ')));
    assert.equal(p.provenance[0].source, 'index.html#newPoints');
  }
});

test('the two dolphinarium representations merge using exact location plus OSM/XID identity evidence', () => {
  const dolphin = categoryPlaces('dolphins')[0];
  assert.equal(dolphin.id, 'place-osm-way-86693782');
  assert.deepEqual(dolphin.anchor, [52.2990189, 55.6747589]);
  assert.equal(dolphin.provenance.length, 2);
  assert.deepEqual(dolphin.provenance.map((p) => p.source), ['geo/interestingplaces.geojson', 'geo/hostdolp.geojson']);
  assert.equal(dolphin.images.length, 2);
  assert.ok(dolphin.description.includes('стационарный дельфинарий'));
  assert.ok(dolphin.description.includes('яркие шоу-программы'));
  const decision = review.find((r) => r.kind === 'merged_duplicate');
  assert.equal(decision.status, 'resolved');
  assert.equal(decision.canonicalId, dolphin.id);
  assert.equal(decision.evidence.osm, 'way/86693782');
  assert.equal(decision.evidence.xid, 'W86693782');
});

test('all five malformed host records are preserved in review and never converted into mapped places', () => {
  const original = readJSON(join(root, 'geo/hostdolp.geojson')).features.filter((f) => !f.geometry);
  const invalid = review.filter((r) => r.kind === 'invalid_geometry');
  assert.equal(original.length, 5);
  assert.equal(invalid.length, 5);
  for (const item of invalid) {
    assert.equal(item.status, 'pending');
    assert.equal(item.provenance[0].source, 'geo/hostdolp.geojson');
    assert.equal(item.provenance[0].snapshot.geometry, null);
    assert.ok(original.some((f) => f.properties.id === item.provenance[0].snapshot.properties.id));
    assert.ok(!places.some((p) => p.provenance.some((v) => v.snapshotHash === item.provenance[0].snapshotHash)));
  }
  assert.equal(summary.invalidGeometryRecords, 5);
});

test('all 28 unnamed parks get the truthful shared label and an explicit note, not guessed names', () => {
  const unnamed = categoryPlaces('parks').filter((p) => p.title === 'Парк / сквер без названия');
  assert.equal(unnamed.length, 28);
  for (const p of unnamed) {
    assert.ok(p.description.includes('Название отсутствует'));
    assert.ok(p.provenance[0].notes.includes('unnamed'));
    assert.ok(!p.provenance[0].snapshot.properties.name);
  }
  assert.equal(review.filter((r) => r.kind === 'unnamed').length, 28);
  assert.equal(new Set(unnamed.map((p) => p.id)).size, 28);
});

test('park polygons are original geometries and anchors lie within actual polygon interiors', () => {
  for (const park of categoryPlaces('parks')) {
    assert.equal(park.geometry.type, 'Polygon');
    assert.deepEqual(park.geometry, park.provenance[0].snapshot.geometry);
    assert.ok(pointInPolygon(park.anchor, park.geometry.coordinates), park.id);
  }
});

test('buildFeatureCollections produces every place anchor and 45 real polygons with canonical feature/property IDs', () => {
  const { points, areas } = buildFeatureCollections(places);
  assert.equal(points.type, 'FeatureCollection');
  assert.equal(areas.type, 'FeatureCollection');
  assert.equal(points.features.length, 261);
  assert.equal(areas.features.length, 45);
  for (const feature of [...points.features, ...areas.features]) {
    const place = findPlace(places, feature.id);
    assert.ok(place);
    assert.deepEqual(feature.properties, { placeId: place.id, title: place.title, categoryId: place.categoryId });
    assert.deepEqual(feature.geometry, feature.geometry.type === 'Point'
      ? { type: 'Point', coordinates: place.anchor } : place.geometry);
  }
  assert.deepEqual(buildFeatureCollections([]), { points: { type: 'FeatureCollection', features: [] }, areas: { type: 'FeatureCollection', features: [] } });
  assert.equal(buildFeatureCollections([{ ...places[0], anchor: [NaN, 55] }]).points.features.length, 0);
  const synthetic = { ...categoryPlaces('parks')[0], id: 'multi-fixture', geometry: { type: 'MultiPolygon', coordinates: [categoryPlaces('parks')[0].geometry.coordinates] } };
  assert.equal(buildFeatureCollections([synthetic]).areas.features[0].geometry.type, 'MultiPolygon');
});

test('filterPlaces handles Set/array categories and favorites, intersections, empty versus omitted category sets', () => {
  assert.equal(filterPlaces(places).length, 261);
  assert.equal(filterPlaces(places, { categoryIds: [] }).length, 0);
  assert.equal(filterPlaces(places, { categoryIds: new Set() }).length, 0);
  assert.equal(filterPlaces(places, { categoryIds: ['foodnation'] }).length, 63);
  assert.equal(filterPlaces(places, { categoryIds: new Set(['micros', 'cinemas']) }).length, 6);
  const key = places.find((p) => p.title === 'Ключ').id;
  const food = categoryPlaces('foodnation')[0].id;
  assert.deepEqual(filterPlaces(places, { favoritesOnly: true, favoriteIds: new Set([key]) }).map((p) => p.id), [key]);
  assert.deepEqual(filterPlaces(places, { favoritesOnly: true, favoriteIds: [key, food], categoryIds: ['foodnation'] }).map((p) => p.id), [food]);
  assert.equal(filterPlaces(places, { favoritesOnly: true }).length, 0);
});

test('query matches Russian case, Unicode normalization and ё/e in titles, addresses and descriptions', () => {
  assert.ok(filterPlaces(places, { query: 'ТИХИЙ БОБЕР' }).some((p) => p.title === 'Тихий бобёр'));
  assert.ok(filterPlaces(places, { query: 'академика королева' }).some((p) => p.address.includes('Королёва')));
  assert.ok(filterPlaces(places, { query: 'стационарный дельфинарий' }).some((p) => p.categoryId === 'dolphins'));
  assert.ok(filterPlaces(places, { query: 'ИЛЛЮЗИУМ' }).some((p) => p.title === 'Иллюзиум'));
  assert.ok(filterPlaces(places, { query: 'ТИХИИ\u0306 БОБЕ\u0308Р' }).some((p) => p.title === 'Тихий бобёр'));
  assert.equal(filterPlaces(places, { query: '   ' }).length, 261);
  assert.equal(filterPlaces(places, { query: 'xyz-no-such-place' }).length, 0);
});

test('safeUrl rejects unsafe protocols, placeholders, malformed URLs, credentials and traversal', () => {
  for (const value of [null, undefined, 123, {}, '', '   ', 'Нет данных', 'Нет информации', 'null', 'N/A', '#', '-',
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:image/png;base64,AAAA', 'file:///tmp/x', 'ftp://site.test/x',
    '//site.test/x', '/img/gorplaj.jpg', '../img/x.jpg', './data/x.jpg', 'https:', 'https://',
    'https://site.test:bad/path', 'https://user:pass@site.test/path', 'https://site.test/\npath',
    'https://site.test\\evil', './assets/../secret', './assets/%2e%2e/secret', './assets/a/%2e%2e/x',
    './assets/%5c..%5csecret', './assets/', './assets/%00foo']) assert.equal(safeUrl(value), '', String(value));
});

test('safeUrl accepts http/https, internationalized hosts and safe ./assets/ URLs; persisted image URLs are safe', () => {
  for (const value of ['https://site.test/x?a=1&b=2', 'http://site.test/x', 'https://кафекомпот.рф/',
    './assets/categories/museum.svg', './assets/images/photo.jpg', './assets/photo.jpg?width=200',
    'https://upload.wikimedia.org/wikipedia/commons/b/b9/Прыжок_через_кольцо.jpg']) assert.equal(safeUrl(value), value);
  assert.equal(safeUrl('  https://site.test/path  '), 'https://site.test/path');
  for (const p of places) {
    for (const image of p.images) {
      assert.equal(safeUrl(image), image);
      assert.ok(image.startsWith('https://') || image.startsWith('./assets/'));
    }
    if (p.website) assert.equal(safeUrl(p.website), p.website);
  }
  assert.equal(places.find((p) => p.title === 'Чишма').images.length, 0);
  assert.equal(places.find((p) => p.title === 'МюнхеН').images.length, 0);
});

test('categoryLayerChanges covers all 23 registry layers once, including three park and two national-park layers', () => {
  assert.deepEqual(CATEGORIES.find((c) => c.id === 'parks').layerIds, ['ayda-parks-fill', 'ayda-parks-line', 'ayda-parks']);
  assert.deepEqual(CATEGORIES.find((c) => c.id === 'nationparks').layerIds, ['national-park', 'national-park_tint-band']);
  const changes = categoryLayerChanges(new Set(['parks', 'nationparks']));
  const registryIds = CATEGORIES.flatMap((c) => c.layerIds);
  assert.equal(changes.length, 23);
  assert.equal(new Set(changes.map((c) => c.layerId)).size, changes.length);
  assert.deepEqual(changes.map((c) => c.layerId), registryIds);
  for (const change of changes) assert.equal(change.visibility,
    ['ayda-parks-fill', 'ayda-parks-line', 'ayda-parks', 'national-park', 'national-park_tint-band'].includes(change.layerId) ? 'visible' : 'none');
  assert.ok(categoryLayerChanges([]).every((c) => c.visibility === 'none'));
  assert.ok(categoryLayerChanges(categories).every((c) => c.visibility === 'visible'));
  const eat = categoryLayerChanges(['foodnation']);
  assert.deepEqual(eat.filter((c) => c.visibility === 'visible'), [{ layerId: 'ayda-foodnation', visibility: 'visible' }]);
});

test('sheetNextState expands/contracts compact, medium, full one step and clamps both ends', () => {
  assert.equal(sheetNextState('compact', 'up'), 'medium');
  assert.equal(sheetNextState('medium', 'up'), 'full');
  assert.equal(sheetNextState('full', 'up'), 'full');
  assert.equal(sheetNextState('full', 'down'), 'medium');
  assert.equal(sheetNextState('medium', 'down'), 'compact');
  assert.equal(sheetNextState('compact', 'down'), 'compact');
  assert.equal(sheetNextState('compact', 1), 'medium');
  assert.equal(sheetNextState('full', -1), 'medium');
  assert.equal(sheetNextState('medium', 'expand'), 'full');
  assert.equal(sheetNextState('medium', 'collapse'), 'compact');
  assert.equal(sheetNextState('medium', 'invalid'), 'medium');
  assert.equal(sheetNextState('invalid', 'down'), 'compact');
});

test('summary is honest about source/category counts, image/rating limits, aliases and review', () => {
  assert.equal(summary.inputRecords, 267);
  assert.equal(summary.canonicalRecords, 261);
  assert.equal(summary.anchorPoints, 261);
  assert.deepEqual(summary.geometryCounts, { Point: 216, Polygon: 45 });
  assert.equal(summary.mergedDuplicateDecisions, 1);
  assert.equal(summary.unnamedRecords, 28);
  assert.equal(summary.reviewRecords, review.length);
  assert.equal(summary.reviewRecords, 59);
  assert.equal(summary.limitations.length, 10);
});

test('two actual reimports preserve every ID and exact persisted data bytes without modifying originals', () => {
  const paths = ['places.json', 'review.json', 'import-summary.json'].map((name) => join(root, 'pwa/data', name));
  const before = paths.map((path) => readFileSync(path, 'utf8'));
  const originals = ['index.html', ...sourceNames.map((name) => `geo/${name}.geojson`)];
  const hashes = () => originals.map((name) => createHash('sha256').update(readFileSync(join(root, name))).digest('hex'));
  const originalHashes = hashes();
  importData();
  importData();
  assert.deepEqual(paths.map((path) => readFileSync(path, 'utf8')), before);
  assert.deepEqual(hashes(), originalHashes);
  assert.deepEqual(readJSON(paths[0]).map((p) => p.id), places.map((p) => p.id));
});

test('reordering source rows preserves manually curated existing IDs by provenance snapshot, never row number', () => {
  fixture((dir, output) => {
    const target = places.find((p) => p.title === 'Памятник пожарному автомобилю');
    modifyJSON(join(output, 'places.json'), (records) => { records.find((p) => p.id === target.id).id = 'curated-do-not-regenerate'; });
    modifyJSON(join(dir, 'geo/interestingplaces.geojson'), (data) => data.features.reverse());
    importData(dir, output);
    const updated = readJSON(join(output, 'places.json'));
    assert.equal(updated.find((p) => p.title === target.title).id, 'curated-do-not-regenerate');
    assert.equal(updated.length, 261);
    assert.equal(readJSON(join(output, 'review.json')).filter((r) => r.kind.startsWith('unmatched')).length, 0);
  });
});

test('OSM identity preserves curated ID when source name, metadata and location change', () => {
  fixture((dir, output) => {
    const target = places.find((p) => p.title === 'Отель Open City');
    modifyJSON(join(output, 'places.json'), (records) => { records.find((p) => p.id === target.id).id = 'curated-open-city'; });
    modifyJSON(join(dir, 'geo/hostdolp.geojson'), (data) => {
      const feature = data.features.find((f) => f.properties.osm === 'way/163124548');
      feature.properties.name = 'Изменённое имя';
      feature.properties.id = 'changed-source-id';
      feature.properties.xid = null;
      feature.geometry.coordinates = [52.39, 55.73];
    });
    importData(dir, output);
    const updated = readJSON(join(output, 'places.json'));
    const match = updated.find((p) => p.id === 'curated-open-city');
    assert.ok(match);
    assert.deepEqual(match.anchor, [52.39, 55.73]);
    assert.equal(match.title, target.title); // useful canonical edits are not overwritten
    assert.equal(match.provenance.length, 2);
    assert.equal(updated.length, 261);
  });
});

test('XID identity alone preserves curated IDs after snapshot/OSM/source-ID changes', () => {
  fixture((dir, output) => {
    modifyJSON(join(output, 'places.json'), (records) => { records.find((p) => p.title === 'JOY').id = 'curated-joy'; });
    modifyJSON(join(dir, 'geo/hostdolp.geojson'), (data) => {
      const f = data.features.find((f) => f.properties.xid === 'N4195061605');
      f.properties.osm = null;
      f.properties.id = null;
      f.properties.name = 'Новое имя JOY';
    });
    importData(dir, output);
    assert.ok(readJSON(join(output, 'places.json')).some((p) => p.id === 'curated-joy'));
    assert.equal(readJSON(join(output, 'review.json')).filter((r) => r.kind.startsWith('unmatched')).length, 0);
  });
});

test('changed snapshot without any persistent identifier is queued, not assigned a fresh ID or deduped by name', () => {
  fixture((dir, output) => {
    const target = places.find((p) => p.title === 'Памятник пожарному автомобилю');
    modifyJSON(join(dir, 'geo/interestingplaces.geojson'), (data) => {
      data.features.find((f) => f.properties.name === target.title).properties.Описание = 'Изменённый снимок без идентификатора';
    });
    importData(dir, output);
    const updated = readJSON(join(output, 'places.json'));
    assert.equal(updated.length, 261);
    assert.deepEqual(updated.find((p) => p.id === target.id), target);
    const queue = readJSON(join(output, 'review.json'));
    assert.equal(queue.filter((r) => r.kind === 'unmatched_new').length, 1);
    assert.equal(queue.find((r) => r.kind === 'unmatched_new').candidate.id, '');
    assert.equal(queue.find((r) => r.kind === 'unmatched_existing').canonicalId, target.id);
  });
});

test('new same-name source object is quarantined on reimport while all old names/IDs remain separate', () => {
  fixture((dir, output) => {
    modifyJSON(join(dir, 'geo/foodnation.geojson'), (data) => {
      const f = structuredClone(data.features.find((f) => f.properties.Название === 'Халяль'));
      f.geometry.coordinates = [52.5, 55.8];
      f.properties['Карточка организации'] = 'https://yandex.ru/maps/org/khalyal/999999999999';
      f.properties.Адрес = 'Новый адрес';
      data.features.push(f);
    });
    importData(dir, output);
    const updated = readJSON(join(output, 'places.json'));
    assert.equal(updated.length, 261);
    assert.equal(updated.filter((p) => p.title === 'Халяль').length, 4);
    const queue = readJSON(join(output, 'review.json')).filter((r) => r.kind === 'unmatched_new');
    assert.equal(queue.length, 1);
    assert.deepEqual(queue[0].candidate.anchor, [52.5, 55.8]);
  });
});

test('malformed new geometries are quarantined, not anchored at zero or coercively repaired', () => {
  fixture((dir, output) => {
    modifyJSON(join(dir, 'geo/hostdolp.geojson'), (data) => {
      for (const geometry of [{ type: 'Point', coordinates: [null, 55] },
        { type: 'Point', coordinates: [52, 100] }, { type: 'Point', coordinates: ['52', '55'] },
        { type: 'Polygon', coordinates: [[[52, 55], [53, 55], [53, 56]]] }]) {
        data.features.push({ type: 'Feature', properties: { name: 'Ошибка геометрии', subkind: 'hostel' }, geometry });
      }
    });
    importData(dir, output);
    assert.equal(readJSON(join(output, 'places.json')).length, 261);
    assert.equal(readJSON(join(output, 'review.json')).filter((r) => r.kind === 'invalid_geometry').length, 9);
  });
});
