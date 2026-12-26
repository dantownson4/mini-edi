import * as THREE from "three";
import { MeshBuilder, along, decode, hash, lengths } from "./meshbuilder.js";
import { carGeometry } from "./world.js";
import { addLamps, addLightPools } from "./glow.js";

/**
 * Moving things that are not aircraft: road traffic on the real road network (driving on the
 * left), Edinburgh Trams, ScotRail trains and apron service vehicles.
 */

const CENTRE = [60, 60];
const SPAWN_RADIUS = 250;
const CLASS_SPEED = { motorway: 3.0, trunk: 2.6, primary: 2.4, secondary: 1.9, tertiary: 1.5, unclassified: 1.2 };
const CLASS_WEIGHT = { motorway: 4, trunk: 4, primary: 4, secondary: 2.5, tertiary: 2, unclassified: 0.8 };

const PAINT = [0xf1f3f5, 0xd5d8db, 0x3a3f45, 0x1f2328, 0xa61e22, 0x1f4a8a, 0x8c9298, 0xb8bcc0, 0x2f6b4f, 0xc77d1e];

function boxGeometry(w, l, h, glassBand) {
  const b = new MeshBuilder();
  const ring = (g) => [[-w / 2 - g, -l / 2 - g], [w / 2 + g, -l / 2 - g], [w / 2 + g, l / 2 + g], [-w / 2 - g, l / 2 + g]];
  b.walls(ring(0), 0.035, h, [1, 1, 1]);
  b.polygon([ring(0)], h, [1, 1, 1]);
  if (glassBand) b.walls(ring(0.002), glassBand[0], glassBand[1], [0.07, 0.09, 0.12]);
  return b.geometry();
}

const KINDS = [
  { share: 0.74, geo: () => carGeometry(), len: 0.44, colors: PAINT },
  { share: 0.12, geo: () => boxGeometry(0.2, 0.56, 0.25, [0.13, 0.19]), len: 0.56, colors: [0xf4f5f6, 0xe4e6e8, 0xc9ccd0] },
  { share: 0.08, geo: () => boxGeometry(0.25, 1.25, 0.4), len: 1.25, colors: [0xf0f0ee, 0x2b5fa8, 0xb52a2a, 0x2f7a4a], slow: 0.8 },
  { share: 0.06, geo: () => boxGeometry(0.25, 1.1, 0.42, [0.24, 0.35]), len: 1.1, colors: [0x1d6fb8, 0x7a1330, 0x1d6fb8], slow: 0.85 }, // Airlink / Lothian
];

export class RoadTraffic {
  constructor(data, parent, count = 360) {
    const cls = data.roadClasses;
    this.edges = [];
    this.out = new Map();
    for (const r of data.roads) {
      if (!r.n) continue;
      const pts = decode(r.p);
      if (pts.length < 2) continue;
      const name = cls[r.c].replace("_link", "");
      const mid = pts[pts.length >> 1];
      if (Math.hypot(mid[0] - CENTRE[0], mid[1] - CENTRE[1]) > SPAWN_RADIUS + 90) continue;
      const cum = lengths(pts);
      const e = {
        pts, cum, len: cum.at(-1), h: r.h, w: r.w / 100, oneway: !!r.o, lanes: r.l || (r.o ? 1 : 2),
        speed: CLASS_SPEED[name] || 1.2, weight: CLASS_WEIGHT[name] || 1, a: r.n[0], b: r.n[1],
        near: Math.hypot(mid[0] - CENTRE[0], mid[1] - CENTRE[1]) < SPAWN_RADIUS,
      };
      if (e.len < 0.05) continue;
      const id = this.edges.push(e) - 1;
      this.link(e.a, id, 1);
      if (!e.oneway) this.link(e.b, id, -1);
    }
    this.pool = [];
    let sum = 0;
    this.edges.forEach((e, i) => { if (e.near) { sum += e.len * e.weight; this.pool.push([sum, i]); } });

    this.vehicles = [];
    this.meshes = KINDS.map((k) => {
      const n = Math.max(2, Math.round(count * k.share));
      const inst = new THREE.InstancedMesh(k.geo(), new THREE.MeshLambertMaterial({ vertexColors: true }), n);
      inst.castShadow = true;
      inst.frustumCulled = false;
      const c = new THREE.Color();
      for (let i = 0; i < n; i++) {
        inst.setColorAt(i, c.setHex(k.colors[Math.floor(Math.random() * k.colors.length)]));
        const v = { inst, i, kind: k, pace: (0.82 + Math.random() * 0.36) * (k.slow || 1), lane: Math.random() };
        this.spawn(v);
        this.vehicles.push(v);
      }
      parent.add(inst);
      return inst;
    });
    const lamp = (color) => {
      const m = new THREE.InstancedMesh(new THREE.BoxGeometry(0.15, 0.035, 0.02), new THREE.MeshBasicMaterial({ color }), this.vehicles.length);
      m.frustumCulled = false;
      parent.add(m);
      return m;
    };
    this.head = lamp(0xfff4d6);
    this.tail = lamp(0xff3b30);
    this.o = new THREE.Object3D();
  }

