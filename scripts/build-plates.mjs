// Erzeugt data/plates.json aus zwei Wikipedia-Listen (CC BY-SA 4.0) und daraus zusammen mit
// data/places.json die Vorgaben in data/home-plates.json (Gemeinde-ID -> Kürzel des Zulassungsbezirks).
// Aufruf: npm run data:plates
import { readFile, writeFile } from 'node:fs/promises';
import { homePlates } from './home-plates.mjs';

const PAGES = {
  current: 'Liste_der_Kfz-Kennzeichen_in_Deutschland',
  expired: 'Liste_der_deutschen_Kfz-Kennzeichen,_die_nicht_mehr_ausgegeben_werden',
};
const STATES = ['Baden-Württemberg', 'Bayern', 'Berlin', 'Brandenburg', 'Bremen', 'Hamburg', 'Hessen',
  'Mecklenburg-Vorpommern', 'Niedersachsen', 'Nordrhein-Westfalen', 'Rheinland-Pfalz', 'Saarland',
  'Sachsen', 'Sachsen-Anhalt', 'Schleswig-Holstein', 'Thüringen'];
const CODE = /^[A-ZÄÖÜ]{1,3}$/;
// Stehen in der Tabelle als Freitext bzw. in einem anderen Format.
const SPECIAL = [
  { code: '0', name: 'Diplomatisches Korps, Bundespräsident, Bundeskanzler', type: 'authority' },
  { code: '1', name: 'Präsident des Deutschen Bundestages', type: 'authority' },
];
const SHORT_NAMES = {
  BD: 'Bundesregierung, Bundestag, Bundesrat, Bundesfinanzverwaltung (Zoll)',
  HH: 'Freie und Hansestadt Hamburg',
  HB: 'Stadt Bremen / Stadt Bremerhaven',
};
// Hier steht der Bezirk in der Tabelle nicht als "Stadt X" oder "Landkreis X".
const AREAS = { HH: ['Stadt Hamburg'], HB: ['Stadt Bremen', 'Stadt Bremerhaven'] };

const wikitext = async (title) => {
  const url = `https://de.wikipedia.org/w/index.php?title=${encodeURIComponent(title)}&action=raw`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${title}: HTTP ${res.status}`);
  return res.text();
};

const plain = (s) => s
  .replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>|<!--[\s\S]*?-->/g, '')
  .replace(/\{\{[^{}]*\}\}/g, '')
  .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
  .replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/'{2,}/g, '').replace(/\s+/g, ' ').trim();

function parseCurrent(text) {
  const plates = new Map();
  let entry;
  for (const row of text.split(/\n\|-[^\n]*/)) {
    const cells = [...row.matchAll(/^\|(?![}-])\s*(?:[a-z]+\s*=\s*"[^"]*"\s*)*\|?\s*(.*)$/gm)].map((m) => plain(m[1]));
    if (!cells.length) continue;
    const isNew = CODE.test(cells[0]);
    if (isNew) {
      entry = { code: cells[0], holders: [], state: null };
      plates.set(entry.code, entry);
    }
    if (!entry) continue;
    const holder = cells[isNew ? 1 : 0];
    if (holder && !STATES.includes(holder)) entry.holders.push(holder);
    entry.state ??= cells.slice(1).find((c) => STATES.includes(c)) ?? null;
  }
  return plates;
}

// Fett gesetzte Kürzel werden laut Artikel nirgends mehr ausgegeben.
function parseExpired(text) {
  const out = [];
  for (const [, code, rest] of text.matchAll(/^:\s*'''([A-ZÄÖÜ]{1,3})'''(?!')(.*)$/gm)) {
    out.push({ code, name: plain(rest).replace(/^\(\d{4}\)\s*/, '').split(/ \(|, seit| \/ /)[0].trim() });
  }
  return out;
}

const [cur, exp] = await Promise.all([wikitext(PAGES.current), wikitext(PAGES.expired)]);
const plates = [...SPECIAL];
const current = parseCurrent(cur);
for (const { code, holders, state } of current.values()) {
  // Landesbehörden stehen als "Hessen, Landesregierung und Landtag" in der Tabelle.
  const authority = !state || holders[0].startsWith(`${state}, `);
  const areas = AREAS[code] ?? [...new Set(holders)].filter((h) => !/Senat|Polizei|Diplomat/.test(h));
  const name = SHORT_NAMES[code] ?? (authority
    ? holders[0]
    : areas.slice(0, 4).join(' / '));
  plates.push({ code, name, type: authority ? 'authority' : 'regular', ...(state && { state }), ...(!authority && { areas }) });
}
for (const { code, name } of parseExpired(exp)) {
  if (!current.has(code)) plates.push({ code, name, type: 'expired' });
}
plates.sort((a, b) => a.code.localeCompare(b.code, 'de'));

// Schutz gegen stillschweigend kaputte Daten, falls Wikipedia das Tabellenformat ändert.
const count = (t) => plates.filter((p) => p.type === t).length;
console.log({ regular: count('regular'), authority: count('authority'), expired: count('expired') });
if (count('regular') < 650 || count('expired') < 50 || plates.some((p) => !p.name)) {
  console.error(plates.filter((p) => !p.name));
  throw new Error('Unplausibles Ergebnis, data/plates.json wurde nicht geändert');
}
const places = JSON.parse(await readFile(new URL('../data/places.json', import.meta.url), 'utf8'));
const home = homePlates(plates, places);
await writeFile(new URL('../data/home-plates.json', import.meta.url),
  '{\n' + [...home].map(([id, codes]) => `"${id}":${JSON.stringify(codes)}`).join(',\n') + '\n}\n');
await writeFile(new URL('../data/plates.json', import.meta.url),
  '[\n' + plates.map(({ areas, ...p }) => JSON.stringify(p)).join(',\n') + '\n]\n');
console.log({ gemeinden: home.size, eindeutig: [...home.values()].filter((c) => c.length === 1).length });
