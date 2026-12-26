"""
Turn the OpenStreetMap extract (tools/edi_osm.json.gz) into the data Mini EDI renders.

    pip install shapely numpy
    python tools/build_world_data.py

Outputs
  assets/edi_airfield.json    runway, paved areas, taxiway markings, stands, taxi routing graph
  assets/edi_world.json       roads, rail, water, land use, car parks, trees, distant buildings
  tools/campus_buildings.json airport buildings, consumed by tools/build_airport_blender.py

World frame (same as js/config.js): 1 unit = 10 m, +x = east, +z = south,
origin at 55.9500 N 3.3725 W. Coordinates are stored as integers in 1/100 unit (10 cm).

Paved outlines OSM does not carry (runway turn pads, the former runway 12/30 that is now
Taxiway M, the closed pad, disused strips) were traced from aerial imagery and live in the
TRACED_* tables below.

Map data (c) OpenStreetMap contributors, ODbL 1.0.
"""
import gzip
import heapq
import json
import math
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import linemerge, polygonize, unary_union

ROOT = Path(__file__).resolve().parent.parent
OSM = ROOT / "tools" / "edi_osm.json.gz"
OUT_AIRFIELD = ROOT / "assets" / "edi_airfield.json"
OUT_WORLD = ROOT / "assets" / "edi_world.json"
OUT_CAMPUS = ROOT / "tools" / "campus_buildings.json"

LAT0, LON0 = 55.9500, -3.3725
M_LAT = 111320.0
M_LON = 111320.0 * math.cos(math.radians(LAT0))

INNER = box(-480, -308, 480, 308)      # detailed OSM coverage
OUTER = box(-790, -700, 850, 700)      # coarse coverage
TERMINAL = (62.0, 14.0)

RNG = np.random.default_rng(24)


# ----------------------------------------------------------------------------------------
# OSM access
# ----------------------------------------------------------------------------------------
class Osm:
    def __init__(self, path):
        with gzip.open(path) as f:
            elements = json.load(f)["elements"]
        self.xy, self.node_tags, self.ways, self.rels = {}, {}, {}, {}
        for e in elements:
            if e["type"] == "node":
                self.xy[e["id"]] = (
                    (e["lon"] - LON0) * M_LON / 10.0,
                    -(e["lat"] - LAT0) * M_LAT / 10.0,
                )
                if "tags" in e:
                    self.node_tags[e["id"]] = e["tags"]
            elif e["type"] == "way":
                self.ways[e["id"]] = e
            else:
                self.rels[e["id"]] = e

    def pts(self, way):
        return [self.xy[n] for n in way["nodes"] if n in self.xy]

    def tagged_ways(self, key, values=None):
        for w in self.ways.values():
            v = w.get("tags", {}).get(key)
            if v is not None and (values is None or v in values):
                yield w, w["tags"]

    def rel_polygon(self, rel):
        def rings(role):
            lines = [
                LineString(self.pts(self.ways[m["ref"]]))
                for m in rel["members"]
                if m["type"] == "way" and (m.get("role") or "outer") == role
                and m["ref"] in self.ways and len(self.pts(self.ways[m["ref"]])) > 1
            ]
            return list(polygonize(unary_union(lines))) if lines else []

        outer, inner = unary_union(rings("outer")), unary_union(rings("inner"))
        return outer.difference(inner) if not outer.is_empty else outer

    def areas(self, key, values):
        """Yield (geometry, tags) of closed ways and multipolygon relations."""
        for w, t in self.tagged_ways(key, values):
            if len(w["nodes"]) > 3 and w["nodes"][0] == w["nodes"][-1]:
                p = make_valid(Polygon(self.pts(w)))
                if not p.is_empty:
                    yield p, t
        for r in self.rels.values():
            t = r.get("tags", {})
            if t.get(key) in values:
                p = make_valid(self.rel_polygon(r))
                if not p.is_empty:
                    yield p, t


def make_valid(g):
    return g if g.is_valid else g.buffer(0)


def polys(g):
    if g.is_empty:
        return []
    if isinstance(g, Polygon):
        return [g]
    return [p for p in getattr(g, "geoms", []) if isinstance(p, Polygon)]


def lines_of(g):
    if g.is_empty:
        return []
    if isinstance(g, LineString):
        return [g]
    return [x for x in getattr(g, "geoms", []) if isinstance(x, LineString)]


def flat(coords):
    out = []
    for c in coords:
        out.append(int(round(c[0] * 100)))
        out.append(int(round(c[1] * 100)))
    return out


def enc_poly(p):
    """Polygon -> [outer ring, hole, ...] without the repeated closing vertex."""
    return [flat(list(r.coords)[:-1]) for r in (p.exterior, *p.interiors)]


def enc_area(g, tol=0.03, min_area=0.02):
    return [enc_poly(p) for p in polys(g.simplify(tol)) if p.area >= min_area and len(p.exterior.coords) > 3]


def closing(g, r):
    """Morphological closing: rounds every inside corner, i.e. produces taxiway fillets."""
    return g.buffer(r, quad_segs=6).buffer(-r, quad_segs=6)


# ----------------------------------------------------------------------------------------
# Traced pavement (world units, from aerial imagery)
# ----------------------------------------------------------------------------------------
RWY_HALF_WIDTH = 2.85  # 45 m runway plus paved shoulders

