"""
Builds the 3D model of every building on the Edinburgh Airport campus (Blender 5.x).

    blender --background --python tools/build_airport_blender.py

Footprints and heights: tools/campus_buildings.json (OpenStreetMap, ODbL, extracted by
tools/build_world_data.py). Materials, roofs and details follow aerial imagery and photographs:
  * terminal: main concourse, check-in hall, west pier, east expansion with its roof plant,
    elevated south-east walkways, south-east pier and the pier extension under construction
  * control tower: 56.7 m, profile measured from a photograph
  * multi-storey car park with its two hollow ramp drums, plaza canopies, tram stop
  * hotels, fire station, fuel farm, cargo sheds, hangar and the Royal Highland Centre halls

Coordinates: input is [x, z] in game units (1 unit = 10 m, x = east, z = south). Blender uses
x = east, y = north, z = up; the glTF exporter turns that back into the game's axes 1:1.
Nothing may reach below ground level: the game draws the ground without a depth buffer.
"""

import json
import math
import random
from pathlib import Path

import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

ROOT = Path(__file__).resolve().parent.parent
GLB_OUT = ROOT / "assets" / "edinburgh_airport_buildings.glb"
BLEND_OUT = ROOT / "assets" / "edinburgh_airport.blend"
BUILDINGS = json.loads((ROOT / "tools" / "campus_buildings.json").read_text(encoding="utf-8"))
AIRFIELD = json.loads((ROOT / "assets" / "edi_airfield.json").read_text(encoding="utf-8"))

# name: (sRGB colour, roughness, metallic[, emission colour])
MATERIALS = {
    "Bronze": (0x6E5644, 0.42, 0.35),
    "BronzeDark": (0x4C3D33, 0.45, 0.35),
    "Pale": (0xD9DAD6, 0.5, 0.1),
    "Light": (0xC3C7C9, 0.48, 0.2),
    "Grey": (0x8D9296, 0.5, 0.2),
    "DarkGrey": (0x43484D, 0.5, 0.25),
    "Blue": (0x1F4E8C, 0.45, 0.1),
    "RoofLight": (0xB4B7B6, 0.55, 0.15),
    "RoofGrey": (0x8B9092, 0.55, 0.2),
    "RoofDark": (0x54575A, 0.75, 0.05),
    "RoofSlate": (0x5B6663, 0.55, 0.2),
    "RoofCream": (0xD8D3BE, 0.6, 0.05),
    "RoofWhite": (0xE9EBEC, 0.5, 0.05),
    "RoofBrown": (0x6B5548, 0.8, 0.0),
    "RoofRed": (0xA8483A, 0.65, 0.0),
    "White": (0xF4F6F7, 0.42, 0.05),
    "Plant": (0xC4C7C8, 0.55, 0.2),
    "PlantDark": (0x6A6F73, 0.6, 0.25),
    "Steel": (0x2C3136, 0.45, 0.5),
    "Concrete": (0xA5A49E, 0.85, 0.0),
    "Deck": (0x6D7073, 0.85, 0.0),
    "CarparkBand": (0xA9B6C2, 0.5, 0.15),
    "Void": (0x17191C, 0.9, 0.0),
    "Rubber": (0x17181A, 0.9, 0.0),
    "Brick": (0x8A5744, 0.85, 0.0),
    "Render": (0xCFC6B4, 0.8, 0.0),
    "SlabDark": (0x3E4247, 0.55, 0.15),
    "Rust": (0x9A5B34, 0.7, 0.2),
    "Crane": (0xE2A81F, 0.5, 0.1),
    "TowerSkin": (0xB3BABD, 0.36, 0.55),
    "TowerRib": (0x7E878C, 0.4, 0.55),
    "CarWhite": (0xE2E4E6, 0.35, 0.2),
    "CarGrey": (0x7E848A, 0.35, 0.3),
    "CarDark": (0x1E2125, 0.35, 0.3),
    "CarBlue": (0x24406B, 0.35, 0.3),
    "CarRed": (0x7E2023, 0.35, 0.2),
    # Watched by js/airport.js, which drives their glow at night
    "TerminalGlass": (0x1F3340, 0.14, 0.5, 0xFFD18A),
    "SkylightGlass": (0x4A6274, 0.14, 0.4, 0xFFE0AC),
    "TowerVCRGlass": (0x1E6A66, 0.1, 0.45, 0xFFD18A),
    "TowerLED": (0x8FA0C0, 0.3, 0.1, 0x7A4DFF),
    "SignGlow": (0xF8FAFF, 0.3, 0.0, 0xF4F6FF),
    "WarmInterior": (0xD9BF94, 0.7, 0.0, 0xFFD18A),
}


def linear(hex_colour):
    out = []
    for shift in (16, 8, 0):
        c = ((hex_colour >> shift) & 255) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, 1.0)


# --------------------------------------------------------------------------------------------
# Geometry: faces are collected per material and turned into one object each at the end
# --------------------------------------------------------------------------------------------
class Mesh:
    def __init__(self):
        self.verts, self.faces, self.smooth = [], [], []


MESHES = {}


def add(material, points, faces, smooth=False):
    """points: (x, z, height) in game axes; faces: index tuples, counter-clockwise seen from outside."""
    m = MESHES.setdefault(material, Mesh())
    base = len(m.verts)
    m.verts += [(x, -z, max(0.0, y)) for x, z, y in points]
    m.faces += [tuple(base + i for i in f) for f in faces]
    m.smooth += [smooth] * len(faces)


def area2(ring):
    return sum(ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1] for i in range(len(ring)))


def clean(ring):
    """Drop repeated points and orient so that walls built along the ring face outwards."""
    out = []
    for p in ring:
        if not out or math.dist(p, out[-1]) > 0.012:
            out.append((float(p[0]), float(p[1])))
    if len(out) > 1 and math.dist(out[0], out[-1]) <= 0.012:
        out.pop()
    # x east / z south: negative area is counter-clockwise when seen from above
    return out if area2(out) < 0 else out[::-1]


def edges(ring):
    """(a, b, length, outward normal) of every side."""
    for i, a in enumerate(ring):
        b = ring[(i + 1) % len(ring)]
        l = math.dist(a, b)
        if l > 1e-6:
            yield a, b, l, (-(b[1] - a[1]) / l, (b[0] - a[0]) / l)


def offset(ring, d):
    """Move every side outwards by d (inwards if negative)."""
    n, out = len(ring), []
    for i in range(n):
        a, p, b = ring[i - 1], ring[i], ring[(i + 1) % n]
        l0, l1 = math.dist(a, p) or 1, math.dist(p, b) or 1
        n0 = (-(p[1] - a[1]) / l0, (p[0] - a[0]) / l0)
        n1 = (-(b[1] - p[1]) / l1, (b[0] - p[0]) / l1)
        k = max(0.35, 1 + n0[0] * n1[0] + n0[1] * n1[1])
        out.append((p[0] + (n0[0] + n1[0]) * d / k, p[1] + (n0[1] + n1[1]) * d / k))
    return out


def quad(material, a, b, c, d):
    add(material, [a, b, c, d], [(0, 1, 2, 3)])


def wall(material, a, b, y0, y1):
    quad(material, (*a, y0), (*b, y0), (*b, y1), (*a, y1))


