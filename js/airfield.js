import * as THREE from "three";
import { MeshBuilder, decode, groundMesh, hash, lengths, rgb } from "./meshbuilder.js";
import { AIRFIELD, STANDS } from "./layout.js";
import { RWY, RWY_DIR, rwyToWorld } from "./config.js";
import { asphaltTexture, concreteTexture } from "./paint.js";
import { addLamps, addLightPools } from "./glow.js";

/**
 * Runway 06/24, taxiways, aprons, painted markings and airfield lighting of EGPH,
 * drawn from the surveyed outlines in assets/edi_airfield.json.
 */

const WHITE = rgb(0xf1f3f5);
const YELLOW = rgb(0xf2c230);

/** Block numerals like the painted ones; strokes as [x0, y0, x1, y1] in a 3 x 9 m style cell. */
const DIGITS = {
  0: [[0, 0, 0.22, 1], [0.78, 0, 1, 1], [0, 0, 1, 0.12], [0, 0.88, 1, 1]],
  2: [[0, 0.88, 1, 1], [0.78, 0.5, 1, 1], [0, 0.44, 1, 0.56], [0, 0, 0.22, 0.5], [0, 0, 1, 0.12]],
  4: [[0, 0.36, 0.22, 1], [0.62, 0, 0.84, 1], [0, 0.32, 1, 0.44]],
  6: [[0, 0, 0.22, 1], [0, 0.88, 1, 1], [0, 0.44, 1, 0.56], [0.78, 0, 1, 0.5], [0, 0, 1, 0.12]],
};

export function buildAirfield(parent) {
  const yaw = Math.atan2(RWY_DIR.z, RWY_DIR.x);
  const asphaltTex = asphaltTexture();
  const lambert = (o) => new THREE.MeshLambertMaterial({ vertexColors: true, ...o });
  const mats = {
    shoulder: lambert(),
    concrete: lambert({ map: concreteTexture() }),
    asphalt: lambert({ map: asphaltTex }),
    runway: lambert({ map: asphaltTex }),
    paint: lambert(),
  };

  const surface = (polys, hex, mat, uv) => {
    const b = new MeshBuilder();
    const c = rgb(hex);
    for (const p of polys) b.polygon(p.map(decode), 0, c);
    parent.add(groundMesh(b.geometry({ worldUv: uv, uvYaw: yaw }), mat));
  };
  surface(AIRFIELD.shoulder, 0x7f8d7c, mats.shoulder);
  surface(AIRFIELD.concrete, 0xffffff, mats.concrete, 12);
  surface(AIRFIELD.asphalt, 0xffffff, mats.asphalt, 14);

  buildRunway(parent, mats, yaw);
  buildTaxiMarkings(parent, mats.paint);
  parent.add(standNumbers());
  buildStandEquipment(parent);
  const lights = buildLights(parent);
  const masts = [];
  for (const s of AIRFIELD.stands) {
    const p = decode(s.p), [x, z] = p[p.length - 1];
    if (masts.every((m) => Math.hypot(m[0] - x, m[1] - z) > 3.6)) masts.push([x, z, 5]);
  }
  const setFloods = addLightPools(parent, masts, 0xffd9a0);
  const windsocks = buildWindsocks(parent);

  return {
    lights,
    setFloods,
    windsocks,
    setWetness(w) {
      for (const m of [mats.runway, mats.asphalt, mats.concrete, mats.shoulder]) {
        m.color.setRGB(1 - 0.3 * w, 1 - 0.25 * w, 1 - 0.16 * w);
      }
    },
  };
}

