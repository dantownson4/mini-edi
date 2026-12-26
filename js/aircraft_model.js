import * as THREE from "three";
import { MeshBuilder, rgb } from "./meshbuilder.js";
import { classifyAircraft } from "./config.js";

/**
 * Aircraft drawn at true size from a small table of published dimensions, with the livery painted
 * on a texture wrapped around the fuselage. Local axes: +Z nose, +Y up, +X port (left) wing.
 */

// type: [length m, span m, fuselage diameter m, layout]
//   layout: j2/j4 jets under the wing, r2 rear engines with T-tail, p2 turboprop with high wing,
//   l1 light single, l2 light twin
const TYPES = {
  A318: [31.4, 34.1, 3.95, "j2"], A319: [33.8, 35.8, 3.95, "j2"], A19N: [33.8, 35.8, 3.95, "j2"], A320: [37.6, 35.8, 3.95, "j2"],
  A20N: [37.6, 35.8, 3.95, "j2"], A321: [44.5, 35.8, 3.95, "j2"], A21N: [44.5, 35.8, 3.95, "j2"],
  B737: [33.6, 35.8, 3.76, "j2"], B738: [39.5, 35.8, 3.76, "j2"], B739: [42.1, 35.8, 3.76, "j2"], B37M: [35.6, 35.9, 3.76, "j2"],
  B38M: [39.5, 35.9, 3.76, "j2"], B39M: [42.2, 35.9, 3.76, "j2"], B752: [47.3, 38.1, 3.76, "j2"], B753: [54.4, 38.1, 3.76, "j2"],
  B762: [48.5, 47.6, 5.03, "j2"], B763: [54.9, 47.6, 5.03, "j2"], B764: [61.4, 51.9, 5.03, "j2"], B772: [63.7, 60.9, 6.2, "j2"],
  B77L: [63.7, 64.8, 6.2, "j2"], B77W: [73.9, 64.8, 6.2, "j2"], B788: [56.7, 60.1, 5.8, "j2"], B789: [62.8, 60.1, 5.8, "j2"],
  B78X: [68.3, 60.1, 5.8, "j2"], A306: [54.1, 44.8, 5.64, "j2"], A332: [58.8, 60.3, 5.64, "j2"], A333: [63.7, 60.3, 5.64, "j2"],
  A338: [58.8, 64, 5.64, "j2"], A339: [63.7, 64, 5.64, "j2"], A343: [63.7, 60.3, 5.64, "j4"], A346: [75.4, 63.5, 5.64, "j4"],
  A359: [66.8, 64.8, 5.96, "j2"], A35K: [73.8, 64.8, 5.96, "j2"], A388: [72.7, 79.8, 7.1, "j4"], B744: [70.7, 64.4, 6.5, "j4"],
  B748: [76.3, 68.4, 6.5, "j4"], BCS1: [35, 35.1, 3.7, "j2"], BCS3: [38.7, 35.1, 3.7, "j2"],
  E170: [29.9, 26, 3.1, "j2"], E75L: [31.7, 28.7, 3.1, "j2"], E75S: [31.7, 26, 3.1, "j2"], E190: [36.2, 28.7, 3.1, "j2"],
  E195: [38.7, 28.7, 3.1, "j2"], E290: [36.2, 33.7, 3.1, "j2"], E295: [41.5, 35.1, 3.1, "j2"],
  E135: [26.3, 20, 2.3, "r2"], E145: [29.9, 20, 2.3, "r2"], CRJ7: [32.5, 23.2, 2.7, "r2"], CRJ9: [36.2, 24.9, 2.7, "r2"], CRJX: [39.1, 26.2, 2.7, "r2"],
  GLF5: [29.4, 28.5, 2.4, "r2"], GLF6: [30.4, 30.4, 2.6, "r2"], GLEX: [30.3, 28.7, 2.7, "r2"], CL60: [20.9, 19.6, 2.7, "r2"], CL35: [20.9, 21, 2.2, "r2"],
  C56X: [16, 17.2, 1.7, "r2"], C68A: [19, 22, 1.95, "r2"], C25A: [14.5, 15.2, 1.5, "r2"], C25B: [15.6, 16.3, 1.5, "r2"], E55P: [15.9, 16.2, 1.7, "r2"],
  F2TH: [20.2, 19.3, 2.3, "r2"], FA7X: [23.2, 26.2, 2.3, "r2"], LJ45: [17.6, 14.6, 1.6, "r2"], H25B: [15.6, 15.7, 1.9, "r2"],
  AT43: [22.7, 24.6, 2.87, "p2"], AT45: [22.7, 24.6, 2.87, "p2"], AT46: [22.7, 24.6, 2.87, "p2"], AT72: [27.2, 27.1, 2.87, "p2"], AT75: [27.2, 27.1, 2.87, "p2"],
  AT76: [27.2, 27.1, 2.87, "p2"], DH8A: [22.3, 25.9, 2.7, "p2"], DH8C: [25.7, 27.4, 2.7, "p2"], DH8D: [32.8, 28.4, 2.7, "p2"], SF34: [19.7, 21.4, 2.3, "l2"],
  D228: [16.6, 17, 1.6, "p2"], BN2P: [10.9, 14.9, 1.3, "p2"], JS41: [19.3, 18.3, 2, "l2"], B190: [17.6, 17.7, 1.7, "l2"], B350: [14.2, 17.7, 1.6, "l2"],
  BE20: [13.4, 16.6, 1.6, "l2"], S200: [13.4, 16.6, 1.6, "l2"], DA42: [8.6, 13.4, 1.2, "l2"],
  PC12: [14.4, 16.3, 1.6, "l1"], C208: [11.5, 15.9, 1.6, "l1"], C172: [8.3, 11, 1.15, "l1"], C152: [7.3, 10.2, 1.1, "l1"], PA28: [7.2, 9.2, 1.1, "l1"], DA40: [8, 11.9, 1.1, "l1"],
};
const FALLBACK = { widebody: TYPES.B789, prop: TYPES.AT76, narrowbody: TYPES.A320 };