def walls(material, ring, y0, y1, inward=False):
    for a, b, _, _ in edges(ring):
        wall(material, b, a, y0, y1) if inward else wall(material, a, b, y0, y1)


def cap(material, rings, y, down=False):
    """Horizontal polygon with holes; y is a height or a function of (x, z)."""
    pts = [p for r in rings for p in r]
    h = y if callable(y) else lambda x, z: y
    tris = tessellate_polygon([[Vector((x, -z, 0)) for x, z in r] for r in rings])
    faces = []
    for t in tris:
        (ax, az), (bx, bz), (cx, cz) = (pts[i] for i in t)
        up = (bx - ax) * -(cz - az) + (bz - az) * (cx - ax) > 0
        faces.append(tuple(t) if up != down else tuple(reversed(t)))
    add(material, [(x, z, h(x, z)) for x, z in pts], faces)


def prism(ring, y0, y1, wall_mat, roof_mat, holes=(), parapet=0.0):
    """Extruded footprint; with a parapet the roof surface sits a little below the wall top."""
    walls(wall_mat, ring, y0, y1)
    if y0 > 0.02:
        cap(wall_mat, [ring, *holes], y0, down=True)
    if parapet:
        inner = offset(ring, -0.05)
        for i in range(len(ring)):
            j = (i + 1) % len(ring)
            quad(wall_mat, (*ring[i], y1), (*ring[j], y1), (*inner[j], y1), (*inner[i], y1))
        walls(wall_mat, inner, y1 - parapet, y1, inward=True)
        cap(roof_mat, [inner, *holes], y1 - parapet)
    else:
        cap(roof_mat, [ring, *holes], y1)


def box(material, x, z, y0, y1, length, width, angle=0.0, top=None):
    """Box with its length along `angle` (radians, x towards z)."""
    c, s = math.cos(angle), math.sin(angle)
    ring = [(x + u * c - v * s, z + u * s + v * c)
            for u, v in ((-length / 2, -width / 2), (length / 2, -width / 2), (length / 2, width / 2), (-length / 2, width / 2))]
    ring = clean(ring)
    prism(ring, y0, y1, material, top or material)


def beam(material, a, b, width, height=None):
    """Square bar between two (x, z, y) points."""
    d = Vector(b) - Vector(a)
    if d.length < 1e-6:
        return
    d.normalize()
    ref = Vector((0, 0, 1)) if abs(d.z) < 0.95 else Vector((1, 0, 0))
    side = d.cross(ref).normalized()
    up = side.cross(d)
    w, h = width / 2, (height or width) / 2
    pts = []
    for p in (Vector(a), Vector(b)):
        for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            pts.append(tuple(p + side * (su * w) + up * (sv * h)))
    add(material, pts, [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (0, 3, 2, 1), (4, 5, 6, 7)])


def circle(x, z, r, n, phase=0.0):
    return [(x + math.cos(-2 * math.pi * i / n + phase) * r, z + math.sin(-2 * math.pi * i / n + phase) * r) for i in range(n)]


def lathe(material, x, z, profile, n=48, smooth=True):
    """Surface of revolution through (radius, height) pairs, bottom to top."""
    pts, faces = [], []
    for r, y in profile:
        pts += [(px, pz, y) for px, pz in circle(x, z, r, n)]
    for k in range(len(profile) - 1):
        for i in range(n):
            j = (i + 1) % n
            faces.append((k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i))
    add(material, pts, faces, smooth)


def cylinder(material, x, z, y0, y1, r, n=12, top=None, r1=None):
    lathe(material, x, z, [(r, y0), (r1 or r, y1)], n)
    cap(top or material, [circle(x, z, r1 or r, n)], y1)


def inside(x, z, ring):
    hit = False
    for i in range(len(ring)):
        (x0, z0), (x1, z1) = ring[i - 1], ring[i]
        if (z0 > z) != (z1 > z) and x < (x1 - x0) * (z - z0) / (z1 - z0) + x0:
            hit = not hit
    return hit


def bounds(ring):
    xs, zs = [p[0] for p in ring], [p[1] for p in ring]
    return min(xs), max(xs), min(zs), max(zs)


def centroid(ring):
    a = sx = sz = 0.0
    for i in range(len(ring)):
        (x0, z0), (x1, z1) = ring[i - 1], ring[i]
        c = x0 * z1 - x1 * z0
        a += c
        sx += (x0 + x1) * c
        sz += (z0 + z1) * c
    return sx / (3 * a), sz / (3 * a)


def main_angle(ring):
    a, b, _, _ = max(edges(ring), key=lambda e: e[2])
    return math.atan2(b[1] - a[1], b[0] - a[0])


# --------------------------------------------------------------------------------------------
# Facades and roofs
# --------------------------------------------------------------------------------------------
def band(material, ring, y0, y1, out=0.012, min_len=0.5, margin=0.06, mullion=0.0, mullion_mat="Steel", facing=None):
    """Strip of glazing or cladding slightly in front of the walls, with optional mullions."""
    for a, b, l, n in edges(ring):
        if l < min_len or (facing and n[0] * facing[0] + n[1] * facing[1] < 0.35):
            continue
        t = ((b[0] - a[0]) / l, (b[1] - a[1]) / l)
        p = lambda s, o: (a[0] + t[0] * s + n[0] * o, a[1] + t[1] * s + n[1] * o)
        wall(material, p(margin, out), p(l - margin, out), y0, y1)
        if mullion:
            k = max(1, round((l - 2 * margin) / mullion))
            for i in range(k + 1):
                s = margin + (l - 2 * margin) * i / k
                wall(mullion_mat, p(s - 0.012, out + 0.012), p(s + 0.012, out + 0.012), y0, y1)


def windows(ring, floors, y0, floor_h, bay=0.36, w=0.17, h=0.15, material="TerminalGlass", min_len=0.6):
    """Regular grid of windows, as on hotels and offices."""
    for a, b, l, n in edges(ring):
        if l < min_len:
            continue
        t = ((b[0] - a[0]) / l, (b[1] - a[1]) / l)
        k = int((l - 0.1) / bay)
        for i in range(k):
            s = l / 2 + (i - (k - 1) / 2) * bay
            for f in range(floors):
                y = y0 + f * floor_h + floor_h * 0.3
                p = lambda q: (a[0] + t[0] * q + n[0] * 0.012, a[1] + t[1] * q + n[1] * 0.012)
                wall(material, p(s - w / 2), p(s + w / 2), y, y + h)


def plant(ring, y, seed, density=1.0, big=False, spacing=0.9):
    """Roof plant in rows parallel to the building: air handlers, ducts, condenser units."""
    rnd = random.Random(seed)
    ang = main_angle(ring)
    c, s = math.cos(ang), math.sin(ang)
    cx, cz = centroid(ring)
    x0, x1, z0, z1 = bounds(ring)
    reach = math.hypot(x1 - x0, z1 - z0) / 2
    safe = offset(ring, -0.28)
    steps = int(reach / spacing) + 1
    for i in range(-steps, steps + 1):
        for j in range(-steps, steps + 1):
            if rnd.random() > density * 0.62:
                continue
            u, v = i * spacing + rnd.uniform(-0.12, 0.12), j * spacing + rnd.uniform(-0.12, 0.12)
            x, z = cx + u * c - v * s, cz + u * s + v * c
            l = rnd.uniform(0.32, 0.78) * (1.25 if big else 1)
            w = rnd.uniform(0.2, 0.42) * (1.25 if big else 1)
            half = l / 2
            if not all(inside(x + du * c, z + du * s, safe) for du in (-half, 0, half)):
                continue
            h = rnd.uniform(0.09, 0.2) * (1.35 if big else 1)
            mat = "Plant" if rnd.random() < 0.72 else "PlantDark"
            box(mat, x, z, y, y + h, l, w, ang)
            if rnd.random() < 0.45:
                cylinder("PlantDark", x + c * l * 0.2, z + s * l * 0.2, y + h, y + h + 0.03, min(w, l) * 0.3, 10)
            if rnd.random() < 0.35:
                beam("PlantDark", (x, z, y + 0.05), (x + c * spacing * 0.95, z + s * spacing * 0.95, y + 0.05), 0.08)


