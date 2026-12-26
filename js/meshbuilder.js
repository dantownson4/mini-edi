import * as THREE from "three";

/**
 * Small helpers for turning the survey data in assets/*.json into merged meshes.
 * Data coordinates are flat integer arrays [x0, z0, x1, z1, ...] in 1/100 scene unit.
 */

const _c = new THREE.Color();

export function rgb(hex) {
  _c.setHex(hex);
  return [_c.r, _c.g, _c.b];
}

export function decode(flat) {
  const out = new Array(flat.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = [flat[i * 2] / 100, flat[i * 2 + 1] / 100];
  return out;
}

/** Deterministic 0..1 pseudo random number, so the world looks the same on every visit. */
export function hash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.idx = [];
    this.uv = [];
  }

  vert(x, y, z, nx, ny, nz, c) {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c[0], c[1], c[2]);
    return this.pos.length / 3 - 1;
  }

  /** Horizontal polygon with holes: rings = [outer, hole, ...] of [x, z] pairs; uvAt(x, z) optional. */
  polygon(rings, y, c, uvAt = null) {
    const toV2 = (r) => r.map(([x, z]) => new THREE.Vector2(x, z));
    const contour = toV2(rings[0]);
    const holes = rings.slice(1).map(toV2);
    const tris = THREE.ShapeUtils.triangulateShape(contour, holes);
    const base = this.pos.length / 3;
    for (const ring of rings) for (const [x, z] of ring) {
      this.vert(x, y, z, 0, 1, 0, c);
      if (uvAt) this.uv.push(...uvAt(x, z));
    }
    const all = rings.flat();
    for (const [a, b, d] of tris) {
      const area = (all[b][0] - all[a][0]) * (all[d][1] - all[a][1]) - (all[d][0] - all[a][0]) * (all[b][1] - all[a][1]);
      if (area < 0) this.idx.push(base + a, base + b, base + d);
      else this.idx.push(base + a, base + d, base + b);
    }
  }

  /** Vertical walls around a ring, facing outwards. */
  walls(ring, y0, y1, c) {
    let area = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x0, z0] = ring[i];
      const [x1, z1] = ring[(i + 1) % ring.length];
      area += x0 * z1 - x1 * z0;
    }
    const s = area > 0 ? 1 : -1;
    for (let i = 0; i < ring.length; i++) {
      const [x0, z0] = ring[i];
      const [x1, z1] = ring[(i + 1) % ring.length];
      const l = Math.hypot(x1 - x0, z1 - z0);
      if (l < 1e-4) continue;
      this.wall(x0, z0, x1, z1, y0, y0, y1, y1, ((z1 - z0) / l) * s, (-(x1 - x0) / l) * s, c);
    }
  }

  /** One vertical quad whose bottom and top edges may slope; (nx, nz) is the facing direction. */
  wall(x0, z0, x1, z1, b0, b1, t0, t1, nx, nz, c) {
    const a = this.vert(x0, b0, z0, nx, 0, nz, c);
    this.vert(x1, b1, z1, nx, 0, nz, c);
    this.vert(x1, t1, z1, nx, 0, nz, c);
    this.vert(x0, t0, z0, nx, 0, nz, c);
    if ((z1 - z0) * nx - (x1 - x0) * nz < 0) this.idx.push(a, a + 1, a + 2, a, a + 2, a + 3);
    else this.idx.push(a, a + 2, a + 1, a, a + 3, a + 2);
  }

  /** Free quad (corner order around the face); normal is computed and pointed upwards. */
  quad(p0, p1, p2, p3, c) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const flip = ny < 0;
    const l = (Math.hypot(nx, ny, nz) || 1) * (flip ? -1 : 1);
    nx /= l; ny /= l; nz /= l;
    const a = this.vert(...p0, nx, ny, nz, c);
    this.vert(...p1, nx, ny, nz, c);
    this.vert(...p2, nx, ny, nz, c);
    this.vert(...p3, nx, ny, nz, c);
    if (flip) this.idx.push(a, a + 2, a + 1, a, a + 3, a + 2);
    else this.idx.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }

  /** Oriented rectangle on the ground: centre, half extents along (dx, dz) and across it. */
  rect(x, z, dx, dz, halfLen, halfWid, y, c) {
    const ax = dx * halfLen, az = dz * halfLen, bx = -dz * halfWid, bz = dx * halfWid;
    this.quad([x - ax - bx, y, z - az - bz], [x + ax - bx, y, z + az - bz],
      [x + ax + bx, y, z + az + bz], [x - ax + bx, y, z - az + bz], c);
  }

  /** Mitred ribbon along a polyline; ys is a number or a per-point array. */
  ribbon(pts, width, ys, c, capSteps = 0) {
    const n = pts.length;
    if (n < 2) return;
    const h = width / 2;
    const edges = ribbonEdges(pts, h);
    const y = (i) => (typeof ys === "number" ? ys : ys[i]);
    const base = this.pos.length / 3;
    for (let i = 0; i < n; i++) {
      this.vert(edges[i][0], y(i), edges[i][1], 0, 1, 0, c);
      this.vert(edges[i][2], y(i), edges[i][3], 0, 1, 0, c);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + i * 2;
      this.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    if (capSteps) {
      this.disc(pts[0][0], pts[0][1], h, y(0), c, capSteps);
      this.disc(pts[n - 1][0], pts[n - 1][1], h, y(n - 1), c, capSteps);
    }
  }

  disc(x, z, r, y, c, steps = 10) {
    const centre = this.vert(x, y, z, 0, 1, 0, c);
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      this.vert(x + Math.cos(a) * r, y, z + Math.sin(a) * r, 0, 1, 0, c);
    }
    for (let i = 0; i < steps; i++) this.idx.push(centre, centre + i + 2, centre + i + 1);
  }

  /** Dashed line along a polyline, offset sideways (positive = right of travel). */
  dashes(pts, width, y, c, on, off, offset = 0) {
    const cum = lengths(pts);
    const total = cum[cum.length - 1];
    const step = on + off;
    for (let d = off / 2; d + on <= total; d += step) {
      const a = along(pts, cum, d), b = along(pts, cum, d + on);
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const dx = (b.x - a.x) / l, dz = (b.z - a.z) / l;
      this.rect((a.x + b.x) / 2 - dz * offset, (a.z + b.z) / 2 + dx * offset, dx, dz, l / 2, width / 2, y, c);
    }
  }

  get empty() {
    return this.idx.length === 0;
  }

  geometry({ worldUv = 0, uvYaw = 0 } = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    if (this.uv.length) g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    else if (worldUv) {
      const uv = new Float32Array((this.pos.length / 3) * 2);
      const cs = Math.cos(uvYaw) / worldUv, sn = Math.sin(uvYaw) / worldUv;
      for (let i = 0; i < uv.length / 2; i++) {
        const x = this.pos[i * 3], z = this.pos[i * 3 + 2];
        uv[i * 2] = x * cs + z * sn;
        uv[i * 2 + 1] = -x * sn + z * cs;
      }
      g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    }
    g.setIndex(this.idx);
    return g;
  }
}

