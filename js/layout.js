import { decode } from "./meshbuilder.js";

/**
 * Surveyed EGPH airfield layout (assets/edi_airfield.json, built by tools/build_world_data.py)
 * and taxi routing over the real taxiway centrelines.
 */
export const AIRFIELD = await (async () => {
  const res = await fetch("./assets/edi_airfield.json");
  if (!res.ok) throw new Error(`Could not load the airfield layout (HTTP ${res.status})`);
  return res.json();
})();

const TAXI = 0, RUNWAY = 1, STAND = 2;
export const GRAPH_KINDS = { TAXI, RUNWAY, STAND };

const NODES = decode(AIRFIELD.graph.nodes);
const ADJ = NODES.map(() => []);
const EDGES = [];
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (const [x, z] of NODES) {
  if (x < minX) minX = x;
  if (x > maxX) maxX = x;
  if (z < minZ) minZ = z;
  if (z > maxZ) maxZ = z;
}
for (const [a, b, kind] of AIRFIELD.graph.edges) {
  const ax = NODES[a][0], az = NODES[a][1], bx = NODES[b][0], bz = NODES[b][1];
  const len = Math.hypot(bx - ax, bz - az);
  if (len < 1e-6) continue;
  const dx = (bx - ax) / len, dz = (bz - az) / len;
  const id = EDGES.length;
  EDGES.push({
    id, a, b, kind, len, dx, dz,
    minX: Math.min(ax, bx), maxX: Math.max(ax, bx),
    minZ: Math.min(az, bz), maxZ: Math.max(az, bz),
  });
  ADJ[a].push({ edgeId: id, to: b, kind, len, dx, dz });
  ADJ[b].push({ edgeId: id, to: a, kind, len, dx: -dx, dz: -dz });
}

export const GRAPH = {
  nodes: NODES,
  edges: EDGES,
  adj: ADJ,
  bounds: { minX, maxX, minZ, maxZ },
};

/** Every painted stand on the airfield, used for snapping parked live aircraft. */
export const ALL_STANDS = AIRFIELD.stands.map((s) => {
  const p = decode(s.p);
  const nose = p[p.length - 1];
  const r = (s.hdg * Math.PI) / 180;
  const dir = [Math.sin(r), -Math.cos(r)];
  let edgeId = -1;
  if (s.node >= 0) {
    const e = ADJ[s.node].find((x) => x.kind === STAND) || ADJ[s.node][0];
    if (e) edgeId = e.edgeId;
  }
  return { id: s.id, node: s.node, nose, hdg: s.hdg, dir, edgeId };
});

// Stands used by the simulator: on the taxi graph, and with overlapping alternates
// (16A/16B, 310R, 312L ...) reduced to one, because only one can be occupied at a time.
const CARGO = new Set(["210", "211", "212"]);
const HEAVY = new Set(["12", "15", "16", "17", "19", "20"]);

export const STANDS = [];
for (const s of AIRFIELD.stands) {
  if (s.node < 0 || (!/^\d+$/.test(s.id) && s.id !== "1A" && s.id !== "1B")) continue;
  const p = decode(s.p);
  const nose = p[p.length - 1];
  const n = Number.parseInt(s.id, 10);
  if (s.id === "18" || STANDS.some((o) => Math.hypot(o.nose[0] - nose[0], o.nose[1] - nose[1]) < 3.2)) continue;
  STANDS.push({
    id: s.id, node: s.node, nose, hdg: s.hdg,
    cargo: CARGO.has(s.id),
    heavy: HEAVY.has(s.id),
    main: n <= 34 || (n >= 99 && n <= 106),
  });
}

/** Unit vector the nose points to on a stand. */
export function standDir(stand) {
  const r = (stand.hdg * Math.PI) / 180;
  return [Math.sin(r), -Math.cos(r)];
}