def seams(ring, y, step, material, angle=None, height=0.012):
    """Standing seams across a metal roof."""
    ang = (main_angle(ring) if angle is None else angle) + math.pi / 2
    c, s = math.cos(ang), math.sin(ang)
    cx, cz = centroid(ring)
    proj = [-(x - cx) * s + (z - cz) * c for x, z in ring]
    k = math.ceil(min(proj) / step) * step
    h = y if callable(y) else lambda x, z: y
    while k < max(proj):
        hits = []
        for i in range(len(ring)):
            (x0, z0), (x1, z1) = ring[i - 1], ring[i]
            d0, d1 = -(x0 - cx) * s + (z0 - cz) * c - k, -(x1 - cx) * s + (z1 - cz) * c - k
            if (d0 < 0) != (d1 < 0):
                f = d0 / (d0 - d1)
                x, z = x0 + (x1 - x0) * f, z0 + (z1 - z0) * f
                hits.append(((x - cx) * c + (z - cz) * s, x, z))
        hits.sort()
        for (_, xa, za), (_, xb, zb) in zip(hits[::2], hits[1::2]):
            beam(material, (xa, za, h(xa, za) + height / 2), (xb, zb, h(xb, zb) + height / 2), 0.02, height)
        k += step


def pitched(ring, y, rise, wall_mat, roof_mat, skillion=False, angle=None, eave=0.0):
    """Gabled or single-pitch roof over a (nearly) rectangular footprint."""
    ang = main_angle(ring) if angle is None else angle
    c, s = math.cos(ang), math.sin(ang)
    proj = [-x * s + z * c for x, z in ring]
    lo, hi = min(proj), max(proj)
    mid, half = (lo + hi) / 2, (hi - lo) / 2

    def height(x, z):
        v = -x * s + z * c
        return y + rise * ((v - lo) / (hi - lo) if skillion else 1 - abs(v - mid) / half)

    ring2 = []
    for i, a in enumerate(ring):                      # split the sides that cross the ridge
        b = ring[(i + 1) % len(ring)]
        ring2.append(a)
        da, db = -a[0] * s + a[1] * c - mid, -b[0] * s + b[1] * c - mid
        if not skillion and da * db < 0 and min(abs(da), abs(db)) > 0.05:
            f = da / (da - db)
            ring2.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
    for i, a in enumerate(ring2):
        b = ring2[(i + 1) % len(ring2)]
        quad(wall_mat, (*a, y), (*b, y), (*b, height(*b)), (*a, height(*a)))
    if skillion:
        cap(roof_mat, [ring2], height)
    else:
        # one polygon per slope
        for side in (-1, 1):
            part = [p for p in ring2 if (-p[0] * s + p[1] * c - mid) * side > -1e-6]
            if len(part) > 2:
                cap(roof_mat, [clean(part)], height)
    return height


def hipped(ring, y, rise, run, roof_mat, top_mat=None):
    inner = offset(ring, -run)
    outer = offset(ring, 0.04)
    for i in range(len(ring)):
        j = (i + 1) % len(ring)
        quad(roof_mat, (*outer[i], y), (*outer[j], y), (*inner[j], y + rise), (*inner[i], y + rise))
    cap(top_mat or roof_mat, [inner], y + rise)


def vault(corners, y, rise, roof_mat, wall_mat, steps=14):
    """Barrel roof; corners a-b-c-d with a-b and d-c along the axis."""
    a, b, c, d = corners
    prof = [(t / steps, y + rise * math.sin(math.pi * t / steps) ** 0.8) for t in range(steps + 1)]
    mix = lambda p, q, t: (p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)
    pts, faces = [], []
    for t, h in prof:
        pts += [(*mix(a, d, t), h), (*mix(b, c, t), h)]
    for i in range(steps):
        faces.append((i * 2, i * 2 + 2, i * 2 + 3, i * 2 + 1))
    add(roof_mat, pts, faces, True)
    for p, q, flip in ((a, d, False), (b, c, True)):
        ring = [(*mix(p, q, t), h) for t, h in prof]
        add(wall_mat, ring, [tuple(range(len(ring))) if flip else tuple(reversed(range(len(ring))))])


# --------------------------------------------------------------------------------------------
# Control tower (56.7 m). Radii in units of 10 m, measured from a photograph
# --------------------------------------------------------------------------------------------
TOWER_PROFILE = [
    (1.18, 0.57), (1.05, 0.82), (0.90, 1.11), (0.73, 1.32), (0.58, 1.55), (0.485, 1.76), (0.415, 1.98),
    (0.39, 2.30), (0.38, 2.64), (0.385, 3.29), (0.405, 3.62), (0.44, 3.95), (0.505, 4.28), (0.59, 4.60),
    (0.68, 4.88), (0.775, 5.12),
]


def tower_radius(y):
    for (r0, y0), (r1, y1) in zip(TOWER_PROFILE, TOWER_PROFILE[1:]):
        if y <= y1:
            return r0 + (r1 - r0) * max(0.0, (y - y0) / (y1 - y0))
    return TOWER_PROFILE[-1][0]


