import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../server/app.js';
import { majority } from '../server/db.js';
import { homePlates } from '../scripts/home-plates.mjs';

const fixtures = fileURLToPath(new URL('fixtures', import.meta.url));
let app;
beforeEach(async () => { app = await buildApp({ placesFile: `${fixtures}/places.json`, homeFile: `${fixtures}/home-plates.json`, tiles: fixtures, writesPerMinute: 20 }); });
afterEach(() => app.close());

const person = (n) => ({ sammler: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` });
const get = async (url, who) => (await app.inject({ url, cookies: who && person(who) })).json();
const vote = (who, place, plate, category) => app.inject({
  method: 'PUT', url: `/api/places/${place}/votes/${encodeURIComponent(plate)}`, cookies: person(who), payload: { category },
});
const spot = (payload, who = 1) => app.inject({
  method: 'POST', url: '/api/spots', cookies: person(who), payload: { plate: 'Y', lat: 50.9, lon: 6.9, frequency: 'always', ...payload },
});

test('Mehrheit gewinnt: 2x Heimat, 3x Häufig ergibt Häufig', async () => {
  for (const n of [1, 2]) await vote(n, 1, 'K', 'home');
  for (const n of [3, 4, 5]) await vote(n, 1, 'K', 'common');
  const { results } = await get('/api/places/1');
  assert.deepEqual(results, [{ plate: 'K', category: 'common', votes: { home: 2, common: 3, rare: 0 }, mine: null }]);
});

test('Bei Gleichstand gilt Heimat vor Häufig vor Selten', () => {
  assert.equal(majority({ home: 1, common: 1, rare: 1 }), 'home');
  assert.equal(majority({ home: 0, common: 2, rare: 2 }), 'common');
});

test('Erneutes Eintragen ändert die eigene Stimme, Zurückziehen löscht nur sie', async () => {
  await vote(1, 1, 'K', 'home');
  await vote(2, 1, 'K', 'rare');
  const changed = (await vote(1, 1, 'K', 'rare')).json();
  assert.deepEqual(changed.results[0].votes, { home: 0, common: 0, rare: 2 });
  assert.equal(changed.results[0].mine, 'rare');
  const after = await app.inject({ method: 'DELETE', url: '/api/places/1/votes/K', cookies: person(1) });
  assert.deepEqual(after.json().results[0].votes, { home: 0, common: 0, rare: 1 });
});

test('Gemeinde erbt Ortsteil-Stimmen nur, solange sie keine eigenen hat', async () => {
  await vote(1, 2, 'BN', 'common');
  await vote(1, 3, 'BN', 'rare');
  await vote(2, 3, 'BN', 'rare');
  const city = async () => (await get('/api/plates/BN')).areas.find((a) => a.id === 1);
  assert.deepEqual([(await city()).category, (await city()).viaDistricts], ['rare', true]);
  await vote(3, 1, 'BN', 'home');
  assert.deepEqual([(await city()).category, (await city()).viaDistricts], ['home', false]);
});

test('Erster Eintrag setzt das Cookie, Lesen nicht', async () => {
  assert.equal((await app.inject('/api/places/1')).cookies.length, 0);
  const res = await app.inject({ method: 'PUT', url: '/api/places/1/votes/k', payload: { category: 'home' } });
  assert.equal(res.cookies[0].name, 'sammler');
  assert.equal(res.cookies[0].httpOnly, true);
  assert.equal(res.json().results[0].plate, 'K');
});

test('Unbekannte Orte, Kürzel und Kategorien werden abgelehnt', async () => {
  assert.equal((await vote(1, 99, 'K', 'home')).statusCode, 404);
  assert.equal((await vote(1, 1, 'QQQ', 'home')).statusCode, 404);
  assert.equal((await vote(1, 1, 'K', 'often')).statusCode, 400);
});

test('Standorte: anlegen, nur eigene löschen', async () => {
  const { id } = (await spot({ note: 'Parkplatz an der B 27' })).json();
  assert.equal((await get('/api/plates/Y', 1)).spots[0].mine, true);
  assert.equal((await get('/api/plates/Y', 2)).spots[0].mine, false);
  assert.equal((await get('/api/plates/K', 1)).spots.length, 0);
  const drop = (who) => app.inject({ method: 'DELETE', url: `/api/spots/${id}`, cookies: person(who) });
  assert.equal((await drop(2)).statusCode, 404);
  assert.equal((await drop(1)).statusCode, 204);
  assert.equal((await get('/api/overview')).spots.length, 0);
});

test('Standorte: vollständige Kennzeichen und Punkte außerhalb Deutschlands werden abgelehnt', async () => {
  for (const note of ['K-AB 1234', 'steht neben HH XY 12', 'Y-123456', 'BÜS:A 5']) {
    assert.equal((await spot({ note })).statusCode, 400, note);
  }
  for (const note of ['An der A 8, Ausfahrt 12', 'vor dem THW Ortsverband', 'Kreuzung B 27']) {
    assert.equal((await spot({ note })).statusCode, 201, note);
  }
  assert.equal((await spot({ lat: 40 })).statusCode, 400);
});

test('Suche findet Umlaute in beiden Schreibweisen, genaue Treffer zuerst', async () => {
  for (const q of ['Köln', 'koeln', 'KÖL']) assert.deepEqual((await get(`/api/search?q=${encodeURIComponent(q)}`)).map((p) => p.id), [1, 4]);
  assert.equal((await get('/api/search?q=deu'))[0].context, 'Köln');
  assert.deepEqual(await get('/api/search?q='), []);
});

test('Zu viele Schreibzugriffe werden gebremst', async () => {
  const codes = [];
  for (let i = 0; i < 21; i++) codes.push((await vote(1, 1, 'K', 'home')).statusCode);
  assert.deepEqual([codes[19], codes[20]], [200, 429]);
});

test('Vorgabe: eindeutiges Kürzel ist Heimat, auch im Ortsteil, bis jemand abstimmt', async () => {
  for (const id of [1, 2]) {
    const [k] = (await get(`/api/places/${id}`)).results;
    assert.deepEqual([k.plate, k.category, k.preset], ['K', 'home', true]);
  }
  assert.deepEqual((await get('/api/overview')).areas, []);
  await vote(1, 1, 'K', 'rare');
  const { results } = await get('/api/places/1');
  assert.deepEqual([results.length, results[0].category, results[0].preset], [1, 'rare', undefined]);
  assert.deepEqual((await get('/api/plates/K')).presets, []);
});

test('Vorgabe: mehrere Kürzel im Bezirk bleiben offen', async () => {
  assert.deepEqual((await get('/api/places/4')).results.map((r) => [r.plate, r.category]), [['HU', 'possible'], ['GN', 'possible']]);
  assert.equal((await get('/api/plates/HU')).presets[0].category, 'possible');
});

test('Ortsteil-Stimmen färben eine eindeutige Vorgabe nicht um', async () => {
  await vote(1, 2, 'K', 'rare');
  const { areas, presets } = await get('/api/plates/K');
  assert.deepEqual([areas.map((a) => a.id), presets.map((p) => p.id)], [[2], [1]]);
});

test('Zuordnung der Zulassungsbezirke versteht Sonderfälle', () => {
  const m = (id, name, county) => ({ id, name, county, kind: 'municipality' });
  const places = [m(1, 'Göttingen', 'Landkreis Göttingen'), m(2, 'Duderstadt', 'Landkreis Göttingen'),
    m(3, 'Wismar', 'Nordwestmecklenburg'), m(4, 'Kassel'), m(5, 'Baunatal', 'Landkreis Kassel')];
  const home = homePlates([
    { code: 'GÖ', areas: ['Landkreis Göttingen'] },
    { code: 'DUD', areas: ['Landkreis Göttingen ohne die Stadt Göttingen'] },
    { code: 'HWI', areas: ['Stadt Wismar (große kreisangehörige Stadt im Landkreis Nordwestmecklenburg)'] },
    { code: 'KS', areas: ['Landkreis Kassel und Stadt Kassel'] },
  ], places);
  assert.deepEqual([...home.values()], [['GÖ'], ['GÖ', 'DUD'], ['HWI'], ['KS'], ['KS']]);
  assert.throws(() => homePlates([{ code: 'X', areas: ['Stadt Nirgendwo'] }], places), /Nirgendwo/);
});
