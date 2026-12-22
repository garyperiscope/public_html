import { CATEGORIES, buildFeatureCollections, categoryLayerChanges } from './model.js';

const EMPTY_STYLE = { version: 8, sources: {}, layers: [{ id: 'ayda-offline-background', type: 'background', paint: { 'background-color': '#efeee7' } }] };
export function viewPadding({ mobile, sheetHeight = 0, categoryOpen = false, width = 1024 }) {
  if (mobile) return { top: Math.min(245, Math.floor(window.innerHeight * 0.3)), bottom: Math.min(sheetHeight + 25, Math.floor(window.innerHeight * 0.55)), left: 25, right: 25 };
  return { top: 115, bottom: 45, left: Math.min(categoryOpen ? 765 : 400, Math.floor(width * 0.5)), right: Math.min(sheetHeight ? 395 : 70, Math.floor(width * 0.35)) };
}
export async function createTouristMap({ places, config, style, onSelect, onStatus, onReady, onViewChange }) {
  const gl = window.mapboxgl;
  if (!gl || !gl.supported()) throw new Error('WebGL недоступен. Места доступны в списке.');
  gl.accessToken = config.accessToken;
  const storedView = config.savedView;
  const center = storedView?.center || config.center;
  const zoom = storedView?.zoom || config.zoom;
  let map;
  try {
    map = new gl.Map({ container: 'map', style: navigator.onLine ? style : EMPTY_STYLE, center, zoom, minZoom: 7, maxZoom: 18, projection: 'mercator', attributionControl: true, cooperativeGestures: false });
  } catch {
    throw new Error('Не удалось запустить карту. Воспользуйтесь списком мест.');
  }
  map.addControl(new gl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new gl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
  const data = buildFeatureCollections(places);
  let currentIds = places.map(place => place.id);
  let currentCategories = new Set(CATEGORIES.map(category => category.id));
  let selected = null;
  let padding = { top: 115, bottom: 45, left: 400, right: 70 };
  let initialized = false;
  let userMarker = null;
  let localOnly = !navigator.onLine;
  let errorReported = false;
  let styleGeneration = 0;
  const categoryLookup = new Map(CATEGORIES.map(category => [category.id, category]));
  const motion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 450;
  const iconPromises = new Map();
  function getIcon(category) {
    if (!iconPromises.has(category.id)) iconPromises.set(category.id, new Promise(resolve => {
      const image = new Image(32, 32);
      const finishFallback = () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const context = canvas.getContext('2d');
        context.beginPath(); context.arc(16, 16, 12, 0, Math.PI * 2);
        context.fillStyle = category.color || '#ed1e79'; context.fill();
        context.lineWidth = 3; context.strokeStyle = '#fff'; context.stroke();
        resolve(context.getImageData(0, 0, 32, 32));
      };
      const timer = setTimeout(finishFallback, 3000);
      image.onload = () => { clearTimeout(timer); resolve(image); };
      image.onerror = () => { clearTimeout(timer); finishFallback(); };
      image.src = `./assets/categories/${category.icon}`;
    }));
    return iconPromises.get(category.id);
  }
  function syncFilters() {
    if (!initialized) return;
    const ids = ['in', ['get', 'placeId'], ['literal', currentIds]];
    categoryLayerChanges(currentCategories).forEach(({ layerId, visibility }) => {
      if (map.getLayer(layerId)) map.setLayoutProperty(layerId, 'visibility', visibility);
    });
    CATEGORIES.filter(category => category.id !== 'nationparks').forEach(category => {
      const filter = ['all', ['==', ['get', 'categoryId'], category.id], ids];
      category.layerIds.forEach(layerId => {
        if (map.getLayer(layerId)) map.setFilter(layerId, filter);
      });
    });
    const selectedId = selected && currentIds.includes(selected.id) ? selected.id : '';
    for (const id of ['ayda-selected-point', 'ayda-selected-area']) {
      if (map.getLayer(id)) map.setFilter(id, ['==', ['get', 'placeId'], selectedId]);
    }
  }
  async function addOwnLayers() {
    const generation = ++styleGeneration;
    initialized = false;
    const categories = CATEGORIES.filter(category => category.id !== 'nationparks');
    const icons = await Promise.all(categories.map(getIcon));
    if (generation !== styleGeneration) return;
    map.addSource('ayda-places', { type: 'geojson', data: data.points, promoteId: 'placeId' });
    map.addSource('ayda-areas', { type: 'geojson', data: data.areas, promoteId: 'placeId' });
    map.addLayer({ id: 'ayda-parks-fill', type: 'fill', source: 'ayda-areas', paint: { 'fill-color': '#85b986', 'fill-opacity': 0.24 } });
    map.addLayer({ id: 'ayda-parks-line', type: 'line', source: 'ayda-areas', paint: { 'line-color': '#5b9565', 'line-width': 1.5 } });
    categories.forEach((category, index) => {
      const imageId = `ayda-icon-${category.id}`;
      if (!map.hasImage(imageId)) map.addImage(imageId, icons[index]);
      map.addLayer({ id: `ayda-${category.id}`, type: 'symbol', source: 'ayda-places', filter: ['==', ['get', 'categoryId'], category.id], layout: {
        'icon-image': imageId, 'icon-size': ['interpolate', ['linear'], ['zoom'], 7, 0.55, 12, 0.8, 16, 1], 'icon-allow-overlap': false,
        ...(!localOnly ? {
          'text-field': ['step', ['zoom'], '', 12, ['get', 'title']], 'text-size': 11, 'text-max-width': 14,
          'text-offset': [0, 1.4], 'text-anchor': 'top', 'text-optional': true
        } : {})
      }, paint: { 'text-color': '#3b3440', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } });
    });
    map.addLayer({ id: 'ayda-selected-area', type: 'fill', source: 'ayda-areas', filter: ['==', ['get', 'placeId'], ''], paint: { 'fill-color': '#ed1e79', 'fill-opacity': 0.2 } });
    map.addLayer({ id: 'ayda-selected-point', type: 'circle', source: 'ayda-places', filter: ['==', ['get', 'placeId'], ''], paint: {
      'circle-radius': 20, 'circle-color': '#ed1e79', 'circle-opacity': 0.13, 'circle-stroke-width': 3, 'circle-stroke-color': '#ed1e79'
    } });
    initialized = true;
    syncFilters();
    if (selected) focus(selected);
    onReady?.({ localOnly });
  }
  map.on('style.load', () => addOwnLayers().catch(() => onStatus('Слои карты не загрузились. Используйте список мест.')));
  map.on('click', event => {
    if (!initialized) return;
    const point = event.point;
    const pointLayers = CATEGORIES.filter(category => category.id !== 'nationparks').map(category => `ayda-${category.id}`);
    const pointHits = map.queryRenderedFeatures([[point.x - 12, point.y - 12], [point.x + 12, point.y + 12]], { layers: ['ayda-selected-point', ...pointLayers] });
    const areaHits = pointHits.length ? [] : map.queryRenderedFeatures(point, { layers: ['ayda-parks-fill'] });
    const hit = pointHits[0] || areaHits[0];
    if (hit?.properties?.placeId) onSelect(hit.properties.placeId);
  });
  map.on('mousemove', event => {
    if (!initialized) return;
    const layers = CATEGORIES.filter(category => category.id !== 'nationparks').map(category => `ayda-${category.id}`);
    const hits = map.queryRenderedFeatures(event.point, { layers: [...layers, 'ayda-parks-fill'] });
    map.getCanvas().style.cursor = hits.length ? 'pointer' : '';
  });
  map.on('error', () => {
    if (!errorReported && navigator.onLine) {
      errorReported = true;
      onStatus('Часть подложки или подписей недоступна. Данные мест и карточки загружены отдельно.');
    }
  });
  map.on('moveend', () => {
    const c = map.getCenter();
    onViewChange?.({ center: [c.lng, c.lat], zoom: map.getZoom() });
  });
  const fallbackTimer = setTimeout(() => {
    if (!map.loaded() && !localOnly) {
      localOnly = true;
      map.setStyle(EMPTY_STYLE);
      onStatus('Подложка Mapbox не загрузилась. Показаны локальные места без уличной карты; список и карточки доступны.');
    }
  }, 12000);
  map.once('idle', () => clearTimeout(fallbackTimer));
  function focus(place) {
    if (!initialized || !place?.anchor) return;
    const availableHeight = map.getContainer().clientHeight - padding.top - padding.bottom;
    const zoom = Math.max(map.getZoom(), place.geometry?.type === 'Point' ? 13.2 : 12.8);
    // A full sheet leaves very little map visible. Preserve the selected coordinate,
    // but avoid invalid camera padding or a disruptive zoom into the covered viewport.
    if (availableHeight > 90) map.easeTo({ center: place.anchor, zoom, padding, duration: motion() });
  }
  return {
    setVisible(ids, categories) { currentIds = ids; currentCategories = new Set(categories); syncFilters(); },
    select(place) { selected = place; syncFilters(); focus(place); },
    setPadding(next) { padding = next; if (initialized && selected) focus(selected); },
    overview() { map.easeTo({ center: config.center, zoom: config.zoom, padding, duration: motion() }); },
    locate(coordinates) {
      userMarker?.remove();
      userMarker = new gl.Marker({ color: '#477ceb' }).setLngLat(coordinates).addTo(map);
      map.easeTo({ center: coordinates, zoom: 14, padding, duration: motion() });
    },
    resize() { map.resize(); },
    reconnect() {
      if (localOnly && navigator.onLine) { localOnly = false; errorReported = false; map.setStyle(style); }
    },
    get localOnly() { return localOnly; },
    destroy() { clearTimeout(fallbackTimer); userMarker?.remove(); map.remove(); }
  };
}