def control_tower(x, z):
    n = 32
    cylinder("Concrete", x, z, 0, 0.13, 1.42, n)
    lathe("TerminalGlass", x, z, [(1.27, 0.13), (1.15, 0.47)], n)                 # raked glazing of the base
    for px, pz in circle(x, z, 1, 24):
        dx, dz = px - x, pz - z
        beam("Pale", (x + dx * 1.31, z + dz * 1.31, 0.13), (x + dx * 1.18, z + dz * 1.18, 0.48), 0.025, 0.05)
    lathe("TowerSkin", x, z, [(1.13, 0.47), (1.24, 0.47), (1.25, 0.52), (1.18, 0.57)], n, False)
    lathe("TowerSkin", x, z, TOWER_PROFILE, n)

    # Diagrid: two families of helical ribs, slightly proud of the skin
    y0, y1, steps, count = 0.6, 5.08, 20, 16
    for direction in (-1, 1):
        for k in range(count):
            prev = None
            for i in range(steps + 1):
                y = y0 + (y1 - y0) * i / steps
                a = 2 * math.pi * k / count + direction * 1.75 * i / steps
                r = tower_radius(y) + 0.004
                p = (x + math.cos(a) * r, z + math.sin(a) * r, y)
                if prev:
                    beam("TowerRib", prev, p, 0.016)
                prev = p

    # Triangular windows pierced in the flared skirt
    for row, (yb, h, half) in enumerate([(0.82, 0.2, 0.072), (1.08, 0.18, 0.07), (1.34, 0.15, 0.066)]):
        for k in range(count):
            a = 2 * math.pi * (k + 0.5 * (row % 2)) / count
            pts = []
            for da, y in ((half, yb), (-half, yb), (0, yb + h)):
                r = tower_radius(y) + 0.012
                pts.append((x + math.cos(a + da) * r, z + math.sin(a + da) * r, y))
            add("TerminalGlass", pts, [(0, 1, 2)])

    # Rim, recessed gallery and the visual control room with outward-leaning glass
    lathe("TowerSkin", x, z, [(0.775, 5.12), (0.79, 5.17), (0.72, 5.18), (0.72, 5.13)], n, False)
    lathe("TowerLED", x, z, [(0.745, 5.055), (0.79, 5.115)], n)
    cap("DarkGrey", [circle(x, z, 0.73, n)], 5.14)
    cylinder("DarkGrey", x, z, 5.14, 5.22, 0.49, 16)
    lathe("TowerVCRGlass", x, z, [(0.49, 5.2), (0.545, 5.5)], 16, False)
    for (ax, az), (bx, bz) in zip(circle(x, z, 0.495, 16), circle(x, z, 0.55, 16)):
        beam("Steel", (ax, az, 5.2), (bx, bz, 5.5), 0.014)
    lathe("DarkGrey", x, z, [(0.545, 5.5), (0.565, 5.51)], 24)
    lathe("White", x, z, [(0.565, 5.51), (0.57, 5.54), (0.5, 5.58)], 24, False)
    cap("White", [circle(x, z, 0.5, 24)], 5.58)
    for ox, oz, h in ((0.2, 0.12, 0.3), (-0.25, 0.1, 0.24), (0.02, -0.26, 0.36), (-0.1, 0.28, 0.2), (0.3, -0.12, 0.22)):
        beam("White", (x + ox, z + oz, 5.56), (x + ox, z + oz, 5.58 + h), 0.014)
    # Entrance canopy and ground-floor annexe
    box("DarkGrey", x + 1.35, z - 0.35, 0, 0.3, 0.7, 0.5, -0.25)

    anchor = bpy.data.objects.new("TowerRadarAnchor", None)
    anchor.location = (x, -z, 5.98)
    bpy.context.scene.collection.objects.link(anchor)


# --------------------------------------------------------------------------------------------
# Multi-storey car park
# --------------------------------------------------------------------------------------------
RAMPS = [(72.45, 28.3), (70.65, 31.8)]


def car(x, z, y, ang, rnd):
    mat = rnd.choice(["CarWhite", "CarWhite", "CarGrey", "CarGrey", "CarDark", "CarDark", "CarBlue", "CarRed"])
    box(mat, x, z, y + 0.025, y + 0.09, 0.43, 0.176, ang)
    c, s = math.cos(ang), math.sin(ang)
    box("Rubber", x - c * 0.03, z - s * 0.03, y + 0.09, y + 0.138, 0.25, 0.15, ang, mat)


def car_park(ring):
    decks, h = 5, 0.31
    top = decks * h
    holes = [circle(x, z, 0.5, 24)[::-1] for x, z in RAMPS]
    core = offset(ring, -0.35)
    walls("Void", core, 0, top - 0.05)
    for i in range(decks + 1):
        y = i * h
        if i:
            walls("Concrete", ring, y - 0.045, y)
            cap("Deck", [ring, *holes], y)
        if i:
            out, inn = offset(ring, 0.025), offset(ring, -0.005)
            walls("CarparkBand", out, y - 0.02, y + 0.1)
            walls("CarparkBand", inn, y, y + 0.1, inward=True)
            for k in range(len(out)):
                j = (k + 1) % len(out)
                quad("CarparkBand", (*out[k], y + 0.1), (*out[j], y + 0.1), (*inn[j], y + 0.1), (*inn[k], y + 0.1))
    for a, b, l, n in edges(ring):                    # columns behind the barriers
        for k in range(int(l / 0.75) + 1):
            f = k * 0.75 / l
            x, z = a[0] + (b[0] - a[0]) * f - n[0] * 0.06, a[1] + (b[1] - a[1]) * f - n[1] * 0.06
            beam("Pale", (x, z, 0), (x, z, top), 0.045)
    for x, z in RAMPS:                                # hollow drums of the helical ramps
        walls("CarparkBand", circle(x, z, 0.5, 24), 0, top + 0.1, inward=True)
        walls("Pale", circle(x, z, 0.53, 24), top, top + 0.1)
        cap("Void", [circle(x, z, 0.5, 24)], 0.02)

    # Parked cars on the open roof, in rows along the building
    rnd = random.Random(7)
    ang = main_angle(ring)
    c, s = math.cos(ang), math.sin(ang)
    cx, cz = centroid(ring)
    safe = offset(ring, -0.3)
    row = 0
    v = -6.0
    while v < 6.0:
        for side in (0, 0.5):
            u = -9.0
            while u < 9.0:
                x, z = cx + u * c - (v + side) * s, cz + u * s + (v + side) * c
                ok = all(inside(x + du * c - dv * s, z + du * s + dv * c, safe) for du in (-0.12, 0.12) for dv in (-0.24, 0.24))
                if ok and all(math.dist((x, z), r) > 1.35 for r in RAMPS):
                    m = 0.125                          # white bay line
                    p, q = (x + m * c + 0.24 * s, z + m * s - 0.24 * c), (x + m * c - 0.24 * s, z + m * s + 0.24 * c)
                    beam("White", (*p, top + 0.003), (*q, top + 0.003), 0.012, 0.006)
                    if rnd.random() < 0.42:
                        car(x, z, top, ang + math.pi / 2, rnd)
                u += 0.25
        v += 1.62
        row += 1

    # Glazed main stair tower with its banner, facing the terminal, and the smaller stair cores
    x, z = 59.05, 23.85
    box("TerminalGlass", x, z, 0, top + 0.42, 1.25, 1.0, ang, "RoofLight")
    for k in range(5):
        box("Pale", x, z, k * 0.42 + 0.3, k * 0.42 + 0.35, 1.28, 1.03, ang)
    box("Blue", x - 0.55 * c + 0.3 * s, z - 0.55 * s - 0.3 * c, 0.55, 1.75, 0.3, 0.5, ang)
    for sx, sz in ((65.2, 22.6), (68.9, 25.9), (62.4, 28.9)):
        box("Pale", sx, sz, top, top + 0.32, 0.62, 0.42, ang, "RoofLight")


# --------------------------------------------------------------------------------------------
# Terminal
# --------------------------------------------------------------------------------------------
LANDSIDE = (0.517, 0.856)        # towards the forecourt (south-east)
AIRSIDE = (-0.517, -0.856)


def metres(tags, key, default=0.0):
    try:
        return float(str(tags.get(key, default)).replace("m", "")) / 10
    except ValueError:
        return default / 10


