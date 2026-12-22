#!/usr/bin/env python3
"""Import read-only original sources into the canonical PWA array.

First import bootstraps deterministic IDs ONCE. Subsequent imports match stored
provenance snapshots, OSM, XID, or source identifiers, never titles or row indexes.
Unmatched new features require review (or explicit --accept-new); unmatched old
places remain with their IDs and receive a review entry. No external dependencies.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import unquote, urlsplit

SOURCES = ('interestingplaces', 'foodnation', 'parks', 'hostdolp')
CATEGORY_IDS = ('interestingplaces', 'theatre', 'monuments', 'mosque', 'church',
                'viewpoints', 'murals', 'nationparks', 'parks', 'embankment',
                'hostdolp', 'infos', 'foodnation', 'amusements', 'cinemas',
                'dolphins', 'beach', 'micros', 'transport', 'other')
MAIN_KINDS = {'museum': 'interestingplaces', 'theatre': 'theatre',
              'historic': 'monuments', 'mosque': 'mosque', 'church': 'church',
              'view_points': 'viewpoints', 'wall_painting': 'murals',
              'embankment': 'embankment', 'info': 'infos', 'cinema': 'cinemas',
              'aquariums': 'dolphins', 'beach': 'beach', 'music': 'micros'}
TRANSPORT_IDS = ('transport-begishevo', 'transport-chelny-railway', 'transport-railway-station')
EMPTY = {'', 'нет данных', 'нет информации', 'без данных', 'null', 'undefined', 'none', 'n/a', '-', '#'}


def dump(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(value):
    return hashlib.sha256(dump(value).encode('utf-8')).hexdigest()


def text(raw):
    if not isinstance(raw, (str, int, float)) or isinstance(raw, bool):
        return ''
    value = str(raw).strip()
    return '' if value.lower() in EMPTY else value


def safe_url(raw):
    value = text(raw)
    if not value or re.search(r'[\x00-\x20\x7f\\]', value):
        return ''
    if value.startswith('./assets/'):
        path = unquote(value.split('?')[0].split('#')[0])
        if re.search(r'[\x00-\x20\x7f\\]', path) or any(p in ('.', '..') for p in path.split('/')[1:]):
            return ''
        return value if path != './assets/' else ''
    try:
        parsed = urlsplit(value)
        _ = parsed.port
        if parsed.scheme.lower() in ('http', 'https') and parsed.hostname and not parsed.username and not parsed.password:
            return value
    except (ValueError, UnicodeError):
        pass
    return ''


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def position(value):
    return (isinstance(value, list) and len(value) >= 2 and all(finite(x) for x in value)
            and abs(value[0]) <= 180 and abs(value[1]) <= 90)


def valid_polygon(rings):
    return (isinstance(rings, list) and bool(rings) and all(
        isinstance(ring, list) and len(ring) >= 4 and all(position(p) for p in ring)
        and ring[0] == ring[-1] for ring in rings))


def valid_geometry(geometry):
    if not isinstance(geometry, dict):
        return False
    kind, coordinates = geometry.get('type'), geometry.get('coordinates')
    if kind == 'Point':
        return position(coordinates)
    if kind == 'Polygon':
        return valid_polygon(coordinates)
    if kind == 'MultiPolygon':
        return isinstance(coordinates, list) and bool(coordinates) and all(valid_polygon(p) for p in coordinates)
    return False


def polygon_anchor(rings):
    """Interior scanline midpoint, accounting for holes; not a guessed entrance."""
    ys = sorted({p[1] for ring in rings for p in ring})
    candidates = [(ys[0] + ys[-1]) / 2] + [(a + b) / 2 for a, b in zip(ys, ys[1:]) if a != b]
    best = None
    for y in candidates:
        intersections = []
        for ring in rings:
            for a, b in zip(ring, ring[1:]):
                if (a[1] > y) != (b[1] > y):
                    intersections.append(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
        intersections.sort()
        for a, b in zip(intersections[::2], intersections[1::2]):
            if b > a and (best is None or b - a > best[0]):
                best = (b - a, [(a + b) / 2, y])
    if best is None:
        raise ValueError('degenerate polygon has no interior anchor')
    return best[1]


def anchor(geometry):
    if geometry['type'] == 'Point':
        return geometry['coordinates'][:2]
    polygons = [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']
    def area(rings):
        ring = rings[0]
        return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:])))
    return polygon_anchor(max(polygons, key=area))


def osm_id(raw):
    value = text(raw)
    match = re.fullmatch(r'(node|way|relation)/(\d+)', value)
    if match:
        return value
    match = re.fullmatch(r'([NWR])(\d+)', value)
    return {'N': 'node', 'W': 'way', 'R': 'relation'}[match[1]] + '/' + match[2] if match else ''


def provenance(source, index, feature):
    p = feature.get('properties') or {}
    snapshot = {'properties': copy.deepcopy(p), 'geometry': copy.deepcopy(feature.get('geometry'))}
    result = {'source': source, 'featureIndex': index, 'snapshotHash': digest(snapshot), 'snapshot': snapshot}
    for field, value in (
        ('sourceId', text(feature.get('id')) or text(p.get('id'))),
        ('osm', osm_id(p.get('osm')) or osm_id(p.get('@id')) or osm_id(p.get('id'))),
        ('xid', text(p.get('xid'))),
        ('organizationUrl', safe_url(p.get('Карточка организации'))),
    ):
        if value:
            result[field] = value
    return result


def identity_keys(entry):
    source = entry.get('source', '')
    snapshot = entry.get('snapshot')
    result = set()
    if isinstance(snapshot, dict):
        result.add(('snapshot', source, digest(snapshot)))
    if entry.get('snapshotHash'):
        result.add(('snapshot', source, entry['snapshotHash']))
    p = (snapshot or {}).get('properties', {}) if isinstance(snapshot, dict) else {}
    osm = osm_id(entry.get('osm')) or osm_id(p.get('osm')) or osm_id(p.get('@id')) or osm_id(p.get('id'))
    xid = text(entry.get('xid')) or text(p.get('xid'))
    if osm:
        result.add(('osm', osm))
    if xid:
        result.add(('xid', xid))
        if osm_id(xid):
            result.add(('osm', osm_id(xid)))
    source_id = text(entry.get('sourceId')) or text(p.get('id'))
    if source_id:
        result.add(('sourceId', source, source_id))
    organization = safe_url(entry.get('organizationUrl')) or safe_url(p.get('Карточка организации'))
    if organization:
        result.add(('organizationUrl', source, organization))
    return result


def category_id(source, properties):
    if source == 'geo/foodnation.geojson':
        return 'foodnation'
    if source == 'geo/parks.geojson':
        return 'parks'
    if source == 'index.html#newPoints':
        return 'transport'
    if source == 'geo/hostdolp.geojson':
        return {'hostel': 'hostdolp', 'amusement': 'amusements', 'dolphin': 'dolphins'}.get(properties.get('subkind'), 'other')
    return MAIN_KINDS.get(properties.get('main_kind'), 'other')


def review_entry(kind, status, reason, entry=None, **extra):
    result = {'kind': kind, 'status': status, 'reason': reason, **extra}
    if entry:
        result['provenance'] = [copy.deepcopy(entry)]
    return result


def normalize(source, feature, entry, review):
    p = feature.get('properties') or {}
    category = category_id(source, p)
    title = text(p.get('Название')) or text(p.get('name:ru')) or text(p.get('name'))
    if not title:
        title = 'Парк / сквер без названия' if category == 'parks' else 'Объект без названия'
        entry['notes'] = ['unnamed']
        review.append(review_entry('unnamed', 'pending', 'В исходных данных нет названия; имя не угадано.', entry))
    description = text(p.get('Описание')) or text(p.get('description'))
    if description == '1':
        review.append(review_entry('field_quality', 'pending', 'Описание «1» не содержит сведений об объекте и очищено.', entry, field='description'))
        description = ''
    website = safe_url(p.get('Сайт')) or safe_url(p.get('website'))
    phone = text(p.get('Телефон')) or text(p.get('phone'))
    if description and safe_url(description):
        # A URL pasted into the description is not descriptive prose.
        if description != text(p.get('Картинка')):
            website = website or safe_url(description)
        review.append(review_entry('field_quality', 'resolved', 'URL из поля описания не показан как текст; сохранён в исходном снимке и подходящем поле.', entry, field='description'))
        description = ''
    if re.fullmatch(r'\+?[\d\s()‒–—-]{7,}', description):
        phone = phone or description
        description = ''
    if category == 'parks':
        additions = []
        if 'unnamed' in entry.get('notes', []):
            additions.append('Название отсутствует в исходных данных.')
        if text(p.get('access')) == 'private':
            additions.append('В исходных данных указан частный доступ; посещение не подтверждено.')
            review.append(review_entry('access', 'pending', 'Частный сад не следует считать общедоступным парком.', entry))
        if text(p.get('note')):
            additions.append(text(p['note']))
        description = '\n\n'.join(filter(None, [description, *additions]))
    images = []
    image = text(p.get('Картинка'))
    if image:
        safe = safe_url(image)
        if safe and (safe.lower().startswith('https://') or safe.startswith('./assets/')):
            images.append(safe)
        else:
            reason = ('HTTP-изображение исключено: HTTPS и доступность не проверены.' if image.startswith('http://')
                      else 'Поле картинки не является безопасным URL. Локальное фото пляжа в карточке «МюнхеН» не привязано без проверки.' if image == '/img/gorplaj.jpg'
                      else 'Поле картинки содержит текст вместо безопасного URL.')
            review.append(review_entry('image', 'pending', reason, entry, rawValue=image))
    address = text(p.get('Адрес')) or text(p.get('address'))
    if not address:
        address = ', '.join(filter(None, [text(p.get('addr:city')), text(p.get('addr:street')), text(p.get('addr:housenumber'))]))
    rating = None
    # OpenTripMap's `rate` is a significance class, not a visitor star rating.
    supplied_rating = text(p.get('Рейтинг')) or text(p.get('rating'))
    if supplied_rating:
        try:
            value = float(supplied_rating.replace(',', '.'))
            rating = value if math.isfinite(value) else None
        except ValueError:
            review.append(review_entry('field_quality', 'pending', 'Рейтинг не является числом.', entry, field='rating'))
    return {'id': '', 'title': title, 'categoryId': category, 'description': description,
            'images': images, 'address': address, 'website': website, 'phone': phone,
            'rating': rating, 'geometry': copy.deepcopy(feature['geometry']),
            'anchor': anchor(feature['geometry']), 'provenance': [entry]}


def merge_fields(base, incoming):
    """Retain useful canonical edits; append complementary descriptions/images and provenance."""
    for field in ('title', 'categoryId', 'address', 'website', 'phone'):
        if not base.get(field):
            base[field] = incoming[field]
    new_description = incoming.get('description', '')
    if new_description and new_description not in base.get('description', ''):
        base['description'] = '\n\n'.join(filter(None, [base.get('description'), new_description]))
    for image in incoming.get('images', []):
        if image not in base.setdefault('images', []):
            base['images'].append(image)
    if base.get('rating') is None:
        base['rating'] = incoming.get('rating')
    known = {(p.get('source'), p.get('snapshotHash')) for p in base.setdefault('provenance', [])}
    for entry in incoming['provenance']:
        key = (entry['source'], entry['snapshotHash'])
        if key not in known:
            base['provenance'].append(copy.deepcopy(entry))
            known.add(key)
    return base


def dolphin_groups(records, review):
    """Only the two evidenced original representations; names alone never deduplicate."""
    ip = [p for p in records if p['categoryId'] == 'dolphins' and p['provenance'][0]['source'] == 'geo/interestingplaces.geojson']
    hosts = [p for p in records if p['categoryId'] == 'dolphins' and p['provenance'][0]['source'] == 'geo/hostdolp.geojson']
    decisions = []
    if len(ip) == len(hosts) == 1:
        a, b = ip[0], hosts[0]
        evidence = b['provenance'][0]
        if (a['title'].casefold() == b['title'].casefold() == 'дельфинарий'
                and a['anchor'] == b['anchor'] and evidence.get('osm') == 'way/86693782'
                and evidence.get('xid') == 'W86693782'):
            merge_fields(a, b)
            records.remove(b)
            decisions.append(a)
            review.append({'kind': 'merged_duplicate', 'status': 'resolved',
                'reason': 'Две исходные записи одного дельфинария объединены: точное совпадение названия и координат, подтверждение OSM/XID в hostdolp. Это не дедупликация только по имени.',
                'evidence': {'title': a['title'], 'anchor': a['anchor'], 'osm': evidence['osm'], 'xid': evidence['xid']},
                'provenance': copy.deepcopy(a['provenance']), 'decision': 'Объединены оба описания и изображения; сохранены обе исходные записи.'})
    return decisions


def read_transport(root):
    html = (root / 'index.html').read_text(encoding='utf-8')
    block = re.search(r'const\s+newPoints\s*=\s*\{(.*?)\n\s*\};', html, re.S)
    if not block:
        raise ValueError('Original index.html newPoints block was not found')
    pattern = r"coordinates:\s*\[\s*([\d.+-]+)\s*,\s*([\d.+-]+)\s*\].*?properties:\s*\{\s*name:\s*'([^']+)'\s*,\s*icon:\s*'([^']+)'"
    found = re.findall(pattern, block[1], re.S)
    if len(found) != 3:
        raise ValueError('Expected exactly three original HTML transport points')
    return [{'type': 'Feature', 'id': stable_id,
             'geometry': {'type': 'Point', 'coordinates': [float(lng), float(lat)]},
             'properties': {'name': name, 'icon': icon}}
            for stable_id, (lng, lat, name, icon) in zip(TRANSPORT_IDS, found)]


def bootstrap_id(record):
    entries = record['provenance']
    for entry in entries:
        if entry['source'] == 'index.html#newPoints':
            return entry['sourceId']
        if entry.get('osm'):
            return 'place-osm-' + entry['osm'].replace('/', '-')
    entry = entries[0]
    return 'place-' + entry['source'].split('/')[-1].split('.')[0] + '-' + digest(
        {'source': entry['source'], 'snapshotHash': entry['snapshotHash']})[:20]


def write_json(path, value):
    content = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n'
    # Do not touch files when a repeated import yields exactly the same bytes.
    if not path.exists() or path.read_text(encoding='utf-8') != content:
        path.write_text(content, encoding='utf-8')


def run(root, output, accept_new=False):
    output.mkdir(parents=True, exist_ok=True)
    places_path = output / 'places.json'
    initialized = places_path.exists()
    existing = json.loads(places_path.read_text(encoding='utf-8')) if initialized else []
    if not isinstance(existing, list):
        raise ValueError('Existing places.json must be an ARRAY; refusing to reset IDs')
    ids = [p.get('id') for p in existing]
    if any(not isinstance(i, str) or not i for i in ids) or len(set(ids)) != len(ids):
        raise ValueError('Existing canonical IDs are missing or duplicate; refusing to regenerate them')
    index = defaultdict(set)
    by_id = {p['id']: p for p in existing}
    for place in existing:
        for entry in place.get('provenance', []):
            for key in identity_keys(entry):
                index[key].add(place['id'])
    review, records, source_counts = [], [], {}
    for source in SOURCES:
        path = root / 'geo' / f'{source}.geojson'
        features = json.loads(path.read_text(encoding='utf-8'))['features']
        source_name = f'geo/{source}.geojson'
        source_counts[source_name] = len(features)
        for i, feature in enumerate(features):
            entry = provenance(source_name, i, feature)
            if not valid_geometry(feature.get('geometry')):
                review.append(review_entry('invalid_geometry', 'pending', 'Геометрия отсутствует или некорректна. Объект не добавлен на карту; исходная запись сохранена без догадок.', entry))
                continue
            try:
                records.append(normalize(source_name, feature, entry, review))
            except ValueError as error:
                review.append(review_entry('invalid_geometry', 'pending', str(error), entry))
    transports = read_transport(root)
    source_counts['index.html#newPoints'] = len(transports)
    for i, feature in enumerate(transports):
        entry = provenance('index.html#newPoints', i, feature)
        records.append(normalize('index.html#newPoints', feature, entry, review))
    dolphin_groups(records, review)
    result, seen_ids = [], set()
    for record in records:
        matches = set()
        for entry in record['provenance']:
            for key in identity_keys(entry):
                matches.update(index.get(key, set()))
        if len(matches) > 1:
            review.append({'kind': 'identity_conflict', 'status': 'pending',
                'reason': 'Снимки/идентификаторы соответствуют нескольким сохранённым ID; автоматическое слияние запрещено.',
                'candidateIds': sorted(matches), 'candidate': record})
            continue
        if matches:
            stable_id = next(iter(matches))
            if stable_id in seen_ids:
                review.append({'kind': 'identity_conflict', 'status': 'pending',
                    'reason': 'Вторая исходная запись сопоставлена тому же ID; требуется проверка, автоматическое слияние запрещено.',
                    'candidateIds': [stable_id], 'candidate': record})
                continue
            canonical = copy.deepcopy(by_id[stable_id])
            merge_fields(canonical, record)
            # Geometry updates are safe only after a provenance/identifier identity match.
            canonical['geometry'], canonical['anchor'] = record['geometry'], record['anchor']
            record = canonical
        elif initialized and not accept_new:
            review.append({'kind': 'unmatched_new', 'status': 'pending',
                'reason': 'Не найдено совпадение с сохранённым снимком, OSM/XID или идентификатором источника. Новый ID не назначен; нужна явная проверка.',
                'candidate': record})
            continue
        else:
            stable_id = bootstrap_id(record)
            record['id'] = stable_id
            if stable_id in by_id or stable_id in seen_ids:
                review.append({'kind': 'identity_conflict', 'status': 'pending',
                    'reason': 'Коллизия нового ID; запись оставлена на проверку без перезаписи данных.',
                    'candidateIds': [stable_id], 'candidate': record})
                continue
        seen_ids.add(stable_id)
        result.append(record)
        for decision in review:
            if decision['kind'] == 'merged_duplicate' and any(
                    p.get('snapshotHash') == record['provenance'][0].get('snapshotHash') for p in decision['provenance']):
                decision['canonicalId'] = stable_id
    for old in existing:
        if old['id'] not in seen_ids:
            review.append({'kind': 'unmatched_existing', 'status': 'pending',
                'reason': 'Сохранённый объект не сопоставлен текущим источникам. Старый ID и запись сохранены; удаление или смена ID не выполнялись.',
                'canonicalId': old['id'], 'provenance': copy.deepcopy(old.get('provenance', []))})
            result.append(copy.deepcopy(old))
    # Original source order on bootstrap; persisted order thereafter, including curated IDs.
    order = {place['id']: i for i, place in enumerate(existing)}
    if initialized:
        result.sort(key=lambda p: order.get(p['id'], len(existing)))
    counts = Counter(p['categoryId'] for p in result)
    geometry_counts = Counter(p['geometry']['type'] for p in result)
    limitations = [
        'Импорт только из четырёх локальных GeoJSON и трёх точек исходного HTML; актуальность, часы работы и доступность объектов не проверены внешними источниками.',
        '37 исходных historic включают городские скульптуры и военную технику; категория имеет широкое название «Памятники и городское искусство».',
        '45 полигонов parks включают парки, сады, лесные и рекреационные участки; наличие в исходном слое не подтверждает общедоступность. 28 объектов не имеют исходного названия.',
        'Национальные парки представлены только слоями подложки national-park и national-park_tint-band; локальные карточки не созданы.',
        'Якорь полигона — вычисленная внутренняя точка для карточки, не вход. Проверяются координаты и замкнутость колец, но не полная топология/самопересечения.',
        'Шесть HTTP-изображений не включены в images; HTTPS-доступность не предположена. Все внешние изображения могут быть недоступны и не проверялись.',
        'Поле картинки Чишмы содержит текст и исключено. Локальное фото gorplaj.jpg указано у ресторана «МюнхеН»; связь сомнительна, фото исключено и записано на проверку.',
        'Числовое поле rate OpenTripMap сохранено в provenance, но не принято за пользовательский рейтинг. rating получен только из явных полей Рейтинг/rating; исходные нулевые значения сохранены.',
        'Описания с «1» очищены; URL/телефон, ошибочно записанные как описание, перенесены в подходящее поле, где это однозначно. Неподтверждённый домен без протокола не превращён автоматически в website.',
        'При повторном импорте несопоставленные новые объекты попадают в review без нового ID, несопоставленные старые сохраняются. --accept-new явно разрешает добавление новых объектов после проверки.',
    ]
    summary = {'schemaVersion': 1, 'sources': source_counts,
               'inputRecords': sum(source_counts.values()), 'canonicalRecords': len(result),
               'categoryCounts': {category: counts[category] for category in CATEGORY_IDS},
               'geometryCounts': dict(sorted(geometry_counts.items())), 'anchorPoints': len(result),
               'invalidGeometryRecords': sum(r['kind'] == 'invalid_geometry' for r in review),
               'mergedDuplicateDecisions': sum(r['kind'] == 'merged_duplicate' for r in review),
               'unnamedRecords': sum(r['kind'] == 'unnamed' for r in review),
               'reviewRecords': len(review), 'reviewKindCounts': dict(sorted(Counter(r['kind'] for r in review).items())),
               'identityPolicy': 'Persisted IDs; match provenance snapshot/OSM/XID/source identifier; never names or feature indexes. Unmatched candidates are quarantined.',
               'limitations': limitations}
    write_json(places_path, result)
    write_json(output / 'review.json', review)
    write_json(output / 'import-summary.json', summary)
    print(json.dumps({k: summary[k] for k in ('inputRecords', 'canonicalRecords', 'invalidGeometryRecords', 'mergedDuplicateDecisions', 'unnamedRecords', 'reviewRecords')}, ensure_ascii=False))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project-root', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--output-dir', type=Path, help='Defaults to <project-root>/pwa/data; useful for isolated fixtures')
    parser.add_argument('--accept-new', action='store_true', help='Explicitly admit unmatched new records after review; never reset old IDs')
    args = parser.parse_args()
    run(args.project_root.resolve(), (args.output_dir or args.project_root / 'pwa' / 'data').resolve(), args.accept_new)


if __name__ == '__main__':
    main()