  link(node, id, dir) {
    if (!this.out.has(node)) this.out.set(node, []);
    this.out.get(node).push([id, dir]);
  }

  spawn(v) {
    if (!this.pool.length) return;
    const r = Math.random() * this.pool.at(-1)[0];
    v.edge = this.edges[this.pool.find(([s]) => s >= r)[1]];
    v.id = this.edges.indexOf(v.edge);
    v.dir = v.edge.oneway || Math.random() < 0.5 ? 1 : -1;
    v.s = Math.random() * v.edge.len;
    v.x = undefined;
  }

  /** Pick the next road at a junction: mostly straight on, favouring main roads, never a U-turn. */
  advance(v, heading) {
    const node = v.dir > 0 ? v.edge.b : v.edge.a;
    let total = 0;
    const options = [];
    for (const [id, dir] of this.out.get(node) || []) {
      if (id === v.id) continue;
      const e = this.edges[id], p = e.pts;
      const [a, b] = dir > 0 ? [p[0], p[1]] : [p.at(-1), p.at(-2)];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const dot = ((b[0] - a[0]) * heading[0] + (b[1] - a[1]) * heading[1]) / l;
      if (dot < -0.75) continue;
      const w = e.weight * (0.15 + Math.max(0, dot) ** 2);
      total += w;
      options.push([total, e, id, dir]);
    }
    const r = Math.random() * total;
    const pick = options.find(([t]) => t >= r);
    if (!pick) return false;
    [, v.edge, v.id, v.dir] = pick;
    return true;
  }

  update(dt) {
    const { o } = this;
    this.vehicles.forEach((v, k) => {
      let step = v.edge.speed * v.pace * dt;
      const sample = () => along(v.edge.pts, v.edge.cum, v.dir > 0 ? v.s : v.edge.len - v.s);
      let p = sample();
      v.s += step;
      while (v.s > v.edge.len) {
        const over = v.s - v.edge.len;
        if (!this.advance(v, [p.dx * v.dir, p.dz * v.dir])) { this.spawn(v); break; }
        v.s = over;
        p = sample();
      }
      p = sample();
      const e = v.edge, dx = p.dx * v.dir, dz = p.dz * v.dir;
      // Keep left: (dz, -dx) is the driver's left with +z pointing south
      let off;
      if (e.oneway) {
        const lane = Math.min(e.lanes - 1, Math.floor(v.lane * v.lane * e.lanes));   // mostly the left lane
        off = e.w / 2 - (e.w / e.lanes) * (lane + 0.5);
      } else off = e.w * 0.25;
      const x = p.x + dz * off, z = p.z - dx * off;
      const y = e.h ? (e.h[p.i] + (e.h[p.i + 1] - e.h[p.i]) * p.f) / 100 + 0.02 : 0;
      const yaw = Math.atan2(dx, dz);
      if (v.x === undefined) Object.assign(v, { x, y, z, yaw });
      const f = Math.min(1, dt * 7);
      v.x += (x - v.x) * f;
      v.z += (z - v.z) * f;
      v.y += (y - v.y) * f;
      v.yaw += Math.atan2(Math.sin(yaw - v.yaw), Math.cos(yaw - v.yaw)) * f;

      o.position.set(v.x, v.y, v.z);
      o.rotation.y = v.yaw;
      o.updateMatrix();
      v.inst.setMatrixAt(v.i, o.matrix);
      const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), half = v.kind.len / 2 + 0.005;
      o.position.set(v.x + fx * half, v.y + 0.07, v.z + fz * half);
      o.updateMatrix();
      this.head.setMatrixAt(k, o.matrix);
      o.position.set(v.x - fx * half, v.y + 0.07, v.z - fz * half);
      o.updateMatrix();
      this.tail.setMatrixAt(k, o.matrix);
    });
    for (const m of [...this.meshes, this.head, this.tail]) m.instanceMatrix.needsUpdate = true;
  }

  setNight(nf) {
    this.head.material.color.setHex(nf > 0.3 ? 0xfff4d6 : 0xb9c0c6);
    this.tail.material.color.setHex(nf > 0.3 ? 0xff3b30 : 0x8a1c1c);
  }
}