def terminal_part(pid, ring, y0, y1, shape):
    """One surveyed part of the terminal, clad according to where it is."""
    if pid == "4044":      # main concourse: long light metal roof, white airside wall with a blue line
        prism(ring, y0, y1 + 0.03, "Light", "RoofLight", parapet=0.03)
        seams(ring, y1, 0.42, "RoofGrey")
        band("TerminalGlass", ring, 0.58, 0.83, mullion=0.36, facing=AIRSIDE)
        band("Blue", ring, 1.06, 1.12, facing=AIRSIDE)
    elif pid == "4032":    # raised spine with a clerestory
        prism(ring, 1.0, 1.72, "Grey", "RoofSlate")
        pitched(ring, 1.72, 0.32, "Grey", "RoofSlate", skillion=True)
        band("TerminalGlass", ring, 1.42, 1.66, mullion=0.4, facing=AIRSIDE)
    elif pid in ("4038", "5626"):   # upper departures level and east expansion: dark roof full of plant
        prism(ring, y0, y1, "Light", "RoofDark", parapet=0.1)
        band("TerminalGlass", ring, 0.75, 1.1, min_len=1.5, mullion=0.45)
        band("Bronze", ring, 1.32, 1.98, min_len=1.2, margin=0.0, facing=LANDSIDE)
        if pid == "4038":
            plant(ring, y1 - 0.1, 38, 1.45, big=True, spacing=0.78)
    elif pid == "4035":    # check-in hall: metal roof with rooflights, bronze front over a glazed entrance
        walls("Bronze", ring, 0, 1.18)
        h = pitched(ring, 1.18, 0.22, "Bronze", "RoofGrey")
        seams(ring, h, 0.3, "RoofLight")
        band("TerminalGlass", ring, 0.05, 0.5, min_len=0.3, margin=0.02, mullion=0.24, facing=LANDSIDE)
        band("Pale", ring, 0.52, 0.72, min_len=0.3, margin=0.0, out=0.03, facing=LANDSIDE)
        for u in range(4):
            x, z = 61.6 + u * 0.92, 17.75 + u * 0.53
            box("SkylightGlass", x, z, h(x, z), h(x, z) + 0.05, 0.42, 0.2, 0.523)
            x, z = 63.6 + u * 0.92, 15.75 + u * 0.53
            if inside(x, z, ring):
                box("SkylightGlass", x, z, h(x, z), h(x, z) + 0.05, 0.42, 0.2, 0.523)
    elif pid == "4029":    # international arrivals hall: cream gabled shed
        walls("Light", ring, 0, 0.72)
        seams(ring, pitched(ring, 0.72, 0.2, "Light", "RoofCream"), 0.35, "RoofWhite")
        band("TerminalGlass", ring, 0.3, 0.5, mullion=0.36, facing=AIRSIDE)
    elif pid == "4033":    # west pier and arrivals level: bronze over pale cladding, dark roof
        prism(ring, y0, y1, "Bronze", "RoofDark", parapet=0.08)
        band("Pale", ring, 0.38, 0.62, margin=0.0, out=0.02)
        band("TerminalGlass", ring, 0.06, 0.34, mullion=0.4)
        band("TerminalGlass", ring, 0.74, 0.98, mullion=0.4)
        # the metal roof of the main concourse continues up to the clerestory
        roof = clean([(43.9, 18.12), (55.3, 11.32), (55.66, 11.92), (60.72, 8.86), (61.95, 10.2), (54.6, 14.57), (46.2, 19.58)])
        prism(roof, y1 - 0.02, y1 + 0.012, "Light", "RoofLight")
        seams(roof, y1 + 0.012, 0.42, "RoofGrey")
        for z in (22.6, 24.0, 25.3, 26.6, 28.4, 30.2, 32.0, 33.6, 35.4, 37.0):  # row of plant rooms along the pier
            box("PlantDark", 44.4, z, y1 - 0.08, y1 + 0.2, 0.95, 0.92, math.pi / 2, "RoofDark")
            box("Plant", 44.4 + (0.18 if int(z) % 2 else -0.2), z, y1 + 0.2, y1 + 0.3, 0.35, 0.3)
    elif pid in ("4041", "4043", "4040"):   # landside front of the terminal building
        prism(ring, y0, y1, "Bronze", "RoofGrey", parapet=0.06)
        band("Pale", ring, max(y0, 0.5), max(y0, 0.5) + 0.22, margin=0.0, out=0.03, facing=LANDSIDE)
        if y0 < 0.1:
            band("TerminalGlass", ring, 0.05, 0.48, mullion=0.3, facing=LANDSIDE)
    elif pid == "4034":
        prism(ring, y0, y1, "Grey", "RoofDark", parapet=0.06)
        plant(ring, y1 - 0.06, 34, 1.3, spacing=0.7)
    elif pid == "1126":    # elevated link to the south-east pier
        prism(ring, y0, y1, "DarkGrey", "RoofLight", parapet=0.04)
        band("TerminalGlass", ring, y0 + 0.28, y0 + 0.62, mullion=0.36)
        stilts(ring, y0)
    elif pid == "1125":    # south-east pier
        prism(ring, y0, y1, "DarkGrey", "RoofLight", parapet=0.04)
        band("TerminalGlass", ring, 0.62, 0.98, mullion=0.36)
        band("TerminalGlass", ring, 0.08, 0.36, mullion=0.5)
        band("Pale", ring, 0.42, 0.5, margin=0.0)
        for k in range(7):                              # rooflights along the ridge
            x, z = 82.7 + k * 1.33, 21.1 + k * 0.74
            box("SkylightGlass", x, z, y1 - 0.04, y1 + 0.02, 0.3, 0.16, 0.508)
        seams(ring, y1 - 0.04, 0.5, "RoofGrey")
    elif y0 >= 0.4:        # other elevated walkways
        prism(ring, y0, y1, "DarkGrey", "RoofDark")
        band("TerminalGlass", ring, y0 + 0.12, min(y1 - 0.08, y0 + 0.32), mullion=0.4)
        stilts(ring, y0)
    elif pid in ("6804", "6807", "6809"):   # stair and lift nodes of the east stands
        prism(ring, y0, y1, "DarkGrey", "RoofDark", parapet=0.06)
        band("TerminalGlass", ring, 0.7, 1.05, mullion=0.35)
    elif pid == "4036":
        prism(ring, y0, y1, "Pale", "RoofWhite", parapet=0.05)
        plant(ring, y1 - 0.05, 36, 0.9)
    elif y1 >= 0.7:        # gate rooms and stair cores along the piers
        prism(ring, y0, y1, "Light" if y1 < 1.4 else "Grey", "RoofGrey", parapet=0.04)
        band("TerminalGlass", ring, max(y0, 0.0) + 0.45, max(y0, 0.0) + 0.68, mullion=0.35)
    else:                  # single-storey lean-tos and canopies
        prism(ring, y0, y1, "Grey", "RoofGrey")
    if shape == "" and pid == "4039":
        plant(ring, y1, 39, 0.8)


def stilts(ring, y):
    """Columns below elevated buildings, along the longest sides."""
    for a, b, l, n in edges(offset(ring, -0.08)):
        if l < 1.2:
            continue
        for k in range(int(l / 1.25) + 1):
            f = (0.12 + k * 1.25) / l
            if f < 1:
                cylinder("Concrete", a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, 0, y, 0.045, 8)