/** Node of the runway centreline closest to a world position. */
function runwayNode(x, z) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < NODES.length; i++) {
    if (!ADJ[i].some((e) => e.kind === RUNWAY)) continue;
    const d = Math.hypot(NODES[i][0] - x, NODES[i][1] - z);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

class Heap {
  constructor() { this.a = []; }
  push(k, v) {
    const a = this.a;
    let i = a.push([k, v]) - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        let m = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < a.length && a[c][0] < a[m][0]) m = c;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

/**
 * Shortest taxi route that an aircraft can actually steer: states are directed edges and
 * turns sharper than ~60 degrees are refused, except where a stand lead-in line meets the taxiway.
 * @returns {number[]|null} node indices
 */
function route(from, to, { startDir = null, avoidStandsExcept = null } = {}) {
  const best = new Map();
  const prev = new Map();
  const heap = new Heap();
  const relax = (cost, a, e, parent) => {
    const key = a * 100000 + e.to;
    if (cost < (best.get(key) ?? Infinity)) {
      best.set(key, cost);
      prev.set(key, parent);
      heap.push(cost, { key, a, b: e.to, kind: e.kind });
    }
  };
  const costOf = (e) => {
    if (e.kind === STAND) return e.len * 1.5;
    return e.kind === RUNWAY ? e.len * 40 : e.len;
  };
  for (const e of ADJ[from]) {
    if (startDir) {
      const dx = (NODES[e.to][0] - NODES[from][0]) / e.len, dz = (NODES[e.to][1] - NODES[from][1]) / e.len;
      if (dx * startDir[0] + dz * startDir[1] < 0.5) continue;
    }
    relax(costOf(e), from, e, null);
  }
  while (heap.size) {
    const [cost, s] = heap.pop();
    if (cost > best.get(s.key)) continue;
    if (s.b === to) {
      const nodes = [s.b];
      for (let k = s.key; k !== null; k = prev.get(k)) nodes.push(Math.floor(k / 100000));
      return nodes.reverse();
    }
    const a = NODES[s.a], b = NODES[s.b];
    const l0 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const e of ADJ[s.b]) {
      if (e.to === s.a) continue;
      const c = NODES[e.to];
      const dot = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (l0 * e.len);
      const viaStand = e.kind === STAND || s.kind === STAND;
      if (dot < (viaStand ? -0.75 : 0.5)) continue;
      if (e.kind === STAND && avoidStandsExcept !== null && s.kind !== STAND && e.to !== avoidStandsExcept
          && !leadsTo(s.b, e.to, avoidStandsExcept)) continue;
      relax(cost + costOf(e) + (1 - dot) * 2, s.b, e, s.key);
    }
  }
  return null;
}

/** Does the stand line starting node -> next end at `target`? */
function leadsTo(node, next, target) {
  let a = node, b = next;
  for (let i = 0; i < 40; i++) {
    if (b === target) return true;
    const e = ADJ[b].find((x) => x.kind === STAND && x.to !== a);
    if (!e) return false;
    a = b;
    b = e.to;
  }
  return false;
}

const toPts = (nodes) => nodes.map((n) => NODES[n]);

/** Round corners of a polyline with quadratic curves so aircraft turn instead of pivoting. */
export function roundCorners(pts, radius = 1.6) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], p = pts[i], b = pts[i + 1];
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    if (la < 1e-6 || lb < 1e-6) continue;
    const dot = ((p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1])) / (la * lb);
    if (dot > 0.94) { out.push(p); continue; }
    const ra = Math.min(radius, la * 0.48), rb = Math.min(radius, lb * 0.48);
    const s = [p[0] + ((a[0] - p[0]) / la) * ra, p[1] + ((a[1] - p[1]) / la) * ra];
    const e = [p[0] + ((b[0] - p[0]) / lb) * rb, p[1] + ((b[1] - p[1]) / lb) * rb];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, u = 1 - t;
      out.push([u * u * s[0] + 2 * u * t * p[0] + t * t * e[0], u * u * s[1] + 2 * u * t * p[1] + t * t * e[1]]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

const RW = AIRFIELD.runway;
const rwLen = Math.hypot(RW.b[0] - RW.a[0], RW.b[1] - RW.a[1]);
const DIR06 = [(RW.b[0] - RW.a[0]) / rwLen, (RW.b[1] - RW.a[1]) / rwLen];
const DIR24 = [-DIR06[0], -DIR06[1]];
const onRunway = (d) => [RW.a[0] + DIR06[0] * d, RW.a[1] + DIR06[1] * d];

// Runway nodes where the turn-offs meet the centreline. Landings on 24 vacate at B, landings on
// 06 at C; departures use the full length from D (24) and from the 06 end of Alpha.
const EXIT_NODES = { "24": exitNodes(46, 72), "06": exitNodes(178, 200) };
const LINEUP_NODES = { "24": runwayNode(...onRunway(rwLen - 5)), "06": runwayNode(...onRunway(5)) };

function exitNodes(from, to) {
  const out = [];
  for (let i = 0; i < NODES.length; i++) {
    if (!ADJ[i].some((e) => e.kind === RUNWAY) || !ADJ[i].some((e) => e.kind === TAXI)) continue;
    const d = (NODES[i][0] - RW.a[0]) * DIR06[0] + (NODES[i][1] - RW.a[1]) * DIR06[1];
    if (d > from && d < to) out.push(i);
  }
  return out;
}

// Leave out stands that the surveyed centrelines do not connect to both runway ends
for (let i = STANDS.length - 1; i >= 0; i--) {
  const ok = ["24", "06"].every((r) => arrivalPath(r, STANDS[i]) && departurePath(r, STANDS[i]));
  if (!ok) STANDS.splice(i, 1);
}

/** Taxi-in path from the runway to a stand, as [x, z] points starting on the centreline. */
export function arrivalPath(runway, stand) {
  const startDir = runway === "24" ? DIR24 : DIR06;
  let best = null;
  for (const n of EXIT_NODES[runway]) {
    const r = route(n, stand.node, { startDir, avoidStandsExcept: stand.node });
    if (!r) continue;
    const pts = toPts(r);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (!best || len < best.len) best = { len, pts };
  }
  return best && best.pts;
}

/**
 * Departure from a stand: `push` is driven tail first (stand -> taxiway -> a little past the
 * junction), `taxi` leads from there to the line-up point on the runway.
 */
export function departurePath(runway, stand) {
  const r = route(stand.node, LINEUP_NODES[runway], { avoidStandsExcept: stand.node });
  if (!r) return null;
  let j = 0; // index of the node where the lead-in line meets the taxiway
  while (j < r.length - 1 && ADJ[r[j]].find((e) => e.to === r[j + 1])?.kind === STAND) j++;
  const junction = r[j], next = r[Math.min(j + 1, r.length - 1)];

  // Continue the pushback along the taxiway, away from the direction the aircraft will taxi.
  const back = [];
  let a = next, b = junction, len = 0;
  while (len < 5) {
    const pa = NODES[a], pb = NODES[b];
    const l0 = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1;
    let pick = null, pd = 0.8;
    for (const e of ADJ[b]) {
      if (e.kind !== TAXI || e.to === a) continue;
      const c = NODES[e.to];
      const dot = ((pb[0] - pa[0]) * (c[0] - pb[0]) + (pb[1] - pa[1]) * (c[1] - pb[1])) / (l0 * e.len);
      if (dot > pd) { pd = dot; pick = e; }
    }
    if (!pick) break;
    const c = NODES[pick.to];
    const take = Math.min(1, (5 - len) / pick.len);
    back.push([pb[0] + (c[0] - pb[0]) * take, pb[1] + (c[1] - pb[1]) * take]);
    len += pick.len * take;
    a = b;
    b = pick.to;
  }
  const lead = toPts(r.slice(0, j + 1));
  const onward = toPts(r.slice(j));
  return {
    push: roundCorners([...lead, ...back], 2.2),
    taxi: back.length ? [...[...back].reverse(), ...onward] : onward,
  };
}