/** Articulated rail vehicle running back and forth along a surveyed track. */
class RailVehicle {
  constructor(parent, path, spec) {
    this.pts = decode(path.p);
    this.h = path.h.map((v) => v / 100);
    this.cum = lengths(this.pts);
    this.total = this.cum.at(-1);
    this.spec = spec;
    this.len = spec.cars * spec.pitch;
    this.d = spec.start ?? this.len / 2;
    this.dir = 1;
    this.wait = 6;
    this.speed = 0;
    this.cars = [];
    for (let i = 0; i < spec.cars; i++) {
      const g = new THREE.Group();
      const add = (w, l, y0, y1, material) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, y1 - y0, l), material);
        m.position.y = (y0 + y1) / 2;
        g.add(m);
        return m;
      };
      const w = spec.width, l = spec.pitch - 0.05;
      add(w, l, 0.06, spec.height, spec.body).castShadow = true;
      add(w + 0.006, l, 0.06, 0.14, spec.skirt);
      add(w + 0.006, l * 0.94, spec.height * 0.5, spec.height * 0.82, spec.glass);
      parent.add(g);
      this.cars.push(g);
    }
  }

  update(dt) {
    const { spec } = this;
    const lo = this.len / 2, hi = this.total - this.len / 2;
    if (this.wait > 0) this.wait -= dt;
    else {
      const left = this.dir > 0 ? hi - this.d : this.d - lo;
      const target = Math.min(spec.speed, 0.15 + Math.sqrt(Math.max(0, left)) * 0.55);
      this.speed += Math.max(-0.8, Math.min(0.35, target - this.speed)) * dt * 2;
      this.d += this.dir * this.speed * dt;
      if (this.dir > 0 ? this.d >= hi : this.d <= lo) {
        this.d = this.dir > 0 ? hi : lo;
        this.dir *= -1;
        this.speed = 0;
        this.wait = spec.dwell;
      }
    }
    this.cars.forEach((g, i) => {
      const p = along(this.pts, this.cum, this.d + (i - (spec.cars - 1) / 2) * spec.pitch);
      g.position.set(p.x, this.h[p.i] + (this.h[p.i + 1] - this.h[p.i]) * p.f + 0.02, p.z);
      g.rotation.y = Math.atan2(p.dx, p.dz);
    });
  }
}

export function buildRailVehicles(data, parent, glass) {
  const m = (color) => new THREE.MeshLambertMaterial({ color });
  const tram = { cars: 7, pitch: 0.61, width: 0.265, height: 0.36, speed: 1.6, dwell: 14, body: m(0xf2f2ef), skirt: m(0x7a1230), glass };
  const train = { cars: 3, pitch: 2.3, width: 0.28, height: 0.4, speed: 3.4, dwell: 5, body: m(0x1c3f72), skirt: m(0xe8ebee), glass };
  const out = data.tramPaths.map((p, i) => new RailVehicle(parent, p, { ...tram, start: i ? 180 : undefined }));
  data.trainPaths.forEach((p, i) => {
    const v = new RailVehicle(parent, p, { ...train, start: 420 + i * 330 });
    v.dir = i ? -1 : 1;
    v.wait = 0;
    out.push(v);
  });
  return out;
}