def sign(text, x, z, y, size, facing):
    """Upright lettering that reads from the side given by `facing` (x, z)."""
    curve = bpy.data.curves.new("Sign", "FONT")
    curve.body, curve.size, curve.extrude, curve.resolution_u = text, size, 0.012, 3
    curve.align_x = "CENTER"
    obj = bpy.data.objects.new("Sign", curve)
    bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    # text plane: local x runs to the reader's right, local y is up, local z points at the reader
    fx, fz = facing
    rx, rz = fz, -fx
    pts = [(x + rx * v.co.x + fx * v.co.z, z + rz * v.co.x + fz * v.co.z, y + v.co.y) for v in mesh.vertices]
    add("SignGlow", pts, [tuple(p.vertices) for p in mesh.polygons])
    bpy.data.objects.remove(obj)


def jet_bridge(anchor, door):
    """Rotunda at the terminal, two telescopic tunnels, cab and drive column."""
    ax, az = anchor
    dx, dz = door[0] - ax, door[1] - az
    l = math.hypot(dx, dz)
    ang = math.atan2(dz, dx)
    at = lambda f, y: (ax + dx * f, az + dz * f, y)
    cylinder("Concrete", ax, az, 0, 0.42, 0.1, 10)
    cylinder("White", ax, az, 0.4, 0.78, 0.25, 14, "RoofLight")
    y0, y1 = 0.6, 0.53
    beam("White", at(0.05, y0), at(0.62, y0 - 0.045), 0.3, 0.3)
    beam("Light", at(0.45, y0 - 0.03), at(0.92, y1), 0.36, 0.34)
    beam("TerminalGlass", at(0.1, y0 + 0.02), at(0.44, y0), 0.306, 0.12)
    beam("TerminalGlass", at(0.5, y0 - 0.02), at(0.88, y1 + 0.01), 0.366, 0.12)
    x, z, _ = at(1.0, 0)
    box("White", x, z, 0.34, 0.74, 0.34, 0.42, ang, "RoofLight")
    box("Rubber", x + math.cos(ang) * 0.18, z + math.sin(ang) * 0.18, 0.36, 0.72, 0.08, 0.4, ang)
    bx, bz, _ = at(max(0.55, 1 - 0.75 / l), 0)
    sx, sz = -math.sin(ang), math.cos(ang)
    for k in (-1, 1):
        beam("Steel", (bx + sx * 0.17 * k, bz + sz * 0.17 * k, 0.08), (bx + sx * 0.17 * k, bz + sz * 0.17 * k, 0.5), 0.05)
        beam("Rubber", (bx + sx * 0.1 * k, bz + sz * 0.1 * k, 0.08), (bx + sx * 0.24 * k, bz + sz * 0.24 * k, 0.08), 0.15)
    beam("Steel", (bx - sx * 0.2, bz - sz * 0.2, 0.3), (bx + sx * 0.2, bz + sz * 0.2, 0.3), 0.05)


# stand -> root of its bridge at the building; None: bridge parked beside the gate room
BRIDGES = {
    "1": (42.35, 36.4), "2": (41.95, 30.7), "3": (41.9, 26.0), "4": (41.65, 22.3), "6": (42.25, 17.35),
    "11": (61.5, 6.95), "12": (65.2, 4.35), "15": (71.75, 0.9), "16A": (75.9, 8.6), "19": (79.9, 15.8),
}
PARKED_BRIDGES = [((45.75, 14.75), 2.35), ((49.25, 12.9), 2.0), ((53.1, 10.6), 2.35), ((57.6, 7.9), 2.0)]


def jet_bridges():
    for s in AIRFIELD["stands"]:
        root = BRIDGES.get(s["id"])
        if not root:
            continue
        nose = (s["p"][-2] / 100, s["p"][-1] / 100)
        h = math.radians(s["hdg"])
        d = (math.sin(h), -math.cos(h))
        left = (d[1], -d[0])                            # the boarding side of an aircraft
        jet_bridge(root, (nose[0] - d[0] * 0.55 + left[0] * 0.5, nose[1] - d[1] * 0.55 + left[1] * 0.5))
    for (x, z), length in PARKED_BRIDGES:
        a = math.atan2(AIRSIDE[1], AIRSIDE[0]) - 0.55
        jet_bridge((x, z), (x + math.cos(a) * length, z + math.sin(a) * length))


def pier_extension(ring):
    """South-east pier extension, on site until 2027: steel frame, first bays clad, tower crane."""
    a, b, l, n = max(edges(ring), key=lambda e: e[2])
    t = ((b[0] - a[0]) / l, (b[1] - a[1]) / l)
    inward = (-n[0], -n[1])
    if math.dist(b, (91.5, 26)) < math.dist(a, (91.5, 26)):   # start at the finished pier
        a, t = b, (-t[0], -t[1])
    depth = max((p[0] - a[0]) * inward[0] + (p[1] - a[1]) * inward[1] for p in ring)
    at = lambda u, v, y: (a[0] + t[0] * u + inward[0] * v, a[1] + t[1] * u + inward[1] * v, y)
    cap("Concrete", [ring], 0.03)
    bays, rows = 10, 4
    levels = (0.45, 0.88, 1.28)
    for i in range(bays + 1):
        u = 0.1 + (l - 0.2) * i / bays
        height = levels[-1] if i < 8 else levels[1] if i < 10 else levels[0]
        for j in range(rows):
            v = 0.1 + (depth - 0.2) * j / (rows - 1)
            beam("Rust", at(u, v, 0.03), at(u, v, height), 0.05)
        for y in levels:
            if y > height:
                continue
            beam("Rust", at(u, 0.1, y), at(u, depth - 0.1, y), 0.04, 0.06)
            if i:
                for j in range(rows):
                    v = 0.1 + (depth - 0.2) * j / (rows - 1)
                    beam("Rust", at(u - (l - 0.2) / bays, v, y), at(u, v, y), 0.035, 0.05)
    for y, k in ((0.45, 8), (0.88, 6), (1.29, 4)):       # floor decks and roof poured so far
        u = 0.1 + (l - 0.2) * k / bays
        r = clean([at(0.1, 0.1, 0)[:2], at(u, 0.1, 0)[:2], at(u, depth - 0.1, 0)[:2], at(0.1, depth - 0.1, 0)[:2]])
        prism(r, y, y + 0.04, "Concrete", "RoofLight" if y > 1 else "Concrete")
    u = 0.1 + (l - 0.2) * 0.3
    for v in (0.06, depth - 0.06):                       # cladding on the first bays
        p, q = at(0.05, v, 0), at(u, v, 0)
        beam("DarkGrey", (p[0], p[1], 0.7), (q[0], q[1], 0.7), 0.03, 1.24)
        beam("TerminalGlass", (p[0], p[1], 0.76), (q[0], q[1], 0.76), 0.045, 0.3)
    for e0, e1, el, en in edges(offset(ring, 0.5)):      # site hoarding
        wall("White", e0, e1, 0, 0.2)
        wall("White", e1, e0, 0, 0.2)
    x, z, _ = at(l * 0.62, depth + 0.9, 0)               # tower crane
    beam("Concrete", (x, z, 0), (x, z, 0.12), 0.5)
    for ox, oz in ((-0.07, -0.07), (0.07, -0.07), (0.07, 0.07), (-0.07, 0.07)):
        beam("Crane", (x + ox, z + oz, 0.1), (x + ox, z + oz, 4.0), 0.022)
    for k in range(24):
        y = 0.12 + k * 0.16
        s = 1 if k % 2 else -1
        for o in (-0.07, 0.07):
            beam("Crane", (x - 0.07 * s, z + o, y), (x + 0.07 * s, z + o, y + 0.16), 0.012)
            beam("Crane", (x + o, z - 0.07 * s, y), (x + o, z + 0.07 * s, y + 0.16), 0.012)
    jib = (-0.62, -0.78)
    tip, tail = (x + jib[0] * 3.6, z + jib[1] * 3.6), (x - jib[0] * 1.2, z - jib[1] * 1.2)
    beam("Crane", (*tail, 4.05), (*tip, 4.05), 0.09, 0.05)
    beam("Crane", (x, z, 4.0), (x, z, 4.6), 0.07)
    beam("Steel", (x, z, 4.58), (x + jib[0] * 2.6, z + jib[1] * 2.6, 4.07), 0.012)
    beam("Steel", (x, z, 4.58), (*tail, 4.07), 0.012)
    box("Concrete", *tail, 3.8, 4.03, 0.4, 0.2, math.atan2(jib[1], jib[0]))
    box("White", x + 0.12, z + 0.1, 3.86, 4.04, 0.16, 0.14)
    hook = (x + jib[0] * 2.4, z + jib[1] * 2.4)
    beam("Steel", (*hook, 4.03), (*hook, 1.9), 0.01)