TRACED_ASPHALT = {
    "turn_pad_06": [(-98.6, 62.0), (-99.3, 63.7), (-100.75, 68.75), (-103.4, 70.1), (-102.7, 73.1),
                    (-105.0, 74.4), (-108.7, 68.3), (-108.0, 65.0)],
    "turn_pad_24": [(100.0, -58.8), (100.9, -57.3), (106.25, -56.4), (108.9, -57.9), (110.9, -55.9),
                    (113.1, -57.0), (109.4, -63.9), (105.0, -62.5)],
    "closed_pad": [(73.6, -21.0), (71.2, -19.6), (69.9, -16.8), (70.1, -14.3), (71.9, -13.3), (77.5, -12.2),
                   (80.3, -10.5), (83.8, -8.7), (87.0, -8.0), (88.7, -8.6), (88.7, -10.2), (84.5, -14.3),
                   (81.0, -16.8), (79.3, -18.9), (76.8, -20.7)],
    "equipment_pad": [(129.0, 14.4), (141.6, 21.4), (140.7, 23.3), (138.0, 24.7), (133.6, 26.4),
                      (129.5, 22.9), (127.0, 19.0)],
    "link_mp": [(83.1, -18.3), (89.6, -19.6), (94.5, -20.4), (98.0, -19.8), (95.9, -18.6), (90.3, -17.2),
                (89.2, -15.7), (88.2, -15.0), (85.0, -16.4)],
    "disused_a": [(148.7, 17.0), (156.8, 13.9), (161.0, 15.7), (150.1, 20.1)],
    "disused_b": [(166.7, 10.2), (176.3, 5.3), (181.6, 4.6), (183.7, 6.7), (167.2, 13.2)],
}
# Former runway 08/26, today's Taxiway H: a concrete strip much wider than the taxiway itself.
TRACED_CONCRETE = {
    "old_08_26": [(135.0, 37.4), (140.8, 32.0), (178.75, 9.4), (181.9, 13.4), (172.8, 18.9), (128.3, 46.0),
                  (127.0, 47.2)],
    "apron_16": [(77.0, -4.5), (86.0, -4.0), (87.0, 8.0), (80.0, 10.0)],
    "apron_33": [(127.0, 33.0), (134.0, 31.0), (135.5, 39.0), (129.0, 41.0)],
}
TRACED_GRASS = {
    "island_mh": [(141.6, 31.7), (147.2, 24.5), (149.7, 24.9), (150.1, 26.7)],
}
# Former runway 12/30, today's Taxiway M (centre line; full paved width 6.2 units)
OLD_12_30 = [(86.3, -13.3), (91.0, -10.3), (152.6, 23.6)]
CLOSED_CROSSES = [(79.7, -15.8, 0.8), (85.2, -10.2, 0.8), (78.0, -17.6, 2.0)]


