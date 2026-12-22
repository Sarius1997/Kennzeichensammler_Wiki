/** Ordnet die Zulassungsbezirke der Kürzelliste den OSM-Gemeinden zu: Map(Gemeinde-ID -> Kürzel). */

// Schreibweisen, die sich zwischen Wikipedia und OSM unterscheiden.
const ALIASES = { 'St. Ingbert': 'Sankt Ingbert', 'Mühldorf a.Inn': 'Mühldorf am Inn', 'Lindau (Bodensee)': 'Lindau' };
const PREFIX = /^(Landkreis|Kreis|Stadt|Gemeinde|Städteregion|Region|Regionalverband) /;
const CITY = /^(Stadt|Gemeinde) /;

const bare = (name) => {
  const n = name.split(' - ')[0].replace(PREFIX, '').trim(); // "Bautzen - Budyšin" ist zweisprachig
  return ALIASES[n] ?? n;
};

export function homePlates(plates, places) {
  const municipalities = places.filter((p) => p.kind === 'municipality');
  const byCounty = Map.groupBy(municipalities.filter((p) => p.county), (p) => bare(p.county));
  const cities = new Map(municipalities.filter((p) => !p.county).map((p) => [bare(p.name), p]));
  const problems = [];

  const inCounty = (county, name) => (byCounty.get(bare(county)) ?? []).filter((p) => bare(p.name) === name);

  function resolve(holder) {
    // "Stadt Wismar (große kreisangehörige Stadt im Landkreis Nordwestmecklenburg)"
    const within = holder.match(/^(?:Stadt|Gemeinde) (.+?) \(.*?\b(?:im) ([^,)]+)/);
    if (within) return inCounty(within[2], bare(within[1]));
    // "Landkreis Göttingen ohne die Stadt Göttingen"
    const [area, except] = holder.split(/ ohne die (?:Stadt|Gemeinde) /);
    if (except) {
      const excluded = inCounty(area, bare(except));
      return excluded.length ? byCounty.get(bare(area)).filter((p) => !excluded.includes(p)) : [];
    }
    const clean = holder.replace(/ \((?:→|X-|sonst).*$/, '');
    // "Landkreis Kassel und Stadt Kassel"
    const parts = clean.split(/ und (?=Stadt |Landkreis )/);
    if (parts.length > 1) {
      const found = parts.map(resolve);
      return found.every((f) => f.length) ? found.flat() : [];
    }
    const city = cities.get(bare(clean));
    return CITY.test(clean) ? (city ? [city] : []) : byCounty.get(bare(clean)) ?? (city ? [city] : []);
  }

  const result = new Map(municipalities.map((p) => [p.id, new Set()]));
  for (const { code, areas = [] } of plates) {
    for (const holder of areas) {
      const found = resolve(holder);
      if (!found.length) problems.push(`${code}: "${holder}" nicht gefunden`);
      for (const p of found) result.get(p.id).add(code);
    }
  }
  for (const p of municipalities) if (!result.get(p.id).size) problems.push(`${p.name} (${p.county ?? p.state}) hat kein Kürzel`);
  if (problems.length) throw new Error(`Zulassungsbezirke unvollständig:\n${problems.slice(0, 30).join('\n')}`);
  return new Map([...result].map(([id, codes]) => [id, [...codes]]));
}
