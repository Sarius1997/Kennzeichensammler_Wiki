import { readFileSync } from 'node:fs';

const FOLD = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };
/** "Köln" und "Koeln" sollen dasselbe finden. */
export const fold = (s) => s.toLowerCase().replace(/[äöüß]/g, (c) => FOLD[c])
  .normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function loadPlaces(file) {
  const byId = new Map();
  const children = new Map();
  const index = [];
  for (const p of JSON.parse(readFileSync(file, 'utf8'))) {
    byId.set(p.id, p);
    index.push({ key: ` ${fold(p.name)}`, area: (p.bbox[2] - p.bbox[0]) * (p.bbox[3] - p.bbox[1]), place: p });
    if (p.parent) children.set(p.parent, [...(children.get(p.parent) ?? []), p]);
  }

  /** Kurzform inklusive Einordnung, z. B. "Altona-Nord" in "Hamburg". */
  const summary = (p) => {
    const parent = byId.get(p.parent);
    const context = parent ? parent.name : [p.county, p.state].filter((x) => x && x !== p.name).join(', ');
    return { id: p.id, name: p.name, kind: p.kind, context, lat: p.lat, lon: p.lon, bbox: p.bbox };
  };

  function search(query, limit = 8) {
    const q = fold(query);
    if (!q) return [];
    const rank = ({ key, place }) => (key === ` ${q}` ? 0 : key.startsWith(` ${q}`) ? 2 : 4)
      + (place.kind === 'district' ? 1 : 0);
    return index
      .filter((e) => e.key.includes(` ${q}`))
      .map((e) => ({ e, r: rank(e) }))
      .sort((a, b) => a.r - b.r || b.e.area - a.e.area)
      .slice(0, limit)
      .map(({ e }) => summary(e.place));
  }

  return { get: (id) => byId.get(id), childrenOf: (id) => children.get(id) ?? [], summary, search };
}
