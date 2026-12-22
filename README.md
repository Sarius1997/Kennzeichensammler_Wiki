# Kennzeichensammler-Wiki

Gemeinsame Karte für Kennzeichensammler: Welches Kürzel findet man wo am ehesten?

- **Ort eintragen:** Gemeinde oder Ortsteil wählen und ein Kürzel als „Heimatkennzeichen“, „Häufig“ oder „Selten, aber relevant“ eintragen.
- **Standort eintragen:** Punkt auf die Karte setzen, wenn ein Kennzeichen immer oder häufig genau dort steht (erloschene oder bundesweite Kürzel).
- **Ansehen:** Ort anklicken und seine Kennzeichen sehen, oder Kennzeichen suchen und seine Verbreitung sehen.

## Starten

Benötigt Node.js ab 22.13.

```bash
npm install
npm start      # http://localhost:3000
npm test
```

Einstellungen über Umgebungsvariablen: `PORT`, `HOST`, `DB_PATH` (Standard `var/wiki.db`),
`NODE_ENV=production` (Cookie nur über HTTPS), `TRUST_PROXY=1` (hinter einem Reverse-Proxy setzen,
sonst gilt das Schreiblimit für alle Besucher gemeinsam).

## Aufbau

| Pfad | Inhalt |
| --- | --- |
| `server/` | Fastify-API, SQLite-Datenbank, Ortssuche |
| `public/` | Oberfläche ohne Build-Schritt, Karte mit MapLibre |
| `data/plates.json` | Kürzelliste (`regular`, `authority`, `expired`) |
| `data/home-plates.json` | Vorgaben: Kürzel des Zulassungsbezirks je Gemeinde |
| `data/places.json`, `data/places.pmtiles` | Gemeinden und Ortsteile aus OSM |
| `scripts/` | Erzeugt die Dateien in `data/` neu |

Grenzen und Einträge sind getrennt: Die Flächen liegen als fertige Kacheln vor, die Datenbank enthält nur
Stimmen und Standorte. Für ein Backup genügt `sqlite3 var/wiki.db ".backup backup.db"`.

## Regeln

- Jede Person hat pro Ort und Kürzel eine Stimme. Ein neuer Eintrag ersetzt den eigenen alten.
- Die Kategorie mit den meisten Stimmen gilt. Bei Gleichstand: Heimat vor Häufig vor Selten.
- Hat eine Gemeinde für ein Kürzel keine eigenen Stimmen, zählen auf der Karte die ihrer Ortsteile zusammen.
- Ohne Stimmen gilt die Vorgabe laut Zulassungsbezirk: Gibt es dort nur ein Kürzel, ist es Heimat. Gibt es mehrere,
  sind sie nur als erhältlich markiert. Die erste Stimme für Ort und Kürzel ersetzt die Vorgabe.
- „Person“ heißt derzeit: zufällige ID in einem Cookie, das beim ersten Eintrag gesetzt wird. Wer es löscht, kann erneut abstimmen.
- Gespeichert werden nur Kürzel, nie vollständige Kennzeichen: Zusammen mit einem Standort wären das personenbezogene Daten.
  Notizen, die wie ein vollständiges Kennzeichen aussehen, lehnt der Server ab.

## Später

- **Login:** `contributor` in beiden Tabellen kann statt der Cookie-ID eine Konto-ID enthalten.
- **Gegenprüfung:** Alle Einträge einer Quelle lassen sich über `contributor` finden und löschen.
- **Werbung:** `#ad-slot` in `public/index.html` ist vorbereitet, `hidden` entfernen genügt.
- **Vor der Veröffentlichung:** Impressum und Datenschutzerklärung ergänzen. Die Hintergrundkarte lädt von OpenFreeMap,
  dabei wird die IP-Adresse der Besucher dorthin übertragen.

## Daten aktualisieren

```bash
npm run data:plates                                          # Kürzel und Vorgaben
npm run data:places -- pfad/zu/germany-latest.osm.pbf        # Grenzen, danach Kürzel und Vorgaben
```

Für `data:places` werden `osmium-tool` und die Python-Pakete `shapely` und `tippecanoe` benötigt.

## Datenquellen

- Grenzen: © [OpenStreetMap](https://www.openstreetmap.org/copyright)-Mitwirkende, ODbL. Das gilt auch für `data/places.*`.
- Hintergrundkarte: [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, Daten von OpenStreetMap.
- Kürzel und Zulassungsbezirke: Wikipedia, [Liste der Kfz-Kennzeichen in Deutschland](https://de.wikipedia.org/wiki/Liste_der_Kfz-Kennzeichen_in_Deutschland)
  und [Liste der nicht mehr ausgegebenen Kennzeichen](https://de.wikipedia.org/wiki/Liste_der_deutschen_Kfz-Kennzeichen,_die_nicht_mehr_ausgegeben_werden), CC BY-SA 4.0.