function ribbonEdges(pts, h) {
  const n = pts.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let d0x = p[0] - a[0], d0z = p[1] - a[1], d1x = b[0] - p[0], d1z = b[1] - p[1];
    const l0 = Math.hypot(d0x, d0z), l1 = Math.hypot(d1x, d1z);
    if (l0 > 1e-6) { d0x /= l0; d0z /= l0; }
    if (l1 > 1e-6) { d1x /= l1; d1z /= l1; }
    if (l0 <= 1e-6) { d0x = d1x; d0z = d1z; }
    if (l1 <= 1e-6) { d1x = d0x; d1z = d0z; }
    let tx = d0x + d1x, tz = d0z + d1z;
    const tl = Math.hypot(tx, tz);
    if (tl < 1e-3) { tx = d0x; tz = d0z; } else { tx /= tl; tz /= tl; }
    const m = h / Math.max(0.45, tx * d0x + tz * d0z);
    // left = (tz, -tx), right = (-tz, tx) when travelling along (tx, tz) with +z south
    out[i] = [p[0] + tz * m, p[1] - tx * m, p[0] - tz * m, p[1] + tx * m];
  }
  return out;
}
export { ribbonEdges };

/** Cumulative lengths of a polyline of [x, z] points. */
export function lengths(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return cum;
}

/** Point at distance d along a polyline, with travel direction and segment index. */
export function along(pts, cum, d) {
  const total = cum[cum.length - 1];
  const s = Math.min(Math.max(d, 0), total);
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid; else hi = mid;
  }
  const seg = cum[hi] - cum[lo] || 1;
  const f = (s - cum[lo]) / seg;
  const dx = (pts[hi][0] - pts[lo][0]) / seg, dz = (pts[hi][1] - pts[lo][1]) / seg;
  return { x: pts[lo][0] + dx * seg * f, z: pts[lo][1] + dz * seg * f, dx, dz, i: lo, f };
}

/**
 * Ground layers are painted strictly in creation order without touching the depth buffer:
 * nothing in the diorama lies below ground, so this rules out z-fighting between surfaces.
 */
let groundOrder = -1000;
export function groundMesh(geometry, material) {
  material.depthTest = false;
  material.depthWrite = false;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = groundOrder++;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
