import * as THREE from "three";
import { MeshBuilder, along, decode, groundMesh, hash, lengths, rgb, ribbonEdges } from "./meshbuilder.js";
import { furrowTexture, grassTexture } from "./paint.js";

/**
 * Everything around the airfield, drawn from assets/edi_world.json: land use, water, roads with
 * bridges, railways, car parks, trees and the surrounding buildings.
 */

const WHITE = rgb(0xdce3ea);

const FIELD_TONES = [0xd9c866, 0x8fb85f, 0x4f8f63, 0xc4c26a, 0x6da663, 0xb39a63, 0x3f7f5d, 0xe0d27c, 0x7fae5c, 0x5b9a68, 0xa9bd5f]
  .map(rgb);
const LAND_TONES = {
  meadow: [0x86ac68, 0x79a366], grass: [0x74a066, 0x7faa68, 0x6b9762], scrub: [0x548566], wood: [0x2f6658, 0x35705c],
  urban: [0x8fa088], works: [0x9aa0a4], dirt: [0xb9a27a],
};

const mat = (o) => new THREE.MeshLambertMaterial(o);

/** Land use, mown airfield grass and water. */
export function buildLandscape(data, parent) {
  const land = data.land;
  const base = new MeshBuilder();
  base.quad([-1500, 0, -1500], [1500, 0, -1500], [1500, 0, 1500], [-1500, 0, 1500], rgb(0x7ba564));
  parent.add(groundMesh(base.geometry({ worldUv: 30 }), mat({ vertexColors: true, map: grassTexture() })));

  // Furrows follow the longest side of each field
  const fields = new MeshBuilder(), edges = new MeshBuilder();
  land.field.forEach((p, i) => {
    const rings = p.map(decode);
    let best = 0, yaw = 0;
    rings[0].forEach(([x, z], k) => {
      const [x1, z1] = rings[0][(k + 1) % rings[0].length], l = Math.hypot(x1 - x, z1 - z);
      if (l > best) { best = l; yaw = Math.atan2(z1 - z, x1 - x); }
    });
    const cs = Math.cos(yaw) / 26, sn = Math.sin(yaw) / 26;
    fields.polygon(rings, 0, FIELD_TONES[Math.floor(hash(i) * FIELD_TONES.length)], (x, z) => [-x * sn + z * cs, x * cs + z * sn]);
    edges.ribbon([...rings[0], rings[0][0]], 0.34, 0, rgb(0x4f7d5c));
  });
  parent.add(groundMesh(fields.geometry(), mat({ vertexColors: true, map: furrowTexture() })));
  parent.add(groundMesh(edges.geometry(), mat({ vertexColors: true })));

  const cover = new MeshBuilder();
  for (const key of ["meadow", "urban", "works", "grass", "dirt", "scrub", "wood"]) {
    const tones = LAND_TONES[key].map(rgb);
    land[key].forEach((p, i) => cover.polygon(p.map(decode), 0, tones[i % tones.length]));
  }
  parent.add(groundMesh(cover.geometry({ worldUv: 22 }), mat({ vertexColors: true, map: grassTexture() })));

  const mown = new MeshBuilder(), inner = new MeshBuilder();
  for (const p of land.airfield) mown.polygon(p.map(decode), 0, rgb(0x7ba473));
  parent.add(groundMesh(mown.geometry({ worldUv: 34, uvYaw: -0.545 }), mat({ vertexColors: true, map: grassTexture(6) })));
  // features mapped inside the aerodrome boundary go back on top of its grass
  const inside = (p) => {
    const [x, z] = decode(p[0])[0];
    return x > -130 && x < 230 && z > -90 && z < 100;
  };
  for (const key of ["works", "scrub", "wood"]) {
    for (const p of land[key]) if (inside(p)) inner.polygon(p.map(decode), 0, rgb(LAND_TONES[key][0]));
  }
  parent.add(groundMesh(inner.geometry({ worldUv: 22 }), mat({ vertexColors: true, map: grassTexture() })));

  // Water with a dark bank and a lighter shallow rim
  const water = new MeshBuilder();
  for (const p of data.water) {
    const rings = p.map(decode);
    for (const r of rings) water.ribbon([...r, r[0]], 0.42, 0, rgb(0x3f7266));
  }
  for (const p of data.water) {
    const rings = p.map(decode);
    water.polygon(rings, 0, rgb(0x3d9dba));
    for (const r of rings) water.ribbon([...r, r[0]], 0.13, 0, rgb(0x7cc5d2));
  }
  parent.add(groundMesh(water.geometry(), mat({ vertexColors: true })));
}

