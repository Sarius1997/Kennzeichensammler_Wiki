"""Ordnet OSM-Verwaltungsgrenzen in Gemeinden und Ortsteile ein (Aufruf über build-places.sh)."""
import json
import sys
from shapely import STRtree
from shapely.geometry import shape

src, out_json, work = sys.argv[1:4]
CITY_STATES = {"DE-BE", "DE-HH"}  # Gemeinde und Bundesland zugleich, in OSM nur admin_level=4


def is_city_county(tags):
    """Kreisfreie Städte haben in OSM admin_level=6 und keine eigene Gemeindegrenze (level 8)."""
    ags = tags.get("de:amtlicher_gemeindeschluessel", "")
    return len(ags) == 8 or tags.get("name:prefix", "") in ("Kreisfreie Stadt", "Stadtkreis")


states, counties, municipalities, districts = [], [], [], []
with open(src, encoding="utf-8") as f:
    for line in f:
        feature = json.loads(line)
        p = feature["properties"]
        if p.get("@type") != "relation" or p.get("boundary") != "administrative" or not p.get("name") \
                or p["name"].startswith("Küstengewässer"):
            continue
        level = p["admin_level"]
        geom = shape(feature["geometry"])
        item = {"id": p["@id"], "name": p["name"], "geom": geom, "pt": geom.representative_point()}
        if level == "4" and p.get("ISO3166-2", "").startswith("DE-"):
            states.append(item)
            if p["ISO3166-2"] in CITY_STATES:
                municipalities.append(item)
        elif level == "6":
            (municipalities if is_city_county(p) else counties).append(item)
        elif level == "8":
            municipalities.append(item)
        elif level in ("9", "10", "11"):
            districts.append({**item, "level": int(level)})


def locate(items, containers):
    """Index des kleinsten Containers, in dem der Punkt jedes Elements liegt."""
    tree = STRtree([c["geom"] for c in containers])
    best = [None] * len(items)
    for i, c in zip(*tree.query([x["pt"] for x in items], predicate="within")):
        if best[i] is None or containers[c]["geom"].area < best[i]["geom"].area:
            best[i] = containers[c]
    return best


places = []


def emit(f, item, **extra):
    minx, miny, maxx, maxy = item["geom"].bounds
    places.append({
        "id": item["id"], "name": item["name"], **{k: v for k, v in extra.items() if v},
        "lat": round(item["pt"].y, 4), "lon": round(item["pt"].x, 4),
        "bbox": [round(v, 3) for v in (minx, miny, maxx, maxy)],
    })
    json.dump({"type": "Feature", "id": item["id"], "properties": {"name": item["name"]},
               "geometry": item["geom"].__geo_interface__}, f, ensure_ascii=False)
    f.write("\n")


# Alles außerhalb Deutschlands (Nachbarländer im Auszug) fällt über das fehlende Bundesland heraus.
kept = []
with open(f"{work}/municipality.geojsonl", "w", encoding="utf-8") as f:
    for m, state, county in zip(municipalities, locate(municipalities, states), locate(municipalities, counties)):
        if state:
            kept.append(m)
            emit(f, m, kind="municipality", county=county and county["name"], state=state["name"])
with open(f"{work}/district.geojsonl", "w", encoding="utf-8") as f:
    # Große zuerst: So liegen Stadtteile in den Kacheln über ihrem Stadtbezirk und sind anklickbar.
    districts.sort(key=lambda d: d["geom"].area, reverse=True)
    # Heißen Stadtbezirk und Stadtteil gleich, bleibt nur der größere, sonst verteilen sich Stimmen auf beide.
    seen = {}
    for d, parent in zip(districts, locate(districts, kept)):
        if not parent:
            continue
        twins = seen.setdefault((d["name"], parent["id"]), [])
        if any(t["geom"].contains(d["pt"]) for t in twins):
            continue
        twins.append(d)
        emit(f, d, kind="district", parent=parent["id"], level=d["level"])

with open(out_json, "w", encoding="utf-8") as f:
    f.write("[\n" + ",\n".join(json.dumps(p, ensure_ascii=False, separators=(",", ":")) for p in places) + "\n]\n")
print(f"{len(states)} Bundesländer, {len(counties)} Kreise, {len(kept)} Gemeinden, {len(places) - len(kept)} Ortsteile")
