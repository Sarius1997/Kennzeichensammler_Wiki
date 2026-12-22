#!/usr/bin/env bash
# Erzeugt data/places.json (Suche, Hierarchie) und data/places.pmtiles (Flächen für die Karte)
# aus einem OSM-Auszug. Nur nötig, um die Grenzen zu aktualisieren; die Ergebnisse liegen im Repo.
#
#   scripts/build-places.sh pfad/zu/germany-latest.osm.pbf [arbeitsverzeichnis]
#
# Benötigt: osmium-tool, python3 mit shapely, tippecanoe (pip install shapely tippecanoe)
set -euo pipefail
PBF=${1:?Pfad zum OSM-Auszug fehlt, z. B. von https://download.geofabrik.de/europe/germany.html}
WORK=${2:-$(mktemp -d)}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$WORK"

osmium tags-filter "$PBF" r/admin_level=4,6,8,9,10,11 -o "$WORK/admin.osm.pbf" --overwrite
cat > "$WORK/export.json" <<'JSON'
{"attributes": {"type": true, "id": true}, "area_tags": ["admin_level"], "linear_tags": false,
 "include_tags": ["admin_level", "boundary", "name", "name:prefix", "ISO3166-2", "de:amtlicher_gemeindeschluessel"]}
JSON
osmium export "$WORK/admin.osm.pbf" -c "$WORK/export.json" --geometry-types=polygon \
  -f geojsonseq -x print_record_separator=false -o "$WORK/admin.geojsonl" --overwrite
python3 "$ROOT/scripts/build_places.py" "$WORK/admin.geojsonl" "$ROOT/data/places.json" "$WORK"
tippecanoe -o "$ROOT/data/places.pmtiles" --force --quiet --preserve-input-order \
  -Z4 -z11 --no-feature-limit --no-tile-size-limit --no-tiny-polygon-reduction \
  --detect-shared-borders --simplification=6 --simplification-at-maximum-zoom=2 \
  --attribution='© OpenStreetMap-Mitwirkende' \
  -L municipality:"$WORK/municipality.geojsonl" -L district:"$WORK/district.geojsonl"
node "$ROOT/scripts/build-plates.mjs"  # Vorgaben hängen an den Gemeinden
ls -lh "$ROOT"/data/places.*