function buildRunway(parent, mats, yaw) {
  const R = AIRFIELD.runway;
  const half = RWY.lengthUnits / 2;
  const d = [RWY_DIR.x, RWY_DIR.z];
  const box = (b, a0, a1, o0, o1, c) => {
    const p = rwyToWorld((a0 + a1) / 2, (o0 + o1) / 2);
    b.rect(p.x, p.z, d[0], d[1], Math.abs(a1 - a0) / 2, Math.abs(o1 - o0) / 2, 0, c);
  };

  // Pavement: stopways, shoulders, then the slightly lighter 45 m runway between the edge lines
  const base = new MeshBuilder();
  box(base, -half - R.stop06, half + R.stop24, -R.halfWidth, R.halfWidth, rgb(0xd9dde4));
  box(base, -half, half, -2.25, 2.25, rgb(0xf4f6fa));
  parent.add(groundMesh(base.geometry({ worldUv: 14, uvYaw: yaw }), mats.runway));

  const m = new MeshBuilder();
  for (const s of [-1, 1]) box(m, -half, half, s * 2.16, s * 2.25, WHITE);
  for (const s of [-1, 1]) box(m, s * half, s * (half - 0.12), -2.25, 2.25, WHITE);

  // Centre line: 30 m dashes, 20 m gaps between the two designators
  const from = -half + R.thr06 + 7.6, to = half - R.thr24 - 7.6;
  const n = Math.floor((to - from + 2) / 5), pad = (to - from - (n * 5 - 2)) / 2;
  for (let i = 0; i < n; i++) box(m, from + pad + i * 5, from + pad + i * 5 + 3, -0.045, 0.045, WHITE);

  // Each end: s = +1 looks up runway 06, s = -1 up runway 24
  for (const [s, thr, stop, label] of [[1, R.thr06, R.stop06, "06"], [-1, R.thr24, R.stop24, "24"]]) {
    const at = (u) => s * (-half + thr + u);        // u: distance beyond the displaced threshold
    const side = (o) => s * o;                      // +o: right-hand side of a landing pilot
    box(m, at(-0.18), at(0), -2.25, 2.25, WHITE);
    for (let i = 0; i < 6; i++) {                   // 12 threshold stripes, 30 m
      for (const q of [-1, 1]) box(m, at(0.6), at(3.6), q * (0.18 + i * 0.335), q * (0.18 + i * 0.335 + 0.18), WHITE);
    }
    [...label].forEach((ch, k) => {                 // 9 m numerals enlarged slightly for legibility
      for (const [x0, y0, x1, y1] of DIGITS[ch]) {
        const w = 0.62, h = 1.5, x = -w - 0.14 + k * (w + 0.28);
        box(m, at(4.7 + y0 * h), at(4.7 + y1 * h), side(x + x0 * w), side(x + x1 * w), WHITE);
      }
    });
    for (let u = -thr + 2; u < -3; u += 5) box(m, at(u), at(u + 3), -0.045, 0.045, WHITE);
    for (const q of [-1, 1]) {
      for (const u of [15, 60, 75]) box(m, at(u), at(u + 2.25), q * 0.9, q * 1.2, WHITE);
      box(m, at(40), at(46), q * 0.9, q * 1.8, WHITE); // aiming point
    }
    // Yellow chevrons on the stopway
    const e = -s * half;
    for (let k = 0; k < 2; k++) {
      const tip = e - s * (0.7 + k * 2.4);
      for (const q of [-1, 1]) {
        const a = rwyToWorld(tip, 0), b = rwyToWorld(tip - s * 1.9, q * 1.9);
        const l = Math.hypot(b.x - a.x, b.z - a.z);
        m.rect((a.x + b.x) / 2, (a.z + b.z) / 2, (b.x - a.x) / l, (b.z - a.z) / l, l / 2, 0.05, 0, YELLOW);
      }
    }
  }
  parent.add(groundMesh(m.geometry(), mats.paint));
  parent.add(rubberMarks(half, R));
}

/** Tyre rubber in both touchdown zones: a soft dark streak over the paint. */
function rubberMarks(half, R) {
  const c = document.createElement("canvas");
  c.width = 64; c.height = 512;
  const g = c.getContext("2d");
  for (let i = 0; i < 260; i++) {
    const x = 32 + (hash(i) + hash(i + 0.5) - 1) * 26;
    const y = hash(i + 0.2) * 420, len = 40 + hash(i + 0.7) * 120;
    const a = 0.1 * Math.min(1, y / 60) * Math.max(0.15, 1 - y / 520);
    g.fillStyle = `rgba(22,28,46,${a + 0.03})`;
    g.fillRect(x, y, 1.5 + hash(i + 0.9) * 2, len);
  }
  const mat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false });
  const group = new THREE.Group();
  for (const [s, thr] of [[1, R.thr06], [-1, R.thr24]]) {
    const mid = rwyToWorld(s * (-half + thr + 50), 0);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 76), mat);
    mesh.rotation.x = -Math.PI / 2;
    const holder = new THREE.Group();
    holder.add(mesh);
    holder.position.set(mid.x, 0.01, mid.z);
    // plane +Y (texture top, start of streaks) points at -Z after the tilt: turn it back towards the threshold
    holder.rotation.y = Math.atan2(RWY_DIR.x * s, RWY_DIR.z * s);
    group.add(holder);
  }
  return group;
}