def build_airfield(osm):
    taxi, stands, aprons = [], [], []
    for w, t in osm.tagged_ways("aeroway"):
        a = t["aeroway"]
        if a == "taxiway":
            taxi.append((w, t))
        elif a == "parking_position" and w["nodes"][0] != w["nodes"][-1]:
            stands.append((w, t))
        elif a == "apron" and len(w["nodes"]) > 3:
            aprons.append((t.get("ref", ""), make_valid(Polygon(osm.pts(w)))))
    for r in osm.rels.values():
        if r.get("tags", {}).get("aeroway") == "apron":
            aprons.append((r["tags"].get("name", ""), make_valid(osm.rel_polygon(r))))
    print("aprons:", [(n or "?", round(p.area)) for n, p in aprons])

    # --- runway -------------------------------------------------------------------------
    rwy_pts, stop_ends = [], []
    for w, t in osm.tagged_ways("aeroway", {"runway", "stopway"}):
        rwy_pts += osm.pts(w) if t["aeroway"] == "runway" else []
        stop_ends += osm.pts(w) if t["aeroway"] == "stopway" else []
    main = next(w for w, t in osm.tagged_ways("aeroway", {"runway"}) if t.get("ref") == "06/24")
    thr = sorted((osm.pts(main)[0], osm.pts(main)[-1]))         # displaced thresholds, west first
    a, b = min(rwy_pts), max(rwy_pts)                           # full pavement ends, west first
    length = math.dist(a, b)
    ux, uz = (b[0] - a[0]) / length, (b[1] - a[1]) / length
    s0, s1 = min(stop_ends), max(stop_ends)
    runway_geom = LineString([a, b]).buffer(RWY_HALF_WIDTH, cap_style="flat")
    stop_geom = unary_union([
        LineString([s0, a]).buffer(RWY_HALF_WIDTH, cap_style="flat"),
        LineString([b, s1]).buffer(RWY_HALF_WIDTH, cap_style="flat"),
    ])
    print(f"runway {length * 10:.0f} m, heading {math.degrees(math.atan2(ux, -uz)):.2f}, "
          f"displaced {math.dist(a, thr[0]) * 10:.0f}/{math.dist(b, thr[1]) * 10:.0f} m")

    # --- pavement -----------------------------------------------------------------------
    def ribbon(pts, half):
        return LineString(pts).buffer(half, quad_segs=6)

    by_ref = defaultdict(list)
    ribbons = []
    for w, t in taxi:
        pts = osm.pts(w)
        by_ref[t.get("ref", "")].append(LineString(pts))
        ribbons.append(ribbon(pts, 1.35))
    apron_geom = unary_union([p for _, p in aprons])
    asphalt_traced = unary_union([Polygon(p).buffer(0) for p in TRACED_ASPHALT.values()])
    concrete_traced = unary_union([Polygon(p).buffer(0) for p in TRACED_CONCRETE.values()])
    old_1230 = LineString(OLD_12_30).buffer(3.1, cap_style="flat", join_style="mitre")

    main_side = unary_union([apron_geom, concrete_traced] + ribbons)
    paved = unary_union([
        closing(unary_union(ribbons + [runway_geom]), 1.5),
        closing(main_side, 1.9),
        closing(unary_union([old_1230, asphalt_traced] + ribbons), 1.2),
    ]).difference(runway_geom).difference(stop_geom)
    paved = paved.difference(unary_union([Polygon(p).buffer(0.01) for p in TRACED_GRASS.values()]))

    ref = lambda *names: unary_union([ln for n in names for ln in by_ref[n]])
    a_mid = ref("A").intersection(box(-46, -40, 66, 80))
    asphalt_zone = unary_union([
        runway_geom.buffer(1.0), asphalt_traced, old_1230,
        a_mid.buffer(2.6), ref("B", "C", "P", "Q").buffer(2.6),
        box(19, 0.5, 33.5, 11.5), box(44, -13, 57.5, -3.2),       # links from A towards E and F
        Polygon([(141.5, 19), (146, 16.8), (155.5, 24), (150.5, 27.5), (146, 26.4), (140.5, 26)]),
    ]).difference(unary_union([p for n, p in aprons if n in ("North Apron", "East Apron", "Main Apron")]))
    asphalt = paved.intersection(asphalt_zone)
    concrete = paved.difference(asphalt_zone)
    asphalt = make_valid(asphalt.buffer(0.02))
    concrete = make_valid(concrete.buffer(0.02))
    all_paved = unary_union([paved, runway_geom, stop_geom])
    shoulder = all_paved.buffer(0.28, join_style="mitre").difference(runway_geom)

    # --- taxi routing graph: taxiways + stand lead-ins + runway share OSM nodes ----------
    ids, coords, edges = {}, [], []

    def nid(n):
        if n not in ids:
            ids[n] = len(coords)
            coords.append(osm.xy[n])
        return ids[n]

    for w, _ in taxi:
        for p, q in zip(w["nodes"], w["nodes"][1:]):
            edges.append([nid(p), nid(q), 0])
    for w, t in osm.tagged_ways("aeroway", {"runway"}):
        for p, q in zip(w["nodes"], w["nodes"][1:]):
            edges.append([nid(p), nid(q), 1])

    terminal_geom = unary_union([
        make_valid(Polygon(osm.pts(w))) for w, _ in osm.tagged_ways("building:part") if len(w["nodes"]) > 3
    ])
    taxi_nodes = {n for w, _ in taxi for n in w["nodes"]}
    stand_out, stand_edges = [], []
    for w, t in stands:
        nodes = [n for n in w["nodes"] if n in osm.xy]
        if nodes[0] not in taxi_nodes and nodes[-1] in taxi_nodes:
            nodes.reverse()
        linked = nodes[0] in taxi_nodes
        if not linked:                    # nose = end nearer to a building
            d = [terminal_geom.distance(Point(osm.xy[n])) for n in (nodes[0], nodes[-1])]
            if d[0] < d[1]:
                nodes.reverse()
        nose, prev = osm.xy[nodes[-1]], osm.xy[nodes[-2]]
        hdg = math.degrees(math.atan2(nose[0] - prev[0], -(nose[1] - prev[1]))) % 360
        gap = terminal_geom.distance(Point(nose))
        stand_out.append({
            "id": t.get("ref", str(w["id"])), "p": flat([osm.xy[n] for n in nodes]),
            "hdg": round(hdg, 1), "gap": round(gap, 2), "linked": linked,
        })
        if linked:
            for p, q in zip(nodes, nodes[1:]):
                stand_edges.append((p, q))
        stand_out[-1]["_node"] = nodes[-1] if linked else None
    for p, q in stand_edges:
        edges.append([nid(p), nid(q), 2])
    for s in stand_out:
        n = s.pop("_node")
        s["node"] = ids[n] if n is not None else -1
    print(f"stands: {len(stand_out)} ({sum(s['linked'] for s in stand_out)} on the taxi graph)")

    # --- holding positions ---------------------------------------------------------------
    taxi_lines = [LineString(osm.pts(w)) for w, _ in taxi]
    holds = []
    for n, t in osm.node_tags.items():
        if t.get("aeroway") != "holding_position":
            continue
        p = Point(osm.xy[n])
        ln = min(taxi_lines, key=lambda l: l.distance(p))
        if ln.distance(p) > 1.0:
            continue
        s = ln.project(p)
        q0, q1 = ln.interpolate(max(0, s - 0.3)), ln.interpolate(min(ln.length, s + 0.3))
        ang = math.atan2(q1.x - q0.x, q1.y - q0.y)
        # A runway holding point is on a taxiway near the runway; the bar's solid side faces away from it.
        rw = LineString([a, b])
        c = ln.interpolate(s)
        toward = rw.interpolate(rw.project(c))
        if (q1.x - q0.x) * (toward.x - c.x) + (q1.y - q0.y) * (toward.y - c.y) < 0:
            ang += math.pi
        holds.append({"p": flat([(c.x, c.y)]), "a": round(ang, 3), "r": int(rw.distance(c) < 13.0)})

    # --- lights --------------------------------------------------------------------------
    blue = []
    taxi_only = closing(unary_union(ribbons), 1.5).difference(runway_geom.buffer(1.2)).buffer(0.12)
    for poly in polys(taxi_only):
        for ring in (poly.exterior, *poly.interiors):
            for k in range(int(ring.length // 3.2)):
                p = ring.interpolate(k * 3.2)
                if not concrete_like_apron(apron_geom, p):
                    blue.append((p.x, p.y))

    airfield = {
        "attribution": "Map data (c) OpenStreetMap contributors, ODbL 1.0",
        "runway": {
            "a": [round(v, 3) for v in a], "b": [round(v, 3) for v in b],
            "thr06": round(math.dist(a, thr[0]), 2), "thr24": round(math.dist(b, thr[1]), 2),
            "stop06": round(math.dist(a, s0), 2), "stop24": round(math.dist(b, s1), 2),
            "halfWidth": RWY_HALF_WIDTH,
        },
        "shoulder": enc_area(shoulder, 0.04),
        "asphalt": enc_area(asphalt, 0.03),
        "concrete": enc_area(concrete, 0.03),
        "taxiLines": [{"ref": t.get("ref", ""), "p": flat(osm.pts(w))} for w, t in taxi],
        "stands": stand_out,
        "holds": holds,
        "crosses": [[int(x * 100), int(z * 100), int(s * 100)] for x, z, s in CLOSED_CROSSES],
        "blueLights": flat(blue),
        "windsocks": flat([osm.xy[n] for n, t in osm.node_tags.items() if t.get("aeroway") == "windsock"]),
        "graph": {"nodes": flat(coords), "edges": edges},
    }
    return airfield, all_paved, terminal_geom


def concrete_like_apron(apron_geom, p):
    return apron_geom.distance(p) < 0.4


# ----------------------------------------------------------------------------------------
# Roads and rail with bridge profiles
# ----------------------------------------------------------------------------------------
#        class          width (units)
ROAD_CLASSES = [
    ("motorway", 1.10), ("motorway_link", 0.60), ("trunk", 0.80), ("trunk_link", 0.55),
    ("primary", 0.78), ("primary_link", 0.55), ("secondary", 0.72), ("secondary_link", 0.55),
    ("tertiary", 0.70), ("tertiary_link", 0.55), ("unclassified", 0.62), ("residential", 0.58),
    ("living_street", 0.52), ("service", 0.48), ("track", 0.30), ("construction", 0.6),
    ("cycleway", 0.26), ("footway", 0.20), ("pedestrian", 0.35),
]
ROAD_INDEX = {n: i for i, (n, _) in enumerate(ROAD_CLASSES)}
THROUGH = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary",
           "secondary_link", "tertiary", "tertiary_link", "unclassified"}
BRIDGE_H, RAMP = 0.68, 0.055  # 6.8 m clearance, 5.5 % approach grade


def lanes_of(t):
    try:
        return max(1, int(float(t.get("lanes", "0").split(";")[0])))
    except ValueError:
        return 0


def road_width(t):
    h = t["highway"]
    w = dict(ROAD_CLASSES)[h]
    n = lanes_of(t)
    if n and h in THROUGH:
        w = max(0.42, n * 0.345 + (0.33 if h == "motorway" else 0.06))
    if h == "service" and t.get("service") == "driveway":
        w = 0.32
    if h == "service" and t.get("service") == "parking_aisle":
        w = 0.55
    return round(w, 2)


def near_campus(x, z):
    return -140 < x < 215 and -80 < z < 135


def build_network(osm, kind):
    """kind: 'road' or 'rail'. Returns segments [{way tags, nodes, pts, heights}]."""
    segs = []
    if kind == "road":
        for w, t in osm.tagged_ways("highway", set(ROAD_INDEX)):
            if t.get("area") == "yes":
                continue
            pts = osm.pts(w)
            if len(pts) < 2:
                continue
            cx, cz = pts[len(pts) // 2]
            if t["highway"] in ("cycleway", "footway", "pedestrian"):
                if not near_campus(cx, cz) or t.get("tunnel") == "building_passage":
                    continue
            if t["highway"] == "construction" and t.get("construction") in ("cycleway", "steps", "footway"):
                continue
            segs.append({"t": t, "n": [n for n in w["nodes"] if n in osm.xy]})
    else:
        for w, t in osm.tagged_ways("railway", {"rail", "tram"}):
            if t.get("tunnel") == "yes" and t["railway"] == "rail":
                continue
            segs.append({"t": t, "n": [n for n in w["nodes"] if n in osm.xy]})
    segs = [s for s in segs if len(s["n"]) > 1]
    return segs


def profile_bridges(osm, roads, rails, water):
    """Assign a height to every node so bridges clear what they cross and ramps meet them."""
    everything = roads + rails
    geoms = [LineString([osm.xy[n] for n in s["n"]]) for s in everything]
    tree = shapely.STRtree(geoms)
    height = {}

    def lvl(t):
        try:
            return int(float(t.get("layer", 1 if t.get("bridge") else 0)))
        except ValueError:
            return 0

    for i, s in enumerate(everything):
        t = s["t"]
        if not t.get("bridge") or t.get("bridge") == "no":
            continue
        crosses = False
        for j in tree.query(geoms[i], predicate="intersects"):
            o = everything[j]
            if j == i or lvl(o["t"]) >= lvl(t) or set(o["n"]) & set(s["n"]):
                continue
            if o["t"].get("highway") in ("footway", "cycleway", "track", "path", "steps"):
                continue
            crosses = True
            break
        mx, mz = osm.xy[s["n"][len(s["n"]) // 2]]
        if t.get("highway") and 20 < mx < 140 and -30 < mz < 45:
            crosses = False                       # terminal forecourt decks over the Gogar Burn
        h = BRIDGE_H * max(1, lvl(t)) if crosses else 0.0
        s["bridge"] = 2 if crosses else 1
        for n in s["n"]:
            height[n] = max(height.get(n, 0), h)

    # Relax ramps along each network separately
    for net in (roads, rails):
        adj = defaultdict(list)
        for s in net:
            for p, q in zip(s["n"], s["n"][1:]):
                d = math.dist(osm.xy[p], osm.xy[q])
                adj[p].append((q, d))
                adj[q].append((p, d))
        grade = RAMP if net is roads else 0.032
        heap = [(-h, n) for n, h in height.items() if n in adj]
        heapq.heapify(heap)
        while heap:
            nh, n = heapq.heappop(heap)
            h = -nh
            if h < height.get(n, 0):
                continue
            for q, d in adj[n]:
                hq = h - d * grade
                if hq > height.get(q, 0) + 1e-6 and hq > 0.01:
                    height[q] = hq
                    heapq.heappush(heap, (-hq, q))
    return height


def densify(pts, hs, grade, step=2.5):
    """Insert points on sloping stretches so ramps are smooth and end where they should."""
    op, oh = [pts[0]], [hs[0]]
    for (p, q, h0, h1) in zip(pts, pts[1:], hs, hs[1:]):
        d = math.dist(p, q)
        n = max(1, int(math.ceil(d / step))) if (h0 > 0 or h1 > 0) else 1
        for k in range(1, n + 1):
            f = k / n
            op.append((p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f))
            oh.append(max(h0 + (h1 - h0) * f if n == 1 else 0, h0 - f * d * grade, h1 - (1 - f) * d * grade, 0))
    return op, oh


def simplify_line(pts, tol):
    return list(LineString(pts).simplify(tol).coords) if len(pts) > 2 else pts


def encode_roads(osm, roads, height, paved):
    use = defaultdict(int)
    for s in roads:
        if s["t"]["highway"] in THROUGH:
            for k, n in enumerate(s["n"]):
                use[n] += 1 if 0 < k < len(s["n"]) - 1 else 2
    junction = {}
    out, lanes = [], []
    apron = paved.buffer(-0.05)
    shapely.prepare(apron)

    def jid(n):
        return junction.setdefault(n, len(junction))

    for s in roads:
        t, hw = s["t"], s["t"]["highway"]
        nodes = s["n"]
        mid = osm.xy[nodes[len(nodes) // 2]]
        inside = INNER.contains(Point(mid))
        if not inside and hw not in THROUGH:
            continue
        if hw in ("service", "track") and not (-330 < mid[0] < 420 and -250 < mid[1] < 290):
            continue
        through = hw in THROUGH
        line = LineString([osm.xy[n] for n in nodes])
        if apron.intersects(line):               # airside: a painted lane on the apron, not a road
            if hw == "service" and s["t"].get("tunnel") is None:
                lanes += [flat(l.coords) for l in lines_of(line.intersection(apron)) if l.length > 0.6]
            if hw != "service":
                continue
            for l in lines_of(line.difference(apron)):
                if l.length > 0.3:
                    out.append({"c": ROAD_INDEX[hw], "w": int(road_width(t) * 100), "p": flat(l.coords)})
            continue
        cuts = [0] + [k for k in range(1, len(nodes) - 1) if through and use[nodes[k]] > 1] + [len(nodes) - 1]
        oneway = t.get("oneway")
        ow = 1 if oneway == "yes" or t.get("junction") in ("roundabout", "circular") or hw == "motorway" else 0
        if oneway == "-1":
            ow = -1
        for i, j in zip(cuts, cuts[1:]):
            part = nodes[i:j + 1]
            if ow == -1:
                part = part[::-1]
            pts, hs = [osm.xy[n] for n in part], [height.get(n, 0.0) for n in part]
            rec = {"c": ROAD_INDEX[hw], "w": int(road_width(t) * 100)}
            if max(hs) > 0:
                pts, hs = densify(pts, hs, RAMP)
                rec["h"] = [int(round(h * 100)) for h in hs]
            else:
                pts = simplify_line(pts, 0.02 if near_campus(*mid) else 0.06)
            rec["p"] = flat(pts)
            if ow:
                rec["o"] = 1
            if lanes_of(t) > 1:
                rec["l"] = lanes_of(t)
            if s.get("bridge") == 2:
                rec["b"] = 1
            if t.get("service") == "parking_aisle":
                rec["k"] = 1
            if through and inside:
                rec["n"] = [jid(part[0]), jid(part[-1])]
            out.append(rec)
    return out, lanes


def encode_rails(osm, rails, height):
    out, tram_lines, train_lines = [], [], []
    for s in rails:
        pts = [osm.xy[n] for n in s["n"]]
        if not OUTER.intersects(LineString(pts)):
            continue
        hs = [height.get(n, 0.0) for n in s["n"]]
        rec = {"t": int(s["t"]["railway"] == "tram")}
        if max(hs) > 0:
            pts, hs = densify(pts, hs, 0.032)
            rec["h"] = [int(round(h * 100)) for h in hs]
        if s.get("bridge") == 2:
            rec["b"] = 1
        rec["p"] = flat(pts)
        out.append(rec)
        if s["t"].get("service"):
            continue
        z = lambda i: hs[i]
        ln = LineString([(p[0], p[1], z(i)) for i, p in enumerate(pts)])
        (tram_lines if rec["t"] else train_lines).append(ln)

    def longest(lines, near, count):
        merged = lines_of(linemerge(lines)) if len(lines) > 1 else lines
        merged = [m for m in merged if m.length > 60]
        merged.sort(key=lambda m: m.distance(Point(near)) - m.length * 0.2)
        res = []
        for m in merged[:count]:
            cs = list(m.coords)
            if math.dist(cs[0][:2], near) > math.dist(cs[-1][:2], near):
                cs.reverse()
            res.append({"p": flat(cs), "h": [int(round(c[2] * 100)) for c in cs]})
            print(f"  path {m.length * 10:.0f} m from ({cs[0][0]:.0f},{cs[0][1]:.0f}) to ({cs[-1][0]:.0f},{cs[-1][1]:.0f})")
        return res

    print("tram paths:")
    tram = longest(tram_lines, (72, 27), 2)
    print("train paths:")
    train = longest(train_lines, (200, 20), 2)
    return out, tram, train


# ----------------------------------------------------------------------------------------
# Landscape
# ----------------------------------------------------------------------------------------
def build_water(osm):
    areas = [g for g, t in osm.areas("natural", {"water"})] + [g for g, t in osm.areas("landuse", {"reservoir"})]
    areas = [g for g in areas if g.area > 0.15]
    lines = []
    for w, t in osm.tagged_ways("waterway", {"river", "canal", "stream"}):
        if t.get("tunnel"):
            continue
        ln = LineString(osm.pts(w)) if len(osm.pts(w)) > 1 else None
        if ln is not None:
            lines.append(ln.buffer({"river": 1.1, "canal": 0.55, "stream": 0.14}[t["waterway"]], quad_segs=3))
    water = unary_union(areas + lines).intersection(OUTER)

    # Firth of Forth: coastline ways keep the sea on their right-hand side
    coast = [osm.pts(w) for w, _ in osm.tagged_ways("natural", {"coastline"})]
    if coast:
        merged = linemerge([LineString(c) for c in coast if len(c) > 1])
        cells = polygonize(unary_union([OUTER.exterior] + [l.intersection(OUTER) for l in lines_of(merged)]))
        sea = []
        for cell in cells:
            votes = 0
            for ln in lines_of(merged):
                cs = list(ln.coords)
                for p, q in list(zip(cs, cs[1:]))[::5]:
                    mx, mz, d = (p[0] + q[0]) / 2, (p[1] + q[1]) / 2, math.dist(p, q)
                    if d < 1e-6 or not OUTER.contains(Point(mx, mz)):
                        continue
                    # travelling p->q with +z south: right-hand normal is (-dz, dx)
                    rx, rz = -(q[1] - p[1]) / d, (q[0] - p[0]) / d
                    votes += cell.contains(Point(mx + rx * 0.4, mz + rz * 0.4))
                    votes -= cell.contains(Point(mx - rx * 0.4, mz - rz * 0.4))
            if votes > 0:
                sea.append(cell)
        print(f"sea cells: {len(sea)}, area {sum(c.area for c in sea):.0f}")
        water = unary_union([water] + sea)
    return water


LANDUSE = {
    # key           OSM selectors                                                      tolerance
    "field":   [("landuse", {"farmland"})],
    "meadow":  [("landuse", {"meadow", "greenfield"}), ("natural", {"grassland", "heath"})],
    "grass":   [("landuse", {"grass", "recreation_ground", "cemetery", "village_green", "allotments"}),
                ("leisure", {"park", "pitch", "golf_course", "garden", "sports_centre"})],
    "wood":    [("natural", {"wood"}), ("landuse", {"forest"})],
    "scrub":   [("natural", {"scrub", "wetland"})],
    "urban":   [("landuse", {"residential"})],
    "works":   [("landuse", {"industrial", "commercial", "retail", "railway", "farmyard", "garages"})],
    "dirt":    [("landuse", {"construction", "brownfield", "quarry"})],
}


def build_landuse(osm, water, paved):
    out, geoms = {}, {}
    for key, selectors in LANDUSE.items():
        items = []
        for k, vals in selectors:
            for g, _ in osm.areas(k, vals):
                g = g.intersection(OUTER)
                if g.area > 0.3:
                    items.append(g)
        enc = []
        if key in ("wood", "scrub", "works", "urban", "dirt"):
            items = polys(unary_union(items))
        for g in items:
            near = near_campus(g.centroid.x, g.centroid.y)
            if key in ("works", "dirt", "grass", "meadow"):
                g = make_valid(g.difference(paved))
            enc += enc_area(g, 0.05 if near else 0.25, 0.3)
        out[key] = enc
        geoms[key] = items
    aerodrome = [g for g, _ in osm.areas("aeroway", {"aerodrome"})]
    out["airfield"] = enc_area(unary_union(aerodrome), 0.1)
    print("landuse:", {k: len(v) for k, v in out.items()})
    return out, geoms


def sample_points(geom, spacing):
    """Jittered grid sampling inside a geometry."""
    x0, z0, x1, z1 = geom.bounds
    nx, nz = int((x1 - x0) / spacing) + 1, int((z1 - z0) / spacing) + 1
    gx, gz = np.meshgrid(x0 + (np.arange(nx) + 0.5) * spacing, z0 + (np.arange(nz) + 0.5) * spacing)
    px = gx.ravel() + RNG.uniform(-0.42, 0.42, gx.size) * spacing
    pz = gz.ravel() + RNG.uniform(-0.42, 0.42, gx.size) * spacing
    shapely.prepare(geom)
    m = shapely.contains_xy(geom, px, pz)
    return np.column_stack([px[m], pz[m]])


def build_trees(osm, land, blocked):
    cloud = []
    for g in land["wood"]:
        d = g.distance(Point(TERMINAL))
        if d < 480:
            cloud.append(sample_points(g, 1.15 if d < 130 else 1.7 if d < 230 else 3.0))
    for g in land["scrub"]:
        if g.distance(Point(TERMINAL)) < 220:
            cloud.append(sample_points(g, 2.2))
    single = [osm.xy[n] for n, t in osm.node_tags.items() if t.get("natural") == "tree"]
    for w, _ in osm.tagged_ways("natural", {"tree_row"}):
        ln = LineString(osm.pts(w))
        single += [(p.x, p.y) for p in (ln.interpolate(k * 0.95) for k in range(int(ln.length / 0.95) + 1))]
    pts = np.vstack(cloud + [np.array(single)])
    keep = ~shapely.contains_xy(blocked, pts[:, 0], pts[:, 1])
    pts = pts[keep & shapely.contains_xy(INNER, pts[:, 0], pts[:, 1])]
    size = RNG.uniform(0.7, 1.35, len(pts))
    out = []
    for (x, z), s in zip(pts, size):
        out += [int(x * 100), int(z * 100), int(s * 100)]
    print(f"trees: {len(pts)}")
    return out


def build_parking(osm, roads, buildings, paved):
    """Car park surfaces plus individually placed parked cars along the mapped aisles."""
    lots = []
    for g, t in osm.areas("amenity", {"parking"}):
        if t.get("building") or t.get("parking") in ("multi-storey", "underground"):
            continue
        if INNER.contains(g.centroid):
            lots.append(g)
    lot_union = unary_union(lots)
    lanes = [
        LineString([osm.xy[n] for n in s["n"]]) for s in roads
        if s["t"]["highway"] not in ("footway", "cycleway", "track") and near_campus(*osm.xy[s["n"][0]])
    ]
    aisles = [
        LineString([osm.xy[n] for n in s["n"]]) for s in roads
        if s["t"].get("service") == "parking_aisle" and near_campus(*osm.xy[s["n"][0]])
    ]
    keep_clear = unary_union([l.buffer(0.29, cap_style="flat") for l in lanes])
    near = [l for l in lots if near_campus(l.centroid.x, l.centroid.y)]
    allowed = unary_union(near).difference(unary_union([keep_clear, buildings.buffer(0.1)])).buffer(0)
    shapely.prepare(allowed)
    taken, cars = set(), []

    def place(x, z, ang, fill):
        c, s = math.cos(ang) * 0.17, math.sin(ang) * 0.17
        if not (shapely.contains_xy(allowed, x, z) and shapely.contains_xy(allowed, x + s, z + c)
                and shapely.contains_xy(allowed, x - s, z - c)):
            return
        cell = (round(x / 0.24), round(z / 0.24))
        if any((cell[0] + i, cell[1] + j) in taken for i in (-1, 0, 1) for j in (-1, 0, 1)):
            return
        if RNG.random() > fill:
            return
        taken.add(cell)
        cars.append((x, z, ang))

    served = []
    for ln in aisles:
        served.append(ln.buffer(0.95))
        n = int(ln.length / 0.255)
        for k in range(n):
            d = (k + 0.5) * 0.255
            p, q = ln.interpolate(d), ln.interpolate(min(ln.length, d + 0.05))
            L = math.dist((p.x, p.y), (q.x, q.y)) or 1
            ux, uz = (q.x - p.x) / L, (q.y - p.y) / L
            for side in (-1, 1):
                nx, nz = -uz * side, ux * side
                place(p.x + nx * 0.54, p.y + nz * 0.54, math.atan2(nx, nz), 0.84)

    # Lots without mapped aisles: fill with straight double rows along the longest edge
    done = unary_union(served) if served else Polygon()
    for lot in near:
        rest = lot.difference(done)
        if rest.area < 4 or rest.area < 0.35 * lot.area:
            continue
        cs = list(lot.exterior.coords)
        p, q = max(zip(cs, cs[1:]), key=lambda e: math.dist(*e))
        L = math.dist(p, q)
        ux, uz = (q[0] - p[0]) / L, (q[1] - p[1]) / L
        shapely.prepare(rest)
        R = max(lot.bounds[2] - lot.bounds[0], lot.bounds[3] - lot.bounds[1]) * 1.5
        cx, cz = lot.centroid.x, lot.centroid.y
        for row in np.arange(-R, R, 1.62):
            for off, face in ((0.0, 0), (0.5, math.pi)):
                for k in np.arange(-R, R, 0.255):
                    x, z = cx + ux * k - uz * (row + off), cz + uz * k + ux * (row + off)
                    if shapely.contains_xy(rest, x, z):
                        place(x, z, math.atan2(-uz, ux) + face, 0.72)
    out = []
    for x, z, a in cars:
        out += [int(round(x * 100)), int(round(z * 100)), int(round((a % (2 * math.pi)) * 100))]
    print(f"car parks: {len(lots)}, parked cars near the airport: {len(cars)}")
    return enc_area(lot_union.difference(paved), 0.04), out, lot_union


# ----------------------------------------------------------------------------------------
# Buildings
# ----------------------------------------------------------------------------------------
HOUSES = {"house", "detached", "semidetached_house", "terrace", "residential", "farm", "bungalow"}
SMALL = {"garage", "garages", "shed", "carport", "kiosk", "service", "hut", "container", "bunker"}


def num(v, default=None):
    try:
        return float(str(v).lower().replace("m", "").strip())
    except ValueError:
        return default


def is_campus(cx, cz, kind):
    if kind in HOUSES or kind in ("garage", "garages", "shed", "farm_auxiliary", "church"):
        return False
    if 24 < cx < 195 and -34 < cz < 72 and not (cx > 130 and cz > 62):
        return True                                       # terminal, hotels, cargo, Turnhouse
    return -62 < cx <= 24 and 22 < cz < 122               # fuel farm, fire station, Highland Centre


def build_buildings(osm):
    campus, generic, foot = [], [], []
    parts = []
    for r in osm.rels.values():
        t = r.get("tags", {})
        if "building" in t and t.get("aeroway") != "terminal":
            for p in polys(osm.rel_polygon(r)):
                parts.append((p, t, -r["id"]))
    for w in osm.ways.values():
        t = w.get("tags", {})
        if ("building" in t or "building:part" in t) and len(w["nodes"]) > 3 and w["nodes"][0] == w["nodes"][-1]:
            parts.append((make_valid(Polygon(osm.pts(w))), t, w["id"]))
        elif t.get("man_made") == "silo" and w["nodes"][0] == w["nodes"][-1]:
            parts.append((make_valid(Polygon(osm.pts(w))), {**t, "building": "storage_tank"}, w["id"]))
    for g, t, wid in parts:
        kind = t.get("building", "part")
        if t.get("man_made") == "silo":
            kind = "storage_tank"
        for p in polys(g):
            if p.area < 0.04 or not INNER.contains(p.centroid):
                continue
            cx, cz = p.centroid.x, p.centroid.y
            if "building:part" in t or is_campus(cx, cz, kind):
                if "building:part" in t and not is_campus(cx, cz, kind):
                    continue
                campus.append({
                    "id": wid, "kind": kind, "tags": t,
                    "rings": [[[round(x, 3), round(z, 3)] for x, z in list(r.coords)[:-1]]
                              for r in (p.exterior, *p.interiors)],
                })
                foot.append(p)
                continue
            if t.get("man_made") == "bridge" or kind == "bridge":
                continue
            foot.append(p)
            levels = num(t.get("building:levels"))
            h = num(t.get("height")) or (levels * 3.0 + 0.6 if levels else None)
            a = p.area * 100
            if h is None:
                h = (5.4 if kind in HOUSES else 2.7 if kind in SMALL else 11.0 if kind in ("apartments", "flats")
                     else 12.0 if kind in ("office", "commercial") and a > 700
                     else 9.0 if kind in ("industrial", "warehouse", "commercial", "school", "hangar") and a > 500
                     else 7.0 if kind in ("retail", "church") else 5.2 if a < 260 else 7.5)
            pitched = int((kind in HOUSES or (kind == "yes" and a < 260) or kind == "church") and a < 520 and a > 30)
            style = (0 if kind in HOUSES or pitched else 1 if kind in ("industrial", "warehouse", "hangar", "retail")
                     else 2 if kind in ("office", "commercial", "apartments", "flats") else 3)
            q = p.simplify(0.05)
            if not isinstance(q, Polygon) or q.is_empty:
                continue
            rec = {"p": flat(list(q.exterior.coords)[:-1]), "h": int(h * 10), "s": style}
            if pitched:
                mr = q.minimum_rotated_rectangle
                if q.area > 0.72 * mr.area:
                    rec["r"] = flat(list(mr.exterior.coords)[:-1])
            generic.append(rec)
    print(f"buildings: {len(campus)} campus parts, {len(generic)} generic")
    return campus, generic, unary_union([f.buffer(0) for f in foot])


# ----------------------------------------------------------------------------------------
def main():
    osm = Osm(OSM)
    airfield, paved, terminal = build_airfield(osm)
    campus, generic, footprints = build_buildings(osm)
    water = build_water(osm)
    roads = build_network(osm, "road")
    rails = build_network(osm, "rail")
    height = profile_bridges(osm, roads, rails, water)
    road_recs, airfield["apronLanes"] = encode_roads(osm, roads, height, paved)
    rail_recs, tram, train = encode_rails(osm, rails, height)
    lots, cars, lot_geom = build_parking(osm, roads, footprints, paved)
    land, land_geoms = build_landuse(osm, water, paved)

    road_block = unary_union([
        LineString([osm.xy[n] for n in s["n"]]).buffer(road_width(s["t"]) / 2 + 0.22, quad_segs=1)
        for s in roads if s["t"]["highway"] not in ("footway",)
    ] + [LineString([osm.xy[n] for n in s["n"]]).buffer(0.5, quad_segs=1) for s in rails])
    blocked = unary_union([road_block, footprints.buffer(0.25), paved.buffer(3.0), water, lot_geom.buffer(-0.3)])
    shapely.prepare(blocked)
    trees = build_trees(osm, land_geoms, blocked)

    hedges = []
    for w, _ in osm.tagged_ways("barrier", {"hedge"}):
        p = osm.pts(w)
        if len(p) > 1 and -230 < p[0][0] < 330 and -190 < p[0][1] < 220:
            hedges.append(flat(simplify_line(p, 0.05)))

    # Paved ground around the terminal, cargo area and fuel farm (service yards, forecourts)
    yard = unary_union([
        Polygon(c["rings"][0]).buffer(0.85) for c in campus
        if c["kind"] in ("part", "yes", "warehouse", "industrial", "fire_station", "storage_tank", "hangar",
                         "construction", "hotel", "roof", "commercial") and Polygon(c["rings"][0]).area > 0.1
    ])
    yard = closing(yard, 1.0).difference(paved).difference(water)

    platforms = []
    for w, t in osm.tagged_ways("railway", {"platform"}):
        p = osm.pts(w)
        g = Polygon(p) if w["nodes"][0] == w["nodes"][-1] and len(p) > 3 else LineString(p).buffer(0.16, cap_style="flat")
        platforms += enc_area(make_valid(g), 0.02)

    world = {
        "attribution": "Map data (c) OpenStreetMap contributors, ODbL 1.0",
        "roadClasses": [n for n, _ in ROAD_CLASSES],
        "roads": road_recs, "rails": rail_recs, "tramPaths": tram, "trainPaths": train,
        "platforms": platforms, "water": enc_area(water, 0.06, 0.05), "land": land,
        "yards": enc_area(yard, 0.04), "parking": lots, "parkedCars": cars,
        "trees": trees, "hedges": hedges, "buildings": generic,
    }
    for path, data in ((OUT_AIRFIELD, airfield), (OUT_WORLD, world), (OUT_CAMPUS, campus)):
        path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        print(f"{path.relative_to(ROOT)}: {path.stat().st_size / 1e6:.2f} MB")
    print("sizes:", {k: len(json.dumps(v)) // 1000 for k, v in world.items()})


if __name__ == "__main__":
    main()