# --------------------------------------------------------------------------------------------
# Everything else on the campus
# --------------------------------------------------------------------------------------------
def canopy(ring, y, seed):
    """White forecourt canopy: thin deck with a shallow fold, on slim columns."""
    prism(ring, y - 0.1, y, "White", "White")
    inner = offset(ring, -0.12)
    if area2(inner) < 0:
        walls("White", inner, y, y + 0.03)
        cap("White", [inner], y + 0.03)
    pts = offset(ring, -0.22)
    last = None
    for p in pts:
        if last is None or math.dist(p, last) > 1.0:
            beam("Light", (*p, 0), (*p, y - 0.08), 0.05)
            last = p


def hotel(name, ring):
    if "Hampton" in name:
        h = 2.1
        prism(ring, 0, h, "SlabDark", "RoofDark", parapet=0.08)
        band("Pale", ring, 0.0, 0.34, margin=0.0, min_len=0.4)
        band("TerminalGlass", ring, 0.06, 0.28, out=0.02, mullion=0.35)
        windows(ring, 6, 0.38, 0.28, bay=0.34, w=0.13, h=0.17)
        plant(ring, h - 0.08, 131, 1.5, spacing=0.75)
        a, b, _, n = max(edges(ring), key=lambda e: e[3][1] * -1 * e[2])   # north front, towards the tower
        sign("Hampton", (a[0] + b[0]) / 2 + 3.2, (a[1] + b[1]) / 2 + n[1] * 0.02, h - 0.26, 0.24, n)
    elif "Moxy" in name:
        h = 1.75
        prism(ring, 0, h, "Pale", "RoofLight", parapet=0.08)
        band("SlabDark", ring, 0.0, 0.36, margin=0.0, min_len=0.4)
        band("TerminalGlass", ring, 0.06, 0.3, out=0.02, mullion=0.35)
        windows(ring, 4, 0.4, 0.32, bay=0.34, w=0.15, h=0.19)
        plant(ring, h - 0.08, 7308, 0.9, spacing=0.95)
        a, b, _, n = max(edges(ring), key=lambda e: e[3][0] * e[2])        # east front, towards the roundabout
        sign("MOXY", (a[0] + b[0]) / 2 + n[0] * 0.02, (a[1] + b[1]) / 2 + n[1] * 0.02, h - 0.34, 0.3, n)
    elif "DoubleTree" in name:
        prism(ring, 0, 0.92, "Render", "RoofBrown")
        windows(ring, 3, 0.0, 0.3, bay=0.36, w=0.15, h=0.14)
        hipped(ring, 0.92, 0.36, 0.42, "RoofBrown")
    else:                                               # Holiday Inn Express
        prism(ring, 0, 0.66, "Render", "RoofSlate")
        windows(ring, 2, 0.02, 0.31, bay=0.34, w=0.15, h=0.14)
        hipped(ring, 0.66, 0.26, 0.34, "RoofSlate")


def shed(ring, h, wall_mat, roof_mat, doors=0, skylights=True, rise=0.12):
    """Portal-frame building: shallow gable, profiled cladding, roller doors on the long side."""
    walls(wall_mat, ring, 0, h)
    big = -area2(ring) / 2 > 3
    rectangular = len(ring) <= 5
    height = pitched(ring, h, rise, wall_mat, roof_mat) if rectangular else None
    if not rectangular:
        cap(roof_mat, [ring], h)
        seams(ring, h, 0.4, "RoofGrey")
    ang = main_angle(ring)
    c, s = math.cos(ang), math.sin(ang)
    if skylights and big:
        x0, x1, z0, z1 = bounds(ring)
        reach = math.hypot(x1 - x0, z1 - z0) / 2
        cx, cz = centroid(ring)
        safe = offset(ring, -0.35)
        for v in (-1.1, 1.1):
            u = -reach
            while u < reach:
                x, z = cx + u * c - v * s, cz + u * s + v * c
                if inside(x, z, safe):
                    y = height(x, z) if height else h
                    box("SkylightGlass", x, z, y - 0.02, y + 0.02, 0.14, 0.5, ang)
                u += 0.8
    if doors:
        a, b, l, n = max(edges(ring), key=lambda e: e[2])
        t = ((b[0] - a[0]) / l, (b[1] - a[1]) / l)
        k = min(doors, int(l / 0.8))
        for i in range(k):
            u = l * (i + 0.5) / k
            p = lambda q: (a[0] + t[0] * q + n[0] * 0.012, a[1] + t[1] * q + n[1] * 0.012)
            wall("DarkGrey", p(u - 0.22), p(u + 0.22), 0, 0.45)


def highland_hall(ring):
    """Royal Highland Centre, Highland Hall: cream barrel vault with glazed eastern annexe."""
    main = [(-12.1, 76.3), (1.0, 70.6), (3.9, 75.9), (-9.7, 82.1)]
    prism(ring, 0, 0.8, "Grey", "RoofGrey")
    r = clean(main)
    walls("Render", r, 0.8, 0.86)
    vault(main, 0.84, 0.55, "RoofCream", "Render")
    band("TerminalGlass", ring, 0.1, 0.5, min_len=3, mullion=0.5)
    annexe = clean([(1.4, 70.8), (6.0, 69.2), (8.2, 74.2), (4.2, 75.9)])
    pitched(annexe, 0.8, 0.18, "Grey", "SkylightGlass", angle=math.atan2(-1.6, 4.6))