/** Tugs, dollies and vans shuttling along the painted apron service roads. */
export class ApronVehicles {
  constructor(lanes, parent) {
    const paths = lanes.map(decode).map((pts) => ({ pts, cum: lengths(pts) })).filter((p) => p.cum.at(-1) > 9);
    this.list = [];
    const beaconGeo = new THREE.SphereGeometry(0.035, 6, 4);
    paths.slice(0, 14).forEach((p, i) => {
      const color = [0xf2f3f4, 0xf5c518, 0xf2f3f4, 0xe8772e][i % 4];
      const g = new THREE.Group();
      const van = new THREE.Mesh(boxGeometry(0.2, 0.46, 0.21, [0.12, 0.175]), new THREE.MeshLambertMaterial({ vertexColors: true, color }));
      van.castShadow = true;
      g.add(van);
      if (i % 2) {
        for (let k = 1; k <= 3; k++) {
          const cart = new THREE.Mesh(boxGeometry(0.17, 0.28, 0.17), new THREE.MeshLambertMaterial({ vertexColors: true, color: 0x8b939b }));
          cart.position.z = -0.2 - k * 0.34;
          g.add(cart);
        }
      }
      const beacon = new THREE.Mesh(beaconGeo, new THREE.MeshBasicMaterial({ color: 0xffa51f }));
      beacon.position.y = 0.24;
      g.add(beacon);
      parent.add(g);
      this.list.push({ g, beacon, ...p, d: hash(i) * p.cum.at(-1), dir: 1, wait: hash(i + 0.5) * 12, speed: 0.55 + hash(i + 0.2) * 0.35 });
    });
  }

  update(dt, elapsed) {
    for (const v of this.list) {
      const total = v.cum.at(-1);
      if (v.wait > 0) v.wait -= dt;
      else {
        v.d += v.dir * v.speed * dt;
        if (v.d > total || v.d < 0) {
          v.d = Math.min(total, Math.max(0, v.d));
          v.dir *= -1;
          v.wait = 4 + Math.random() * 14;
        }
      }
      const p = along(v.pts, v.cum, v.d);
      const yaw = Math.atan2(p.dx * v.dir, p.dz * v.dir);
      v.yaw = v.yaw === undefined ? yaw : v.yaw + Math.atan2(Math.sin(yaw - v.yaw), Math.cos(yaw - v.yaw)) * Math.min(1, dt * 5);
      v.g.position.set(p.x, 0, p.z);
      v.g.rotation.y = v.yaw;
      v.beacon.visible = Math.sin(elapsed * 9 + v.speed * 40) > 0;
    }
  }
}

/** Lamp posts along the airport's main roads; their heads glow at night. */
export function buildStreetLights(data, parent) {
  const pos = [];
  for (const r of data.roads) {
    if (!r.n || r.h || /service|track|unclassified/.test(data.roadClasses[r.c])) continue;
    const pts = decode(r.p);
    const [x, z] = pts[0];
    if (x < -60 || x > 260 || z < -70 || z > 165) continue;
    const cum = lengths(pts);
    for (let d = 1.5; d < cum.at(-1); d += 4) {
      const p = along(pts, cum, d);
      const o = r.w / 200 + 0.16;
      pos.push([p.x + p.dz * o, p.z - p.dx * o]);
    }
  }
  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.012, 0.018, 0.95, 5), new THREE.MeshLambertMaterial({ color: 0x8a9299 }), pos.length);
  const m = new THREE.Matrix4();
  pos.forEach(([x, z], i) => {
    poles.setMatrixAt(i, m.makeTranslation(x, 0.475, z));
  });
  parent.add(poles);
  return {
    lamp: addLamps(parent, pos.map(([x, z]) => [x, 0.96, z]), 0xffd08a, 0.13, 1.3),
    setPools: addLightPools(parent, pos.map(([x, z]) => [x, z, 1.7]), 0xffb765),
  };
}