const CASING = rgb(0x4a5a63);
const TONE = { major: rgb(0x57617a), minor: rgb(0x667087), service: rgb(0x758093), track: rgb(0xb09a72), path: rgb(0xb5b3a5) };

function roadTone(cls) {
  if (cls === "track") return TONE.track;
  if (cls === "footway" || cls === "cycleway" || cls === "pedestrian") return TONE.path;
  if (cls === "service" || cls === "construction") return TONE.service;
  return /motorway|trunk|primary/.test(cls) ? TONE.major : TONE.minor;
}

/** Yards, car parks, roads with markings, bridges, embankments, railway and tram tracks. */
export function buildRoads(data, parent) {
  const paved = new MeshBuilder(), marks = new MeshBuilder(), raised = new MeshBuilder(), raisedMarks = new MeshBuilder();
  for (const p of data.yards) paved.polygon(p.map(decode), 0, rgb(0x8b94a0));
  for (const p of data.parking) {
    const rings = p.map(decode);
    paved.ribbon([...rings[0], rings[0][0]], 0.16, 0, CASING);
    paved.polygon(rings, 0, rgb(0x5f6a80));
  }

  const cls = data.roadClasses;
  const order = ["footway", "pedestrian", "cycleway", "track", "construction", "service", "living_street", "residential",
    "unclassified", "tertiary_link", "tertiary", "secondary_link", "secondary", "primary_link", "primary",
    "trunk_link", "trunk", "motorway_link", "motorway"];
  const rank = cls.map((c) => order.indexOf(c));
  const roads = [...data.roads].sort((a, b) => rank[a.c] - rank[b.c]);

  // A dark casing under all roads first, so junctions stay open like on a printed map
  for (const r of roads) {
    if (r.h || order.indexOf(cls[r.c]) < order.indexOf("service")) continue;
    paved.ribbon(decode(r.p), r.w / 100 + 0.12, 0, CASING);
  }
  for (const r of roads) {
    const name = cls[r.c];
    const pts = decode(r.p), w = r.w / 100;
    const near = Math.abs(pts[0][0] - 40) < 330 && Math.abs(pts[0][1] - 30) < 260;
    const caps = near && pts.length > 1 ? 8 : 0;
    const tone = roadTone(name);
    if (!r.h) paved.ribbon(pts, w, 0, tone, caps);
    else elevated(raised, pts, w, r.h.map((h) => h / 100), tone, r.b);

    if (!near) continue;
    const through = order.indexOf(name) >= order.indexOf("unclassified");
    if (!through) continue;
    const flatRun = !r.h;
    const target = flatRun ? marks : raisedMarks;
    const dash = (offset, on, off, width = 0.035) => {
      if (flatRun) target.dashes(pts, width, 0, WHITE, on, off, offset);
      else raisedDashes(target, pts, r.h, width, on, off, offset);
    };
    const lanes = r.l || (r.o ? 1 : 2);
    if (!r.o) dash(0, 0.45, 0.6);
    if (flatRun && !/_link$/.test(name)) for (const s of [-1, 1]) dash(s * (w / 2 - 0.05), 2, 0.001, 0.022);
    if (r.o && lanes > 1) for (let k = 1; k < lanes; k++) dash(-w / 2 + (w / lanes) * k, 0.3, 0.75);
    if (/^(motorway|trunk|primary)$/.test(name)) {
      for (const s of [-1, 1]) dash(s * (w / 2 - 0.07), 1.5, 0.001, 0.035);
    }
  }

  // Railways and tram: ballast, sleepers read as a tone, rails as thin lines
  const steel = rgb(0x9aa0a6);
  for (const r of data.rails) {
    const pts = decode(r.p);
    const hs = r.h ? r.h.map((h) => h / 100) : null;
    const bed = rgb(r.t ? 0x9b9a98 : 0x8c8178), width = r.t ? 0.34 : 0.42;
    if (hs) elevated(raised, pts, width, hs, bed, r.b);
    else paved.ribbon(pts, width, 0, bed);
    if (Math.abs(pts[0][0] - 60) > 420) continue;
    const e = ribbonEdges(pts, 0.072);
    for (const k of [0, 2]) {
      const rail = e.map((q) => [q[k], q[k + 1]]);
      if (hs) raisedMarks.ribbon(rail, 0.022, hs.map((h) => h + 0.035), steel);
      else marks.ribbon(rail, 0.022, 0, steel);
    }
  }
  for (const p of data.platforms) {
    const ring = p.map(decode);
    raised.walls(ring[0], 0, 0.09, rgb(0x9b9c9a));
    raised.polygon(ring, 0.09, rgb(0xb8b7b2));
  }

  const pavedMat = mat({ vertexColors: true });
  parent.add(groundMesh(paved.geometry(), pavedMat));
  parent.add(groundMesh(marks.geometry(), mat({ vertexColors: true })));
  const raisedMesh = new THREE.Mesh(raised.geometry(), mat({ vertexColors: true, side: THREE.DoubleSide }));
  raisedMesh.castShadow = raisedMesh.receiveShadow = true;
  const rm = new THREE.Mesh(raisedMarks.geometry(), mat({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  parent.add(raisedMesh, rm);
  return { pavedMat };
}

/** Sloping carriageway: deck and piers on bridges, grassed embankment on the approaches. */
function elevated(b, pts, width, hs, tone, isBridge) {
  const y = hs.map((h) => h + 0.02);
  b.ribbon(pts, width, y, tone);
  const e = ribbonEdges(pts, width / 2 + (isBridge ? 0.05 : 0.02));
  const concrete = rgb(0xc3c8cc), bank = rgb(0x6d9a62);
  for (let i = 0; i < pts.length - 1; i++) {
    if (hs[i] < 0.01 && hs[i + 1] < 0.01) continue;
    const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1];
    const l = Math.hypot(dx, dz) || 1;
    for (const [k, s] of [[0, 1], [2, -1]]) {
      const nx = (dz / l) * s, nz = (-dx / l) * s;
      const [x0, z0, x1, z1] = [e[i][k], e[i][k + 1], e[i + 1][k], e[i + 1][k + 1]];
      if (isBridge) {
        b.wall(x0, z0, x1, z1, Math.max(0, hs[i] - 0.14), Math.max(0, hs[i + 1] - 0.14), y[i] + 0.09, y[i + 1] + 0.09, nx, nz, concrete);
      } else {
        const o0 = hs[i] * 1.3, o1 = hs[i + 1] * 1.3;
        b.quad([x0, y[i] - 0.004, z0], [x1, y[i + 1] - 0.004, z1], [x1 + nx * o1, 0.004, z1 + nz * o1], [x0 + nx * o0, 0.004, z0 + nz * o0], bank);
      }
    }
  }
  if (!isBridge) return;
  const cum = lengths(pts), total = cum.at(-1);
  for (let d = 1.6; d < total - 0.8; d += 2.6) {
    const p = along(pts, cum, d);
    const top = hs[p.i] + (hs[p.i + 1] - hs[p.i]) * p.f - 0.05;
    if (top < 0.35) continue;
    const c = Math.min(width * 0.36, 0.5);
    b.walls([[p.x - 0.07 - p.dz * c, p.z - 0.07 + p.dx * c], [p.x + 0.07 - p.dz * c, p.z - 0.07 + p.dx * c],
      [p.x + 0.07 + p.dz * c, p.z + 0.07 - p.dx * c], [p.x - 0.07 + p.dz * c, p.z + 0.07 - p.dx * c]], 0, top, concrete);
  }
}

function raisedDashes(b, pts, h, width, on, off, offset) {
  const cum = lengths(pts), total = cum.at(-1);
  for (let d = off / 2; d + on <= total; d += on + off) {
    const p = along(pts, cum, d), q = along(pts, cum, d + on);
    const hy = (r) => (h[r.i] + (h[r.i + 1] - h[r.i]) * r.f) / 100 + 0.026;
    const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
    const nx = -(q.z - p.z) / l, nz = (q.x - p.x) / l;
    const o0 = offset - width / 2, o1 = offset + width / 2;
    b.quad([p.x + nx * o0, hy(p), p.z + nz * o0], [q.x + nx * o0, hy(q), q.z + nz * o0],
      [q.x + nx * o1, hy(q), q.z + nz * o1], [p.x + nx * o1, hy(p), p.z + nz * o1], WHITE);
  }
}

// Mostly white, grey and black, as in any British car park
const CAR_COLORS = [0xdfe1e3, 0xc4c7ca, 0xe6e7e8, 0x8b9096, 0x3b4046, 0x191c20, 0x26292e, 0x6a1a1d, 0x20365c, 0x41597a, 0xa9adb1, 0x55595e, 0x14171a, 0x74787d];

/** Low car shape: body plus a narrower dark glasshouse, +z forward, about 4.4 m long. */
export function carGeometry() {
  const b = new MeshBuilder();
  const body = [1, 1, 1], glass = [0.09, 0.11, 0.14];
  const block = (w, l0, l1, y0, y1, c) => {
    const ring = [[-w, l0], [w, l0], [w, l1], [-w, l1]];
    b.walls(ring, y0, y1, c);
    b.polygon([ring], y1, c);
  };
  block(0.088, -0.215, 0.215, 0.025, 0.09, body);
  block(0.076, -0.17, 0.09, 0.09, 0.128, glass);
  block(0.066, -0.145, 0.05, 0.128, 0.14, body);
  return b.geometry();
}

export function buildParkedCars(data, parent) {
  const f = data.parkedCars, n = f.length / 3;
  const inst = new THREE.InstancedMesh(carGeometry(), mat({ vertexColors: true }), n);
  const o = new THREE.Object3D(), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    o.position.set(f[i * 3] / 100, 0, f[i * 3 + 1] / 100);
    o.rotation.y = f[i * 3 + 2] / 100 + (hash(i) > 0.5 ? Math.PI : 0);
    o.scale.set(1, 0.92 + hash(i + 0.5) * 0.25, 0.92 + hash(i + 0.2) * 0.18);
    o.updateMatrix();
    inst.setMatrixAt(i, o.matrix);
    inst.setColorAt(i, c.setHex(CAR_COLORS[Math.floor(hash(i + 0.7) * CAR_COLORS.length)]));
  }
  parent.add(inst);
}

export function buildTrees(data, parent) {
  const f = data.trees, n = f.length / 3;
  const conifer = [], broad = [];
  for (let i = 0; i < n; i++) (hash(i) < 0.12 ? conifer : broad).push(i);
  const o = new THREE.Object3D(), c = new THREE.Color();
  const greens = [0x3f7d5c, 0x4c8a5f, 0x377257, 0x5b9763, 0x458262, 0x74a164];
  const darks = [0x2a6152, 0x24574c, 0x316b58];
  const make = (list, geo, tones, lift) => {
    const inst = new THREE.InstancedMesh(geo, mat({ flatShading: true }), list.length);
    list.forEach((i, k) => {
      const s = f[i * 3 + 2] / 100;
      o.position.set(f[i * 3] / 100, lift * s, f[i * 3 + 1] / 100);
      o.rotation.y = i * 1.7;
      o.scale.set(s, s * (0.85 + hash(i + 0.3) * 0.4), s);
      o.updateMatrix();
      inst.setMatrixAt(k, o.matrix);
      inst.setColorAt(k, c.setHex(tones[i % tones.length]));
    });
    inst.castShadow = true;
    inst.receiveShadow = true;
    parent.add(inst);
  };
  make(broad, new THREE.IcosahedronGeometry(0.5, 0), greens, 0.53);
  make(conifer, new THREE.ConeGeometry(0.4, 1.45, 6), darks, 0.72);

  const hedges = new MeshBuilder();
  const green = rgb(0x41785a);
  for (const h of data.hedges) {
    const pts = decode(h);
    hedges.ribbon(pts, 0.16, 0.17, green);
    const e = ribbonEdges(pts, 0.08);
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dz) || 1;
      hedges.wall(e[i][0], e[i][1], e[i + 1][0], e[i + 1][1], 0, 0, 0.17, 0.17, dz / l, -dx / l, green);
      hedges.wall(e[i][2], e[i][3], e[i + 1][2], e[i + 1][3], 0, 0, 0.17, 0.17, -dz / l, dx / l, green);
    }
  }
  const hm = new THREE.Mesh(hedges.geometry(), mat({ vertexColors: true }));
  hm.receiveShadow = true;
  parent.add(hm);
}