function buildTaxiMarkings(parent, mat) {
  const b = new MeshBuilder();
  for (const l of AIRFIELD.apronLanes) {            // service road edges painted on the apron
    const p = decode(l);
    if (lengths(p).at(-1) > 5) b.dashes(p, 0.05, 0, WHITE, 0.45, 0.45, 0);
  }
  for (const t of AIRFIELD.taxiLines) b.ribbon(decode(t.p), 0.085, 0, YELLOW);

  for (const s of AIRFIELD.stands) {
    const p = decode(s.p);
    b.ribbon(p, 0.075, 0, YELLOW);
    const e = p[p.length - 1];
    const h = (s.hdg * Math.PI) / 180;
    b.rect(e[0], e[1], Math.sin(h), -Math.cos(h), 0.05, 0.5, 0, YELLOW);
  }

  // Runway holding points: two solid and two dashed lines. Intermediate ones: a single dashed line.
  for (const h of AIRFIELD.holds) {
    const [x, z] = [h.p[0] / 100, h.p[1] / 100];
    const dx = Math.sin(h.a), dz = Math.cos(h.a);
    const line = (o, dashed) => {
      if (!dashed) return b.rect(x + dx * o, z + dz * o, -dz, dx, 1.3, 0.035, 0, YELLOW);
      for (let k = -4; k <= 4; k++) b.rect(x + dx * o - dz * k * 0.29, z + dz * o + dx * k * 0.29, -dz, dx, 0.085, 0.035, 0, YELLOW);
    };
    if (h.r) { line(-0.3, false); line(-0.14, false); line(0.02, true); line(0.18, true); } else line(0, true);
  }

  for (const [x, z, size] of AIRFIELD.crosses) {     // closed pavement
    const s = size / 100, c = s > 1 ? WHITE : YELLOW;
    for (const a of [0.55, 2.12]) b.rect(x / 100, z / 100, Math.sin(a), Math.cos(a), s, s * 0.11, 0, c);
  }
  parent.add(groundMesh(b.geometry(), mat));
}

