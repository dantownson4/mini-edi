"""
Download the OpenStreetMap survey data Mini EDI is built from.

    python tools/fetch_osm.py

Runs two Overpass API queries (a detailed one around the airport and a coarser one for
the wider surroundings), merges them and writes tools/edi_osm.json.gz, which is the input
of tools/build_world_data.py. Standard library only.

Map data (c) OpenStreetMap contributors, ODbL 1.0 - https://www.openstreetmap.org/copyright
"""
import gzip
import json
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

OUT = Path(__file__).resolve().parent / "edi_osm.json.gz"
ENDPOINTS = [
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]

INNER = "55.922,-3.450,55.978,-3.295"
OUTER = "55.885,-3.515,56.015,-3.230"

QUERY_INNER = f"""[out:json][timeout:120];
(
 nwr["aeroway"]({INNER});
 way["highway"]({INNER}); way["railway"]({INNER});
 nwr["building"]({INNER}); nwr["building:part"]({INNER});
 nwr["waterway"]({INNER}); nwr["natural"]({INNER}); nwr["landuse"]({INNER});
 nwr["leisure"]({INNER}); nwr["amenity"="parking"]({INNER});
 nwr["man_made"]({INNER}); way["barrier"="hedge"]({INNER});
);
out body; >; out skel qt;"""

QUERY_OUTER = f"""[out:json][timeout:120];
(
 way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified)(_link)?$"]({OUTER});
 way["railway"="rail"]({OUTER});
 way["natural"~"^(coastline|water|wood)$"]({OUTER}); relation["natural"~"^(water|wood)$"]({OUTER});
 way["landuse"~"^(farmland|forest|residential|industrial|commercial|retail|meadow|reservoir)$"]({OUTER});
 relation["landuse"~"^(farmland|forest|residential)$"]({OUTER});
 way["waterway"~"^(river|canal)$"]({OUTER});
);
out body; >; out skel qt;"""

KEEP_TAGS = {
    "aeroway", "ref", "surface", "width", "runway", "highway", "service", "lanes", "oneway",
    "junction", "bridge", "tunnel", "layer", "name", "railway", "building", "building:part",
    "building:levels", "height", "min_height", "roof:shape", "roof:height", "roof:direction",
    "waterway", "natural", "landuse", "leisure", "amenity", "parking", "man_made", "barrier",
    "type", "leaf_type", "area", "usage", "tourism", "construction",
}


def query(q):
    data = urllib.parse.urlencode({"data": q}).encode()
    errors = []
    for url in ENDPOINTS:
        try:
            req = urllib.request.Request(url, data=data, headers={"User-Agent": "Mozilla/5.0 (osm-query script)"})
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read())["elements"]
        except Exception as exc:  # try the next mirror
            errors.append(f"{url}: {exc}")
    sys.exit("Overpass query failed:\n  " + "\n  ".join(errors))


def merge(*element_lists):
    """Merge element lists, preferring copies that carry tags, and drop unused detail."""
    seen = {}
    for elements in element_lists:
        for e in elements:
            key = (e["type"], e["id"])
            if key not in seen or (e.get("tags") and not seen[key].get("tags")):
                seen[key] = e
    used = {n for (t, _), e in seen.items() if t == "way" for n in e["nodes"]}
    out = []
    for (kind, _), e in seen.items():
        tags = {k: v for k, v in e.get("tags", {}).items() if k in KEEP_TAGS}
        if kind == "node":
            if e["id"] not in used and not tags:
                continue
            slim = {"type": "node", "id": e["id"], "lat": e["lat"], "lon": e["lon"]}
        elif kind == "way":
            slim = {"type": "way", "id": e["id"], "nodes": e["nodes"]}
        else:
            slim = {"type": "relation", "id": e["id"], "members": e["members"]}
        if tags:
            slim["tags"] = tags
        out.append(slim)
    return out


def write(elements):
    raw = json.dumps({"elements": elements}, separators=(",", ":"), ensure_ascii=False).encode()
    with gzip.GzipFile(OUT, "wb", mtime=0) as f:
        f.write(raw)
    print(f"{OUT.name}: {len(elements):,} elements, {OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    if len(sys.argv) > 2:  # merge already-downloaded Overpass responses
        write(merge(*(json.load(open(p, encoding="utf-8"))["elements"] for p in sys.argv[1:])))
    else:
        with ThreadPoolExecutor(2) as pool:
            write(merge(*pool.map(query, (QUERY_INNER, QUERY_OUTER))))