const WALLS = [
  [0xe2dccf, 0xd6c9b2, 0xebe7dd, 0xc9b697, 0xbb8069, 0xe6dfd0],  // homes: harling, sandstone, brick
  [0xb4c0cc, 0x9fadbb, 0xc7d0d8, 0x8b9caf],                       // sheds and retail
  [0xaeb4b8, 0xc4bfb3, 0x8f979d, 0xb5a690],                       // offices and flats
  [0xbfb9ac, 0xa9aba8, 0xcbc6ba],
].map((l) => l.map(rgb));
const ROOFS = [
  [0x6c778c, 0x7b869a, 0x5f6b82, 0xa9705c, 0x96705f],
  [0xd0d9e0, 0xb7c3ce, 0xe6ebee],
  [0x9aa6b4, 0xaeb8c2, 0x8995a6],
  [0x9ea9b3, 0x8b97a4],
].map((l) => l.map(rgb));

/** ~10,000 surveyed buildings outside the airport campus, merged into two meshes. */
export function buildBuildings(data, parent) {
  const near = new MeshBuilder(), far = new MeshBuilder();
  data.buildings.forEach((r, i) => {
    const ring = decode(r.p);
    const b = Math.abs(ring[0][0] - 40) < 170 && Math.abs(ring[0][1] - 10) < 170 ? near : far;
    const h = r.h / 100;
    const wall = WALLS[r.s][Math.floor(hash(i + 0.31) * WALLS[r.s].length)];
    const roof = ROOFS[r.s][Math.floor(hash(i + 0.77) * ROOFS[r.s].length)];
    if (r.r) {
      gable(b, decode(r.r), h, wall, roof);
      return;
    }
    b.walls(ring, 0, h, wall);
    b.polygon([ring], h, roof);
  });
  for (const b of [near, far]) {
    const m = new THREE.Mesh(b.geometry(), mat({ vertexColors: true, side: THREE.DoubleSide }));
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
  }
}

