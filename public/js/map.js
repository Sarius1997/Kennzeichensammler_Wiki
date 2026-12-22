import * as maplibregl from '/vendor/maplibre/maplibre-gl.mjs';

const BASEMAP = 'https://tiles.openfreemap.org/styles/positron';
const COLORS = { home: '#0b3d91', common: '#4a86dc', rare: '#a9c8f2', any: '#8fa3c4' };
const GERMANY = [[5.8, 47.2], [15.1, 55.1]];
const LAYERS = ['municipality', 'district'];
const DISTRICT_ZOOM = 10; // ab hier trifft ein Klick den Ortsteil statt der Gemeinde
const isNarrow = () => matchMedia('(max-width: 760px)').matches;

const state = (key, fallback) => ['coalesce', ['feature-state', key], fallback];
const fillColor = ['match', state('category', 'none'),
  'home', COLORS.home, 'common', COLORS.common, 'rare', COLORS.rare, COLORS.any];
const fillOpacity = ['match', state('category', 'none'),
  'home', 0.75, 'common', 0.75, 'rare', 0.75, 'any', 0.4, 'possible', 0.4, 0];
const lineOpacity = (normal) => ['case', ['any', state('selected', false), state('hover', false)], 1, normal];

async function loadStyle() {
  try {
    const res = await fetch(BASEMAP);
    if (!res.ok) throw new Error(res.status);
    const style = await res.json();
    for (const { layout } of style.layers) {
      if (JSON.stringify(layout?.['text-field'])?.includes('name')) {
        layout['text-field'] = ['coalesce', ['get', 'name:de'], ['get', 'name']];
      }
    }
    return style;
  } catch {
    // Ohne Hintergrundkarte bleiben die Gemeindeflächen trotzdem benutzbar.
    return { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#f2f3f0' } }] };
  }
}

export async function createMap({ onPlace, onSpot, onDrop }) {
  maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
  const map = new maplibregl.Map({
    container: 'map',
    style: await loadStyle(),
    bounds: GERMANY,
    fitBoundsOptions: { padding: isNarrow() ? 12 : { left: 412, top: 20, right: 20, bottom: 20 } },
    maxBounds: [[-6, 43], [27, 59]],
    attributionControl: { compact: true },
    dragRotate: false,
    pitchWithRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.GeolocateControl({}), 'top-right');
  await map.once('load');

  const beforeLabels = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  map.addSource('places', { type: 'vector', url: `pmtiles://${location.origin}/tiles/places.pmtiles` });
  for (const layer of LAYERS) {
    const base = { source: 'places', 'source-layer': layer, ...(layer === 'district' && { minzoom: DISTRICT_ZOOM - 1 }) };
    map.addLayer({ id: layer, type: 'fill', ...base, paint: { 'fill-color': fillColor, 'fill-opacity': fillOpacity } }, beforeLabels);
    map.addLayer({
      id: `${layer}-line`, type: 'line', ...base,
      paint: {
        'line-color': ['case', state('selected', false), '#16191d', '#5b6b84'],
        'line-width': ['case', state('selected', false), 3, 0.6],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 5, lineOpacity(0.12), 9, lineOpacity(0.4)],
      },
    }, beforeLabels);
  }

  map.addSource('spots', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'spots', type: 'circle', source: 'spots',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 4, 12, 8],
      'circle-color': '#f2b400', 'circle-stroke-color': '#16191d', 'circle-stroke-width': 1.5,
    },
  });
  if (map.getStyle().glyphs) {
    map.addLayer({
      id: 'spot-labels', type: 'symbol', source: 'spots', minzoom: 8,
      layout: { 'text-field': ['get', 'plate'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-offset': [0, 1.1], 'text-anchor': 'top' },
      paint: { 'text-color': '#16191d', 'text-halo-color': '#fff', 'text-halo-width': 2 },
    });
  }

  let placing = false;
  let draft = null;
  const placeAt = (point) => {
    const hits = map.queryRenderedFeatures(point, { layers: LAYERS });
    return (map.getZoom() >= DISTRICT_ZOOM && hits.find((f) => f.sourceLayer === 'district'))
      || hits.find((f) => f.sourceLayer === 'municipality') || null;
  };

  map.on('click', (e) => {
    if (placing) return onDrop({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    const { x, y } = e.point;
    const [spot] = map.queryRenderedFeatures([[x - 6, y - 6], [x + 6, y + 6]], { layers: ['spots'] });
    if (spot) return onSpot(spot.properties);
    const place = placeAt(e.point);
    if (place) onPlace(place.id);
  });

  const setState = (id, value) => LAYERS.forEach((sourceLayer) => map.setFeatureState({ source: 'places', sourceLayer, id }, value));
  let hovered = null;
  const hover = (id) => {
    if (id === hovered) return;
    if (hovered != null) setState(hovered, { hover: false });
    hovered = id;
    if (id != null) setState(id, { hover: true });
  };
  map.on('mousemove', (e) => {
    const place = placing ? null : placeAt(e.point);
    hover(place?.id ?? null);
    map.getCanvas().style.cursor = placing ? 'crosshair' : place ? 'pointer' : '';
  });
  map.on('mouseout', () => hover(null));

  let painted = [];
  let selected = null;
  const fit = (bounds, maxZoom) => map.fitBounds(bounds, {
    maxZoom, padding: isNarrow() ? 24 : { left: 432, top: 40, right: 60, bottom: 40 }, duration: 600,
  });

  return {
    /** areas: [{id, category}], category zusätzlich "any" (hat Einträge) oder "possible" (dort erhältlich). */
    paint(areas, spots) {
      painted.forEach((id) => setState(id, { category: 'none' }));
      areas.forEach((a) => setState(a.id, { category: a.category }));
      painted = areas.map((a) => a.id);
      map.getSource('spots').setData({
        type: 'FeatureCollection',
        features: spots.map((s) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: s })),
      });
    },
    select(id) {
      if (selected != null) setState(selected, { selected: false });
      selected = id;
      if (id != null) setState(id, { selected: true });
    },
    showBox: ([w, s, e, n]) => fit([[w, s], [e, n]], 13),
    showPoint: ({ lat, lon }) => fit([[lon, lat], [lon, lat]], Math.max(map.getZoom(), 14)),
    setPlacing(on) {
      placing = on;
      if (!on) { draft?.remove(); draft = null; }
    },
    setDraft({ lat, lon }) {
      draft ??= new maplibregl.Marker({ color: '#a4262c' });
      draft.setLngLat([lon, lat]).addTo(map);
    },
  };
}