def campus_building(b, ring):
    tags, kind, pid = b["tags"], b["kind"], str(b["id"])
    name = tags.get("name", "")
    size = -area2(ring) / 2 * 100                        # m2
    levels = float(tags.get("building:levels", 0) or 0)
    seed = abs(b["id"]) % 9973
    rnd = random.Random(seed)
    if kind == "storage_tank":
        x, z = centroid(ring)
        r = math.sqrt(size / 100 / math.pi)
        h = max(0.55, min(1.2, r * 2.1))
        cylinder("White", x, z, 0, h, r, 24, "RoofWhite")
        cylinder("White", x, z, h, h + 0.05, r * 0.7, 24, "RoofWhite", r * 0.15)
        beam("Steel", (x + r, z, 0), (x + r, z, h + 0.1), 0.04)
    elif kind in ("roof", "carport"):
        y = metres(tags, "height", 5.0 if size > 300 else 3.2)
        canopy(ring, y, seed)
    elif kind == "hotel" or "Hilton" in name:
        hotel(name, ring)
    elif name == "Airport Short Stay":
        car_park(ring)
    elif pid == "36983905":
        highland_hall(ring)
    elif name == "Lowland Hall":
        shed(ring, 1.05, "DarkGrey", "RoofWhite", 6)
        band("TerminalGlass", ring, 0.08, 0.42, min_len=4, mullion=0.5)
    elif kind == "fire_station":
        prism(ring, 0, 0.72, "Pale", "RoofGrey", parapet=0.05)
        a, bb, l, n = max(edges(ring), key=lambda e: e[2] * (1 if e[3][1] < 0 else 0.1))   # appliance bays face the runway
        t = ((bb[0] - a[0]) / l, (bb[1] - a[1]) / l)
        for i in range(6):
            u = 0.5 + i * 0.62
            p = lambda q: (a[0] + t[0] * q + n[0] * 0.012, a[1] + t[1] * q + n[1] * 0.012)
            wall("RoofRed", p(u - 0.23), p(u + 0.23), 0, 0.5)
        band("RoofRed", ring, 0.6, 0.68, margin=0.0)
        x, z = centroid(ring)
        box("Pale", x + 1.6, z - 0.9, 0.6, 1.25, 0.6, 0.6, main_angle(ring), "RoofGrey")   # watch room
        box("TerminalGlass", x + 1.6, z - 0.9, 0.98, 1.16, 0.62, 0.62, main_angle(ring))
    elif kind == "hangar":
        shed(ring, 1.15, "Light", "RoofGrey", 0, rise=0.22)
        a, bb, l, n = max(edges(ring), key=lambda e: e[2] * (1 if e[3][1] < 0 else 0.1))
        band("PlantDark", [a, bb], 0, 0.95, min_len=2, margin=0.4, mullion=0.6) if l > 2 else None
    elif name == "Car Rental Centre":
        prism(ring, 0, 0.62, "Pale", "RoofLight", parapet=0.05)
        band("TerminalGlass", ring, 0.06, 0.42, mullion=0.3)
        plant(ring, 0.57, seed, 0.7)
    elif name in ("Capital House",) or tags.get("amenity") == "police":
        h = 1.0 if size < 500 else 0.72
        prism(ring, 0, h, "Brick", "RoofDark", parapet=0.05)
        windows(ring, 3 if size < 500 else 2, 0.03, 0.31, bay=0.32, w=0.18, h=0.14)
        plant(ring, h - 0.05, seed, 0.6)
    elif kind in ("warehouse", "industrial", "commercial") or name in ("Turnhouse Centre", "Consolidation Centre") or size > 1300:
        light = b["at"][0] > 90                          # the eastern sheds have white roofs
        shed(ring, 0.85 if size > 900 else 0.62, "Light" if light else "Grey", "RoofWhite" if light else "RoofGrey", 6)
    elif size > 260:
        h = (levels * 3.4 / 10) or rnd.choice([0.45, 0.55, 0.65])
        if len(ring) <= 5 and rnd.random() < 0.6:
            shed(ring, h, rnd.choice(["Light", "Grey", "Pale"]), rnd.choice(["RoofGrey", "RoofLight", "RoofWhite"]), 2, False)
        else:
            prism(ring, 0, h, rnd.choice(["Light", "Render", "Pale"]), "RoofGrey", parapet=0.04)
            windows(ring, max(1, round(h / 0.32)), 0.03, 0.3, bay=0.4, w=0.2, h=0.13)
            plant(ring, h - 0.04, seed, 0.4)
    else:                                                 # cabins, sub-stations, kiosks
        h = metres(tags, "height", 0) or rnd.choice([0.28, 0.32, 0.38])
        prism(ring, 0, h, rnd.choice(["Light", "Pale", "Grey", "Pale"]), rnd.choice(["RoofGrey", "RoofLight"]))
        if size > 50:
            band("TerminalGlass", ring, 0.12, 0.24, min_len=0.7, margin=0.15)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0

    for b in BUILDINGS:
        ring = clean(b["rings"][0])
        if len(ring) < 3:
            continue
        b["at"] = centroid(ring)
        tags, short = b["tags"], str(b["id"])[-4:]
        if tags.get("aeroway") == "tower":
            control_tower(*b["at"])
        elif b["kind"] == "part":
            y0, y1 = metres(tags, "min_height"), metres(tags, "height", 5)
            terminal_part(short, ring, y0, max(y1, y0 + 0.12), tags.get("roof:shape", ""))
        elif b["kind"] == "construction":
            pier_extension(ring)
        elif tags.get("height") == "3" and short in ("2685", "5628"):
            canopy(ring, 0.32, 1)                         # covered walkways to the car park and tram
        elif short == "1519" or tags.get("bridge") or (tags.get("min_height") and b["kind"] != "roof"):
            y0, y1 = metres(tags, "min_height", 4.5), metres(tags, "height", 8)
            prism(ring, y0, min(y1, y0 + 0.45), "DarkGrey", "RoofDark")
            band("TerminalGlass", ring, y0 + 0.1, y0 + 0.34, mullion=0.3)
        else:
            campus_building(b, ring)

    # Cream storage shed south of the GA apron: visible on the imagery, not yet in OpenStreetMap
    shed(clean([(135.2, 61.8), (141.3, 57.7), (143.8, 61.2), (137.3, 65.4)]), 0.8, "Render", "RoofCream", 4)

    jet_bridges()
    a, b = (53.059, 18.957), (63.576, 12.694)             # landside front of the terminal building
    n = LANDSIDE
    sign("Edinburgh Airport", a[0] + (b[0] - a[0]) * 0.33 + n[0] * 0.03, a[1] + (b[1] - a[1]) * 0.33 + n[1] * 0.03, 1.56, 0.42, n)

    triangles = 0
    for name, m in MESHES.items():
        spec = MATERIALS[name]
        mat = bpy.data.materials.new(f"Mat_{name}")
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes["Principled BSDF"]
        bsdf.inputs["Base Color"].default_value = linear(spec[0])
        bsdf.inputs["Roughness"].default_value = spec[1]
        bsdf.inputs["Metallic"].default_value = spec[2]
        mat.diffuse_color = linear(spec[0])
        mat.use_backface_culling = True
        if len(spec) > 3:
            bsdf.inputs["Emission Color"].default_value = linear(spec[3])
            bsdf.inputs["Emission Strength"].default_value = 0.1
        mesh = bpy.data.meshes.new(f"EDI_{name}")
        mesh.from_pydata(m.verts, [], m.faces)
        mesh.polygons.foreach_set("use_smooth", m.smooth)
        mesh.materials.append(mat)
        mesh.update()
        bpy.context.scene.collection.objects.link(bpy.data.objects.new(f"EDI_{name}", mesh))
        triangles += sum(len(f) - 2 for f in m.faces)

    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_OUT))
    bpy.ops.export_scene.gltf(filepath=str(GLB_OUT), export_format="GLB", export_yup=True, export_texcoords=False)
    print(f"BUILT {len(BUILDINGS)} buildings, {triangles:,} triangles, {GLB_OUT.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