/** Yellow number plate beside each stop line and the bare number at the start of the lead-in line. */
function standNumbers() {
  const list = AIRFIELD.stands;
  const cols = 8, rows = Math.ceil(list.length / cols) * 2, cw = 128, ch = 64;
  const c = document.createElement("canvas");
  c.width = cols * cw;
  c.height = rows * ch;
  const g = c.getContext("2d");
  g.font = "700 46px Archivo, Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  const pos = [], uv = [], nor = [], idx = [];
  const plate = (x, z, dx, dz, w, h, cx, cy) => {
    const rx = -dz, rz = dx, base = pos.length / 3; // (rx, rz): right-hand side when facing the stand
    for (const [u, v] of [[-1, 1], [1, 1], [1, -1], [-1, -1]]) {
      pos.push(x + rx * u * w + dx * v * h, 0, z + rz * u * w + dz * v * h);
      nor.push(0, 1, 0);
      uv.push((cx + (u + 1) / 2) / cols, 1 - (cy + (1 - v) / 2) / rows);
    }
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };
  list.forEach((s, i) => {
    const cx = i % cols, cy = Math.floor(i / cols) * 2;
    g.fillStyle = "#e9c43f";
    g.fillRect(cx * cw + 4, cy * ch + 4, cw - 8, ch - 8);
    g.fillStyle = "#22303d";
    g.fillText(s.id, (cx + 0.5) * cw, (cy + 0.55) * ch);
    g.fillStyle = "#d9c257";
    g.fillText(s.id, (cx + 0.5) * cw, (cy + 1.55) * ch);
    const p = decode(s.p), e = p[p.length - 1];
    const h = (s.hdg * Math.PI) / 180, dx = Math.sin(h), dz = -Math.cos(h);
    plate(e[0] + dx * 0.05 + dz * 0.92, e[1] + dz * 0.05 - dx * 0.92, dx, dz, 0.5, 0.25, cx, cy);
    plate(e[0] - dx * 5.4 - dz * 0.75, e[1] - dz * 5.4 + dx * 0.75, dx, dz, 0.62, 0.31, cx, cy + 1);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mesh = groundMesh(geo, new THREE.MeshLambertMaterial({ map: tex, transparent: true, side: THREE.DoubleSide }));
  mesh.material.depthTest = true; // see-through layers are drawn last, so aircraft must hide them
  return mesh;
}

/** Baggage carts, a tug and a belt loader parked beside the nose of every main stand. */
function buildStandEquipment(parent) {
  const b = new MeshBuilder();
  const box = (x, z, dx, dz, l, w, y0, y1, side, top) => {
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [x + dx * l * u - dz * w * v, z + dz * l * u + dx * w * v]);
    b.walls(ring, y0, y1, side);
    b.polygon([ring], y1, top);
  };
  const dark = rgb(0x37445a), pale = rgb(0xd9e0e6), blue = rgb(0x4d86ad), amber = rgb(0xe9b43c);
  const used = [];
  STANDS.forEach((s, i) => {
    if (used.some((u) => Math.hypot(u[0] - s.nose[0], u[1] - s.nose[1]) < 3)) return;
    used.push(s.nose);
    const h = (s.hdg * Math.PI) / 180, dx = Math.sin(h), dz = -Math.cos(h);
    const at = (fwd, right) => [s.nose[0] + dx * fwd - dz * right, s.nose[1] + dz * fwd + dx * right];
    for (let k = 0; k < 3; k++) {
      const [x, z] = at(-0.25 - k * 0.36, 1.02 + hash(i + k) * 0.04);
      box(x, z, dx, dz, 0.13, 0.08, 0.02, 0.06, dark, dark);
      box(x, z, dx, dz, 0.12, 0.075, 0.06, 0.19, pale, hash(i * 3 + k) > 0.5 ? blue : pale);
    }
    let [x, z] = at(0.16, 1.02);
    box(x, z, dx, dz, 0.13, 0.075, 0.02, 0.12, amber, amber);
    box(x, z, dx, dz, 0.05, 0.065, 0.12, 0.19, dark, pale);
    [x, z] = at(-0.62, 1.42);
    box(x, z, dx, dz, 0.3, 0.06, 0.03, 0.1, amber, dark);
  });
  const mesh = new THREE.Mesh(b.geometry(), new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
}

function buildLights(parent) {
  const R = AIRFIELD.runway;
  const half = RWY.lengthUnits / 2;
  const sets = { white: [], amber: [], green: [], red: [], blue: [] };
  const at = (list, a, o, y = 0.1) => {
    const p = rwyToWorld(a, o);
    list.push([p.x, y, p.z]);
  };
  for (let a = -half; a <= half; a += 6) {
    const amber = Math.abs(a) > half - 60;           // caution zone
    for (const s of [-2.55, 2.55]) at(amber ? sets.amber : sets.white, a, s);
  }
  for (const [s, thr] of [[1, R.thr06], [-1, R.thr24]]) {
    const e = -s * half;
    for (let o = -2.4; o <= 2.41; o += 0.4) {
      at(sets.green, e + s * thr, o);
      at(sets.red, e, o);
    }
    for (let i = 0; i < 4; i++) at(i < 2 ? sets.white : sets.red, e + s * (thr + 41), -s * (3.9 + i * 0.9), 0.14); // PAPI, left side
    for (let k = 1; k <= 30; k++) {                  // 900 m approach lighting, crossbars every 150 m
      const a = e + s * thr - s * k * 3;
      if (Math.abs(a) < half) continue;
      const bar = k % 5 === 0 ? 1 + k / 5 : 0;
      for (let o = -bar; o <= bar; o++) at(sets.white, a, o * 0.55, 0.16);
    }
  }
  const blue = AIRFIELD.blueLights;
  for (let i = 0; i < blue.length; i += 2) sets.blue.push([blue[i] / 100, 0.08, blue[i + 1] / 100]);

  const out = [];
  const add = (list, color, size, day) => out.push({ mat: addLamps(parent, list, color, size), day });
  add(sets.white, 0xfff3d0, 0.24, 0.35);
  add(sets.amber, 0xffb338, 0.24, 0.35);
  add(sets.green, 0x3df0a4, 0.24, 0.45);
  add(sets.red, 0xff6a5e, 0.24, 0.45);
  add(sets.blue, 0x35c9e8, 0.18, 0.2);
  return out;
}

function buildWindsocks(parent) {
  const swivels = [];
  const pole = new THREE.MeshLambertMaterial({ color: 0xedf2f7 });
  const bands = [0xf97316, 0xf8fafc].map((color) => new THREE.MeshLambertMaterial({ color }));
  for (const [x, z] of decode(AIRFIELD.windsocks)) {
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 1.3, 6), pole);
    mast.position.set(x, 0.65, z);
    mast.castShadow = true;
    const swivel = new THREE.Group();
    swivel.position.set(x, 1.27, z);
    const cone = new THREE.Group();
    for (let k = 0; k < 5; k++) {
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.15 - k * 0.018, 0.168 - k * 0.018, 0.2, 8, 1, true), bands[k % 2]);
      seg.rotation.x = Math.PI / 2;
      seg.position.z = 0.12 + k * 0.2;
      cone.add(seg);
    }
    swivel.add(cone);
    parent.add(mast, swivel);
    swivels.push({ swivel, cone });
  }
  return swivels;
}