const cache = new Map();

export function buildAircraft(typeCode, category, livery) {
  const type = (typeCode || "").toUpperCase();
  const kind = classifyAircraft(type, category);
  const key = `${type}|${kind}|${livery.code}|${livery.tail}|${livery.accent}`;
  if (!cache.has(key)) cache.set(key, kind === "heli" ? helicopterParts(livery) : planeParts(TYPES[type] || (category === "A1" ? TYPES.C172 : FALLBACK[kind]), livery));
  const parts = cache.get(key);

  const mesh = new THREE.Group();
  for (const [geo, mat] of parts.meshes) {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    mesh.add(m);
  }
  const rotors = parts.rotors.map(({ pos, axis, size, speed }) => {
    const g = new THREE.Group();
    for (const a of [0, Math.PI / 2]) {
      const blade = new THREE.Mesh(axis === "y" ? BLADE_FLAT : BLADE_UP, BLADE_MAT);
      blade.scale.set(size, size, size);
      blade.rotation[axis] = a;
      g.add(blade);
    }
    g.position.set(...pos);
    mesh.add(g);
    return { mesh: g, axis, speed };
  });

  const lamp = (color, pos, size = 0.045) => {
    const m = new THREE.Mesh(LAMP, new THREE.MeshBasicMaterial({ color }));
    m.scale.setScalar(size);
    m.position.set(...pos);
    mesh.add(m);
    return m;
  };
  const { tip, length, y } = parts;
  lamp(0xff3b3b, tip);
  lamp(0x35ff86, [-tip[0], tip[1], tip[2]]);
  return {
    mesh, rotors, length, span: tip[0] * 2, kind,
    strobes: [lamp(0xffffff, [tip[0], tip[1], tip[2] - 0.05], 0.06), lamp(0xffffff, [-tip[0], tip[1], tip[2] - 0.05], 0.06)],
    beacon: lamp(0xff3030, [0, y + parts.radius * 1.05, 0], 0.05),
    landingLight: lamp(0xfff6d8, [0, y - parts.radius * 0.7, length * 0.42], 0.06),
  };
}

