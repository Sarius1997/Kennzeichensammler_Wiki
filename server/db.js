import { DatabaseSync } from 'node:sqlite';

/** Reihenfolge = Vorrang bei Stimmengleichheit. */
export const CATEGORIES = ['home', 'common', 'rare'];

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;

    -- Eine Stimme pro Person, Ort und Kennzeichen; erneutes Eintragen ändert die eigene Stimme.
    CREATE TABLE IF NOT EXISTS area_votes (
      place_id    INTEGER NOT NULL,          -- OSM-Relations-ID
      plate       TEXT    NOT NULL,
      contributor TEXT    NOT NULL,          -- zufällige ID aus dem Cookie, später z. B. Konto-ID
      category    TEXT    NOT NULL CHECK (category IN ('home', 'common', 'rare')),
      updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (place_id, plate, contributor)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS area_votes_plate ON area_votes (plate);

    CREATE TABLE IF NOT EXISTS spots (
      id          INTEGER PRIMARY KEY,
      plate       TEXT NOT NULL,
      lat         REAL NOT NULL,
      lon         REAL NOT NULL,
      frequency   TEXT NOT NULL CHECK (frequency IN ('always', 'often')),
      note        TEXT NOT NULL DEFAULT '',
      contributor TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS spots_plate ON spots (plate);
  `);
  return db;
}

/** Die Kategorie mit den meisten Stimmen gewinnt. */
export function majority(votes) {
  return CATEGORIES.reduce((best, c) => (votes[c] > votes[best] ? c : best));
}

/** Fasst Zeilen {category, n} nach einem Schlüssel zusammen: Map(key -> {home, common, rare}). */
export function tally(rows, key) {
  const out = new Map();
  for (const row of rows) {
    const k = key(row);
    if (!out.has(k)) out.set(k, { home: 0, common: 0, rare: 0 });
    out.get(k)[row.category] += row.n;
  }
  return out;
}