function gable(b, r, h, wall, roof) {
  let [p0, p1, p2, p3] = r;
  if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < Math.hypot(p2[0] - p1[0], p2[1] - p1[1])) [p0, p1, p2, p3] = [p1, p2, p3, p0];
  const span = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  const top = h + Math.min(0.42, span * 0.36);
  b.walls([p0, p1, p2, p3], 0, h, wall);
  const m0 = [(p0[0] + p3[0]) / 2, (p0[1] + p3[1]) / 2], m1 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
  b.quad([p0[0], h, p0[1]], [p1[0], h, p1[1]], [m1[0], top, m1[1]], [m0[0], top, m0[1]], roof);
  b.quad([p2[0], h, p2[1]], [p3[0], h, p3[1]], [m0[0], top, m0[1]], [m1[0], top, m1[1]], roof);
  const cx = (p0[0] + p2[0]) / 2, cz = (p0[1] + p2[1]) / 2;
  for (const [a, c, m] of [[p0, p3, m0], [p1, p2, m1]]) {
    const nx = m[0] - cx, nz = m[1] - cz, l = Math.hypot(nx, nz) || 1;
    const i = b.vert(a[0], h, a[1], nx / l, 0, nz / l, wall);
    b.vert(c[0], h, c[1], nx / l, 0, nz / l, wall);
    b.vert(m[0], top, m[1], nx / l, 0, nz / l, wall);
    b.idx.push(i, i + 1, i + 2);
  }
}
