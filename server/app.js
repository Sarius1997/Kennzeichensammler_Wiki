import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import cookie from '@fastify/cookie';
import compress from '@fastify/compress';
import rateLimit from '@fastify/rate-limit';
import { CATEGORIES, majority, openDb, tally } from './db.js';
import { loadPlaces } from './places.js';

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const COOKIE = 'sammler';
const UUID = /^[0-9a-f-]{36}$/;
// Vollständige Kennzeichen wären zusammen mit einem Standort personenbezogene Daten.
// Bewusst nur Großschreibung, sonst träfe es auch "an der B 27".
const FULL_PLATE = /(?<![\p{L}\d])[A-ZÄÖÜ]{1,3}[\s:·-]+[A-Z]{1,2}[\s:·-]*\d{1,4}(?!\d)|(?<![\p{L}\d])(?:Y|X|BP|THW|BD|BW)[\s-]*\d{2,}/u;

export async function buildApp({
  dbPath = ':memory:',
  placesFile = root('data/places.json'),
  homeFile = root('data/home-plates.json'),
  tiles = root('data'),
  trustProxy = false,
  secureCookie = false,
  writesPerMinute = 40,
  logger = false,
} = {}) {
  const app = Fastify({ logger, trustProxy });
  const db = openDb(dbPath);
  app.addHook('onClose', () => db.close());
  const places = loadPlaces(placesFile);
  const plates = JSON.parse(readFileSync(root('data/plates.json'), 'utf8'));
  const plateByCode = new Map(plates.map((p) => [p.code, p]));

  // Vorgaben laut Zulassungsbezirk. Sie sind keine Stimmen: Sobald jemand für Ort und Kürzel abstimmt, zählt nur das.
  const homeCodes = new Map(Object.entries(JSON.parse(readFileSync(homeFile, 'utf8'))).map(([id, codes]) => [Number(id), codes]));
  const presetPlaces = new Map();
  for (const [id, codes] of homeCodes) for (const c of codes) presetPlaces.set(c, [...(presetPlaces.get(c) ?? []), id]);
  /** Gibt der Bezirk mehrere Kürzel aus, ist offen, welches vor Ort überwiegt. */
  const presetCategory = (id) => (homeCodes.get(id).length === 1 ? 'home' : 'possible');

  await app.register(compress);
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  const fail = (status, message) => Object.assign(new Error(message), { statusCode: status });
  const findPlace = (id) => places.get(Number(id)) ?? (() => { throw fail(404, 'Diesen Ort gibt es nicht.'); })();
  const findPlate = (code) => plateByCode.get(String(code).toUpperCase())
    ?? (() => { throw fail(404, 'Dieses Kennzeichen steht nicht in der Liste.'); })();

  const contributorOf = (req) => (UUID.test(req.cookies[COOKIE] ?? '') ? req.cookies[COOKIE] : null);
  /** Das Cookie wird erst beim ersten Eintrag gesetzt, reines Lesen bleibt cookiefrei. */
  const ensureContributor = (req, reply) => {
    const known = contributorOf(req);
    if (known) return known;
    const id = randomUUID();
    reply.setCookie(COOKIE, id, {
      path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookie, maxAge: 60 * 60 * 24 * 400,
    });
    return id;
  };

  const sql = {
    placeVotes: db.prepare('SELECT plate, category, COUNT(*) AS n FROM area_votes WHERE place_id = ? GROUP BY plate, category'),
    myVotes: db.prepare('SELECT plate, category FROM area_votes WHERE place_id = ? AND contributor = ?'),
    plateVotes: db.prepare('SELECT place_id, category, COUNT(*) AS n FROM area_votes WHERE plate = ? GROUP BY place_id, category'),
    votedPlaces: db.prepare('SELECT place_id AS id, COUNT(DISTINCT plate) AS plates FROM area_votes GROUP BY place_id'),
    vote: db.prepare(`INSERT INTO area_votes (place_id, plate, contributor, category) VALUES (?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET category = excluded.category, updated_at = CURRENT_TIMESTAMP`),
    unvote: db.prepare('DELETE FROM area_votes WHERE place_id = ? AND plate = ? AND contributor = ?'),
    spots: db.prepare(`SELECT id, plate, lat, lon, frequency, note, created_at, contributor = ? AS mine
      FROM spots WHERE ?2 IS NULL OR plate = ?2 ORDER BY id DESC`),
    addSpot: db.prepare('INSERT INTO spots (plate, lat, lon, frequency, note, contributor) VALUES (?, ?, ?, ?, ?, ?)'),
    dropSpot: db.prepare('DELETE FROM spots WHERE id = ? AND contributor = ?'),
  };

  const spotsFor = (req, plate = null) => sql.spots.all(contributorOf(req) ?? '', plate)
    .map((s) => ({ ...s, mine: Boolean(s.mine) }));

  /** Ergebnisliste eines Orts, sortiert nach Kategorie und Zahl der Stimmen. */
  const resultsFor = (placeId) => [...tally(sql.placeVotes.all(placeId), (r) => r.plate)]
    .map(([plate, votes]) => ({ plate, category: majority(votes), votes }))
    .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)
      || b.votes[b.category] - a.votes[a.category] || a.plate.localeCompare(b.plate, 'de'));

  const placeDetail = (place, contributor) => {
    const municipality = place.parent ?? place.id;
    const voted = resultsFor(place.id);
    const presets = (homeCodes.get(municipality) ?? [])
      .filter((code) => !voted.some((r) => r.plate === code))
      .map((plate) => ({ plate, category: presetCategory(municipality), votes: { home: 0, common: 0, rare: 0 }, preset: true }));
    const mine = new Map(contributor ? sql.myVotes.all(place.id, contributor).map((r) => [r.plate, r.category]) : []);
    const parent = places.get(place.parent);
    return {
      ...places.summary(place),
      parent: parent && { id: parent.id, name: parent.name },
      results: [...voted, ...presets].map((r) => ({ ...r, mine: mine.get(r.plate) ?? null })),
      districts: places.childrenOf(place.id)
        .map((d) => ({ id: d.id, name: d.name, results: resultsFor(d.id).map(({ plate, category }) => ({ plate, category })) }))
        .sort((a, b) => b.results.length - a.results.length || a.name.localeCompare(b.name, 'de')),
    };
  };

  app.get('/api/plates', async () => plates);

  app.get('/api/search', async (req) => places.search(String(req.query.q ?? '').slice(0, 80)));

  app.get('/api/overview', async (req) => ({ areas: sql.votedPlaces.all(), spots: spotsFor(req) }));

  app.get('/api/places/:id', async (req) => placeDetail(findPlace(req.params.id), contributorOf(req)));

  app.get('/api/plates/:code', async (req) => {
    const plate = findPlate(req.params.code);
    const rows = sql.plateVotes.all(plate.code).filter((r) => places.get(r.place_id));
    const direct = tally(rows, (r) => r.place_id);
    // Gemeinden ohne eigenen Eintrag erben die Stimmen ihrer Ortsteile, sonst wären
    // Ortsteil-Einträge auf der Deutschlandkarte unsichtbar.
    // Eine eindeutige Vorgabe geht vor: Einzelne Ortsteile sollen "K" in Köln nicht umfärben.
    const presetIds = new Set((presetPlaces.get(plate.code) ?? []).filter((id) => !direct.has(id)));
    const inherits = (id) => id && !direct.has(id) && !(presetIds.has(id) && presetCategory(id) === 'home');
    const inherited = tally(rows.filter((r) => inherits(places.get(r.place_id).parent)), (r) => places.get(r.place_id).parent);
    for (const id of inherited.keys()) presetIds.delete(id);
    const toArea = (viaDistricts) => ([id, votes]) => {
      const { name, context, kind, bbox } = places.summary(places.get(id));
      return { id, name, context, kind, bbox, category: majority(votes), votes, viaDistricts };
    };
    return {
      ...plate,
      areas: [...[...direct].map(toArea(false)), ...[...inherited].map(toArea(true))]
        .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)
          || b.votes[b.category] - a.votes[a.category] || a.name.localeCompare(b.name, 'de')),
      presets: [...presetIds].map((id) => {
        const { name, county, bbox } = places.get(id);
        return { id, name, district: county ?? name, bbox, category: presetCategory(id) };
      }),
      spots: spotsFor(req, plate.code),
    };
  });

  const write = { config: { rateLimit: { max: writesPerMinute, timeWindow: '1 minute' } } };

  app.put('/api/places/:id/votes/:code', {
    ...write,
    schema: {
      body: { type: 'object', required: ['category'], properties: { category: { enum: CATEGORIES } } },
    },
  }, async (req, reply) => {
    const place = findPlace(req.params.id);
    const plate = findPlate(req.params.code);
    const contributor = ensureContributor(req, reply);
    sql.vote.run(place.id, plate.code, contributor, req.body.category);
    return placeDetail(place, contributor);
  });

  app.delete('/api/places/:id/votes/:code', write, async (req) => {
    const place = findPlace(req.params.id);
    const contributor = contributorOf(req);
    if (contributor) sql.unvote.run(place.id, findPlate(req.params.code).code, contributor);
    return placeDetail(place, contributor);
  });

  app.post('/api/spots', {
    ...write,
    schema: {
      body: {
        type: 'object',
        required: ['plate', 'lat', 'lon', 'frequency'],
        properties: {
          plate: { type: 'string', maxLength: 3 },
          lat: { type: 'number', minimum: 47.2, maximum: 55.1 },
          lon: { type: 'number', minimum: 5.8, maximum: 15.1 },
          frequency: { enum: ['always', 'often'] },
          note: { type: 'string', maxLength: 200, default: '' },
        },
      },
    },
  }, async (req, reply) => {
    const { lat, lon, frequency } = req.body;
    const note = req.body.note.trim();
    const plate = findPlate(req.body.plate);
    if (FULL_PLATE.test(note)) {
      throw fail(400, 'Bitte keine vollständigen Kennzeichen in die Notiz schreiben, nur das Kürzel.');
    }
    const contributor = ensureContributor(req, reply);
    const { lastInsertRowid } = sql.addSpot.run(plate.code, lat, lon, frequency, note, contributor);
    return reply.code(201).send({ id: Number(lastInsertRowid) });
  });

  app.delete('/api/spots/:id', write, async (req, reply) => {
    const { changes } = sql.dropSpot.run(Number(req.params.id), contributorOf(req) ?? '');
    if (!changes) throw fail(404, 'Dieser Punkt existiert nicht oder stammt nicht von dir.');
    return reply.code(204).send();
  });

  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    const message = status >= 500 ? 'Da ist auf dem Server etwas schiefgelaufen.'
      : status === 429 ? 'Zu viele Einträge auf einmal. Bitte kurz warten.'
      : err.validation ? 'Die Eingabe ist unvollständig oder ungültig.' : err.message;
    reply.code(status).send({ error: message });
  });

  // Browser-Bibliotheken kommen direkt aus node_modules, es gibt keinen Build-Schritt.
  const vendor = { maplibre: 'maplibre-gl/dist', pmtiles: 'pmtiles/dist', barlow: '@fontsource/barlow', 'barlow-semi-condensed': '@fontsource/barlow-semi-condensed' };
  await app.register(fastifyStatic, { root: root('public') });
  for (const [name, dir] of Object.entries(vendor)) {
    await app.register(fastifyStatic, { root: root(`node_modules/${dir}`), prefix: `/vendor/${name}/`, decorateReply: false, maxAge: '7d' });
  }
  await app.register(fastifyStatic, {
    root: tiles, prefix: '/tiles/', decorateReply: false, maxAge: '1d', allowedPath: (p) => p === '/places.pmtiles',
  });
  return app;
}