const LAMP = new THREE.SphereGeometry(1, 6, 5);
const BLADE_FLAT = new THREE.BoxGeometry(1, 0.012, 0.035);
const BLADE_UP = new THREE.BoxGeometry(1, 0.05, 0.012);
const BLADE_MAT = new THREE.MeshLambertMaterial({ color: 0x3a4660 });

const lambert = (o) => new THREE.MeshLambertMaterial(o);
const PAINT = lambert({ vertexColors: true, side: THREE.DoubleSide });

// Fuselage outline: [distance from the nose, radius, height of the centre line], all relative
const PROFILE = [
  [0, 0.03, -0.3], [0.006, 0.24, -0.27], [0.02, 0.45, -0.19], [0.045, 0.68, -0.1], [0.075, 0.86, -0.03], [0.11, 0.97, 0], [0.15, 1, 0],
  [0.4, 1, 0], [0.65, 1, 0], [0.74, 0.92, 0.07], [0.82, 0.74, 0.2], [0.9, 0.5, 0.36], [0.96, 0.29, 0.5], [1, 0.08, 0.58],
];

function planeParts([lengthM, spanM, diaM, layout], livery) {
  const L = lengthM / 10, half = spanM / 20, R = diaM / 20;
  const prop = layout === "p2", light = layout[0] === "l", rear = layout === "r2", wide = diaM > 5;
  const highWing = prop || layout === "l1";
  const gear = prop ? 0.06 : light ? 0.05 : wide ? 0.2 : rear ? 0.07 : 0.13;
  const y = gear + R + (prop || rear || light ? 0.02 : 0.06);
  const zAt = (f) => L * (0.5 - f);

  // Fuselage: rings along the profile; u runs nose to tail, v from the top over port and belly
  const pos = [], uv = [], idx = [], N = 20;
  for (const [f, r, lift] of PROFILE) {
    for (let k = 0; k <= N; k++) {
      const a = (k / N) * Math.PI * 2;
      pos.push(Math.sin(a) * R * r, y + lift * R + Math.cos(a) * R * r, zAt(f));
      uv.push(f, 1 - k / N);
    }
  }
  for (let i = 0; i < PROFILE.length - 1; i++) {
    for (let k = 0; k < N; k++) {
      const a = i * (N + 1) + k, b = a + N + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const body = new THREE.BufferGeometry();
  body.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  body.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  body.setIndex(idx);
  body.computeVertexNormals();

  const b = new MeshBuilder();
  const wing = rgb(0xd3dbe3), flap = rgb(0xaebac7), dark = rgb(0x2e3b52), metal = rgb(0xc2ccd6);
  const accent = color(livery.accent), tail = color(livery.tail || livery.accent), white = rgb(0xf3f5f7);

  // Flat slab between a top outline of [x, z] points at given heights
  const slab = (pts, ys, t, c) => {
    b.quad(...pts.map(([x, z], i) => [x, ys[i] + t, z]), c);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      b.quad([pts[i][0], ys[i], pts[i][1]], [pts[j][0], ys[j], pts[j][1]], [pts[j][0], ys[j] + t, pts[j][1]], [pts[i][0], ys[i] + t, pts[i][1]], c);
    }
  };

  // Wings
  const wy = highWing ? y + R * 0.82 : y - R * 0.55;
  const straight = prop || light;
  const root = straight ? spanM * 0.0098 + 0.03 : L * (wide ? 0.2 : 0.185);
  const zLe = zAt(prop ? 0.4 : light ? 0.33 : rear ? 0.45 : 0.345);      // leading edge at the root
  const sweep = straight ? 0.03 : half * (wide ? 0.62 : 0.5);
  const rise = straight ? 0.02 * half : 0.09 * half;
  const tipChord = root * (straight ? 0.55 : 0.24);
  const kx = half * 0.34, kz = zLe - sweep * 0.36;                        // trailing edge kink
  const chordK = straight ? root * 0.94 : root * 0.62;
  for (const s of [-1, 1]) {
    const yk = wy + rise * 0.34, yt = wy + rise, t = 0.035;
    slab([[0, zLe + 0.05], [s * kx, kz], [s * kx, kz - chordK], [0, zLe - root]], [wy, yk, yk, wy], t, wing);
    slab([[s * kx, kz], [s * half, zLe - sweep], [s * half, zLe - sweep - tipChord], [s * kx, kz - chordK]], [yk, yt, yt, yk], t, wing);
    // flaps and slats as painted strips just above the surface
    const e = 0.004 + t;
    b.quad([s * R, wy + e, zLe - root * 0.98], [s * kx, yk + e, kz - chordK * 0.98], [s * kx, yk + e, kz - chordK * 0.78], [s * R, wy + e, zLe - root * 0.8], flap);
    b.quad([s * kx, yk + e, kz - chordK * 0.98], [s * half * 0.72, wy + rise * 0.72 + e, zLe - sweep * 0.73 - tipChord * 1.5], [s * half * 0.72, wy + rise * 0.72 + e, zLe - sweep * 0.73 - tipChord * 1.18], [s * kx, yk + e, kz - chordK * 0.78], flap);
    if (!straight) {                                                      // upturned wing tip in the airline's colour
      const x = s * half, z = zLe - sweep;
      b.quad([x, yt, z], [x, yt, z - tipChord], [x + s * 0.03, yt + 0.22, z - tipChord * 1.35], [x + s * 0.03, yt + 0.22, z - tipChord * 0.75], wide ? wing : accent);
    }
  }

  // Tail
  const zf = zAt(0.86), fin = R * (prop ? 2.5 : light ? 2 : wide ? 2.7 : 3), chord = L * 0.13;
  const tTail = prop || rear || layout === "l2";
  const ft = 0.018, top = y + R * 0.7 + fin;
  const finShape = [[y + R * 0.55, zf + chord * 0.75], [top, zf - chord * 0.45], [top, zf - chord * 0.92], [y + R * 0.7, zf - chord * 0.5]];
  // The fin is seen almost edge-on from above, so it is lit like an upward face to show its colours
  const finSide = (s, pts, off, c) => {
    const v = pts.map(([yy, z]) => b.vert(s * (ft + off), yy, z, s * 0.35, 0.93, 0, c));
    b.idx.push(v[0], v[1], v[2], v[0], v[2], v[3]);
  };
  for (const s of [-1, 1]) finSide(s, finShape, 0, tail);
  b.quad([-ft, ...finShape[0]], [ft, ...finShape[0]], [ft, ...finShape[1]], [-ft, ...finShape[1]], tail);
  b.quad([-ft, ...finShape[1]], [ft, ...finShape[1]], [ft, ...finShape[2]], [-ft, ...finShape[2]], tail);
  if (livery.stripe) {
    const m = (p, q, k) => [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
    const [A, B, C, D] = finShape, st = color(livery.stripe);
    for (const s of [-1, 1]) finSide(s, [m(A, B, 0.35), m(A, B, 0.55), m(D, C, 0.62), m(D, C, 0.42)], 0.004, st);
  }
  const sy = tTail ? top - 0.02 : y + R * 0.45, sz = tTail ? zf - chord * 0.35 : zf - chord * 0.05;
  const sHalf = half * (straight ? 0.29 : rear ? 0.36 : 0.35), sc = chord * (prop ? 0.55 : 0.72);
  for (const s of [-1, 1]) {
    slab([[0, sz], [s * sHalf, sz - (straight ? 0.03 : sHalf * 0.55)], [s * sHalf, sz - (straight ? 0.03 : sHalf * 0.55) - sc * 0.45], [0, sz - sc]],
      [sy, sy + 0.03, sy + 0.03, sy], 0.02, wing);
  }

  // Engines
  const rotors = [];
  const nacelle = (x, ey, z, r, len, c) => {
    const rings = [[0, 0.86], [0.12, 1], [0.55, 1], [1, 0.62]], n = 12;
    for (let i = 0; i < rings.length - 1; i++) {
      const [f0, r0] = rings[i], [f1, r1] = rings[i + 1];
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
        const p = (f, q, a) => [x + Math.sin(a) * r * q, ey + Math.cos(a) * r * q, z - f * len];
        const nn = [Math.sin((a0 + a1) / 2), Math.cos((a0 + a1) / 2), 0];
        const v = [p(f0, r0, a0), p(f0, r0, a1), p(f1, r1, a1), p(f1, r1, a0)].map((q) => b.vert(...q, ...nn, i ? c : metal));
        b.idx.push(v[0], v[1], v[2], v[0], v[2], v[3]);
      }
    }
    for (const [f, q, c2] of [[0.03, 0.8, dark], [0.97, 0.5, dark]]) {
      const o = b.vert(x, ey, z - f * len, 0, 0, f < 0.5 ? 1 : -1, c2);
      for (let k = 0; k <= n; k++) {
        const a = (k / n) * Math.PI * 2;
        b.vert(x + Math.sin(a) * r * q, ey + Math.cos(a) * r * q, z - f * len, 0, 0, f < 0.5 ? 1 : -1, c2);
      }
      for (let k = 0; k < n; k++) b.idx.push(o, o + 1 + k, o + 2 + k);
    }
  };
  const cowl = livery.belly && livery.belly !== "#f1f5f9" && livery.belly !== "#e2e8f0" ? color(livery.belly) : white;
  if (layout === "j2" || layout === "j4") {
    const er = wide ? 0.17 : R * 0.56, el = wide ? 0.62 : 0.43;
    for (const f of layout === "j4" ? [0.34, 0.62] : [wide ? 0.31 : 0.32]) {
      for (const s of [-1, 1]) nacelle(s * half * f, wy + rise * f - er * 0.72, zLe - sweep * f + el * 0.78, er, el, cowl);
    }
  } else if (rear) {
    for (const s of [-1, 1]) nacelle(s * (R + 0.1), y + R * 0.4, zAt(0.7), R * 0.5, L * 0.13, white);
  } else if (layout !== "l1") {
    for (const s of [-1, 1]) {
      const x = s * half * 0.3, z = zLe + 0.24;
      nacelle(x, wy - 0.02, z, prop ? 0.075 : 0.055, 0.55, white);
      rotors.push({ pos: [x, wy - 0.02, z + 0.02], axis: "z", size: prop ? 0.39 : 0.26, speed: 26 * s });
    }
  } else rotors.push({ pos: [0, y - R * 0.25, L / 2 + 0.01], axis: "z", size: 0.2, speed: 26 });

  // Wheels
  const wheel = (x, z, r) => {
    const ring = [[x - 0.02, z - r], [x + 0.02, z - r], [x + 0.02, z + r], [x - 0.02, z + r]];
    b.walls(ring, 0, gear + 0.05, dark);
  };
  wheel(0, zAt(0.13), 0.035);
  for (const s of [-1, 1]) wheel(s * Math.max(R * 0.8, half * 0.15), zLe - root * 0.75, wide ? 0.09 : 0.05);

  return {
    meshes: [[body, lambert({ map: liveryTexture(livery, L, R, light) })], [b.geometry(), PAINT]],
    rotors, length: L, radius: R, y,
    tip: [half, wy + rise + 0.05, zLe - sweep - tipChord * 0.4],
  };
}

function color(css) {
  const c = new THREE.Color(css || "#0284c7");
  return [c.r, c.g, c.b];
}

/** Unrolled fuselage skin: windows, doors, cockpit, belly colour and the airline's name on both sides. */
function liveryTexture(livery, L, R, light) {
  const W = 2048, H = 512, ringLen = 2 * Math.PI * R;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  const X = (units) => (units / L) * W;                // along the fuselage
  const Y = (turn) => turn * H;                        // 0 top, 0.25 port side, 0.5 belly, 0.75 starboard side
  const h = (units) => (units / ringLen) * H;

  g.fillStyle = livery.body || "#ffffff";
  g.fillRect(0, 0, W, H);
  g.fillStyle = livery.belly || "#e2e8f0";
  g.fillRect(0, Y(0.345), W, Y(0.31));
  if (livery.stripe) {
    g.fillStyle = livery.stripe;
    g.fillRect(0, Y(0.325), W, Y(0.02));
    g.fillRect(0, Y(0.655), W, Y(0.02));
  }
  g.fillStyle = "rgba(60,80,110,0.13)";                // panel joints
  for (let u = 0.1; u < 0.95; u += 0.085) g.fillRect(u * W, 0, 2, H);
  g.fillRect(0, 0, W, 2);

  if (!light) {
    g.fillStyle = "#33435c";
    for (const v of [0.215, 0.785]) {
      for (let u = X(0.13 * L); u < X(0.8 * L); u += X(0.055)) g.fillRect(u, Y(v) - h(0.017), X(0.022), h(0.034));
    }
    g.strokeStyle = "rgba(52,68,96,0.75)";
    g.lineWidth = 3;
    for (const u of [0.115, 0.83]) for (const v of [0.225, 0.775]) g.strokeRect(u * W, Y(v) - h(0.09), X(0.085), h(0.18));
  }
  g.fillStyle = "#26344b";                             // cockpit windows
  for (const side of [0.115, 0.885]) {
    const y = Y(side), d = Y(0.075);
    g.beginPath();
    g.moveTo(W * 0.024, y - d); g.lineTo(W * 0.045, y - d);
    g.lineTo(W * 0.052, y + d); g.lineTo(W * 0.026, y + d);
    g.fill();
  }

  // Titles high on the shoulders, where the map view shows them
  const name = livery.short || livery.name.replace(/(?<!British) (Airways|Air Lines|Airlines|UK|Europe|Swiss|Express|Royal Dutch|Scandinavian|SE)$/i, "").replace(/\.com$/, "");
  const known = !/^Flight |General Aviation/.test(livery.name);
  if (known) {
    const px = Math.min(h(R * 0.85), 104);
    const lum = new THREE.Color(livery.body || "#fff");
    const pale = lum.r * 0.3 + lum.g * 0.6 + lum.b * 0.1 > 0.45;
    g.fillStyle = pale ? (livery.accent || "#22303d") : "#ffffff";
    if (livery.body === livery.accent) g.fillStyle = "#ffffff";
    g.font = `800 italic ${px}px Archivo, Arial, sans-serif`;
    g.textBaseline = "middle";
    g.textAlign = "left";
    const stretch = (X(1) / h(1));                     // texture pixels are not square on the model
    for (const starboard of [false, true]) {
      g.save();
      if (starboard) { g.translate(W * 0.39, Y(0.875)); g.rotate(Math.PI); g.textAlign = "left"; } else g.translate(W * 0.155, Y(0.125));
      g.scale(stretch, 1);
      g.fillText(name, 0, 0, (W * 0.24) / stretch);
      g.restore();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.wrapT = THREE.RepeatWrapping;
  return t;
}

function helicopterParts(livery) {
  const b = new MeshBuilder();
  const body = color(livery.accent), glass = rgb(0x2c4a63), dark = rgb(0x2e3b52), white = rgb(0xf0f3f5);
  const box = (w, z0, z1, y0, y1, c) => {
    const ring = [[-w, z0], [w, z0], [w, z1], [-w, z1]];
    b.walls(ring, y0, y1, c);
    b.polygon([ring], y1, c);
  };
  box(0.095, -0.22, 0.24, 0.07, 0.27, body);
  box(0.08, 0.24, 0.36, 0.08, 0.2, glass);
  box(0.06, -0.12, 0.12, 0.27, 0.32, white);
  box(0.025, -0.78, -0.22, 0.18, 0.24, body);
  box(0.012, -0.86, -0.74, 0.16, 0.42, white);
  box(0.13, -0.68, -0.62, 0.2, 0.215, white);
  for (const s of [-1, 1]) b.walls([[s * 0.1 - 0.01, -0.2], [s * 0.1 + 0.01, -0.2], [s * 0.1 + 0.01, 0.25], [s * 0.1 - 0.01, 0.25]], 0, 0.02, dark);
  return {
    meshes: [[b.geometry(), PAINT]],
    rotors: [{ pos: [0, 0.36, 0], axis: "y", size: 1.05, speed: 24 }],
    length: 1.2, radius: 0.12, y: 0.18, tip: [0.13, 0.2, -0.65],
  };
}
