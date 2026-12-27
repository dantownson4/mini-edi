import { ALL_STANDS, GRAPH, GRAPH_KINDS, roundCorners } from "./layout.js";
import { lengths } from "./meshbuilder.js";

/**
 * Live ground map-matching and taxiway path-following over the surveyed EGPH graph.
 * Keeps live ADS-B ground aircraft glued to painted taxiway/runway/stand centrelines
 * and routes smoothly through intersections instead of cutting across grass or aprons.
 */

const { TAXI, RUNWAY, STAND } = GRAPH_KINDS;
const { nodes: NODES, edges: EDGES, adj: ADJ, bounds: BOUNDS } = GRAPH;

const NUM_STATES = EDGES.length * 2;
const dBest = new Float64Array(NUM_STATES);
const dPrev = new Int32Array(NUM_STATES);

class MinHeap {
  constructor() { this.a = []; }
  push(cost, state) {
    const a = this.a;
    let i = a.push([cost, state]) - 1;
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
        const l = 2 * i + 1, r = l + 1;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  get size() { return this.a.length; }
}

/** Unit heading vector (East = +x, North = -z) from compass degrees. */
export function headingToDir(deg) {
  const r = ((deg || 0) * Math.PI) / 180;
  return [Math.sin(r), -Math.cos(r)];
}

/** Project a point onto a single graph edge. */
function projectEdge(e, x, z) {
  const a = NODES[e.a];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * e.dx + (z - a[1]) * e.dz) / e.len));
  const px = a[0] + e.dx * e.len * t;
  const pz = a[1] + e.dz * e.len * t;
  return { t, x: px, z: pz, dist: Math.hypot(x - px, z - pz) };
}

/** Project a world point onto a polyline with cumulative lengths `cum`. */
export function projectOntoPolyline(pts, cum, x, z) {
  let best = { d: 0, dist: Infinity, x: pts[0][0], z: pts[0][1], dx: 0, dz: -1 };
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], az = pts[i][1];
    const bx = pts[i + 1][0], bz = pts[i + 1][1];
    const seg = cum[i + 1] - cum[i];
    if (seg < 1e-6) continue;
    const dx = (bx - ax) / seg, dz = (bz - az) / seg;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / seg));
    const px = ax + dx * seg * t, pz = az + dz * seg * t;
    const dist = Math.hypot(x - px, z - pz);
    if (dist < best.dist) {
      best = { d: cum[i] + t * seg, dist, x: px, z: pz, dx, dz };
    }
  }
  return best;
}

/** Deduplicate consecutive polyline points closer than `eps`. */
function cleanPolyline(pts, eps = 0.05) {
  if (!pts.length) return [];
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = out[out.length - 1];
    if (Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]) >= eps) out.push(pts[i]);
  }
  return out;
}

/**
 * Snap a raw ground position report to the nearest stand (when parked) or taxiway/runway edge,
 * balancing Euclidean distance, heading alignment, speed/surface context, and edge continuity.
 */
export function snapToGround(x, z, opts = {}) {
  const speedKt = opts.speedKt ?? 0;
  const heading = opts.heading;
  const prevEdgeId = opts.prevEdgeId ?? -1;
  const standoff = opts.standoff ?? 1.95;

  const pad = 6.0;
  if (x < BOUNDS.minX - pad || x > BOUNDS.maxX + pad || z < BOUNDS.minZ - pad || z > BOUNDS.maxZ + pad) {
    return null;
  }

  // Stationary / parked aircraft near a painted stand snap squarely onto the stand centreline
  if (speedKt < 2.5 && !opts.ignoreStandSnap) {
    let bestStand = null, bestDist = 3.6;
    for (const s of ALL_STANDS) {
      const cx = s.nose[0] - s.dir[0] * standoff;
      const cz = s.nose[1] - s.dir[1] * standoff;
      const d = Math.hypot(x - cx, z - cz);
      if (d < bestDist) {
        bestDist = d;
        bestStand = { stand: s, cx, cz, dist: d };
      }
    }
    if (bestStand) {
      const { stand, cx, cz, dist } = bestStand;
      let edgeId = stand.edgeId, a = -1, b = -1, t = 0, dx = stand.dir[0], dz = stand.dir[1];
      if (edgeId >= 0) {
        const e = EDGES[edgeId];
        const proj = projectEdge(e, cx, cz);
        a = e.a; b = e.b; t = proj.t; dx = e.dx; dz = e.dz;
      }
      return {
        mode: "stand",
        x: cx, z: cz,
        hdg: stand.hdg,
        standId: stand.id,
        edgeId, a, b, t, dx, dz,
        kind: STAND,
        dist,
      };
    }
  }

  const maxDist = speedKt > 42 ? 5.2 : 4.2;
  const hasHdg = heading != null && Number.isFinite(heading) && speedKt >= 3.5;
  const [hx, hz] = hasHdg ? headingToDir(heading) : [0, 0];
  const prevEdge = prevEdgeId >= 0 ? EDGES[prevEdgeId] : null;
  const prevA = prevEdge ? prevEdge.a : -1;
  const prevB = prevEdge ? prevEdge.b : -1;

  let best = null, bestScore = Infinity;
  for (let i = 0; i < EDGES.length; i++) {
    const e = EDGES[i];
    if (x < e.minX - maxDist || x > e.maxX + maxDist || z < e.minZ - maxDist || z > e.maxZ + maxDist) continue;
    const proj = projectEdge(e, x, z);
    if (proj.dist > maxDist) continue;

    let score = proj.dist;
    if (hasHdg) {
      // Absolute dot product keeps pushbacks (nose opposite to travel) aligned with stand/taxiway edges
      const align = Math.abs(hx * e.dx + hz * e.dz);
      score += (1 - align) * (speedKt > 25 ? 2.2 : 1.5);
    }

    if (speedKt > 42) {
      if (e.kind === RUNWAY) score -= 1.5;
      else if (e.kind === STAND) score += 3.5;
    } else if (speedKt >= 6) {
      // Avoid pulling aircraft taxiing past a row of gates sideways into stand lead-in spurs
      if (e.kind === STAND && proj.dist > 0.55) score += 1.1;
      else if (e.kind === RUNWAY) score += 0.3;
    }

    if (prevEdge) {
      if (e.id === prevEdgeId) score -= 0.8;
      else if (e.a === prevA || e.a === prevB || e.b === prevA || e.b === prevB) score -= 0.45;
    }

    if (score < bestScore) {
      bestScore = score;
      best = {
        mode: "edge",
        edgeId: e.id,
        a: e.a,
        b: e.b,
        t: proj.t,
        x: proj.x,
        z: proj.z,
        dist: proj.dist,
        kind: e.kind,
        dx: e.dx,
        dz: e.dz,
      };
    }
  }
  return best;
}

/**
 * Shortest turn-aware taxiway route between two snapped points on the airfield graph.
 * Returns { pts, length } or null if no realistic path exists within bounds.
 */
export function routeGround(fromSnap, toSnap, opts = {}) {
  if (!fromSnap || !toSnap || fromSnap.edgeId < 0 || toSnap.edgeId < 0) return null;

  const straight = Math.hypot(toSnap.x - fromSnap.x, toSnap.z - fromSnap.z);
  if (fromSnap.edgeId === toSnap.edgeId) {
    const pts = cleanPolyline([[fromSnap.x, fromSnap.z], [toSnap.x, toSnap.z]], 0.02);
    return { pts: pts.length >= 2 ? pts : [[fromSnap.x, fromSnap.z], [toSnap.x, toSnap.z]], length: straight };
  }

  const speedKt = opts.speedKt ?? 0;
  const preferDir = opts.preferDir || null;
  const e0 = EDGES[fromSnap.edgeId];
  const e1 = EDGES[toSnap.edgeId];
  const maxCost = Math.max(32, straight * 2.8 + 14);

  dBest.fill(Infinity);
  dPrev.fill(-1);
  const heap = new MinHeap();

  const seed = (dirBit, lenToEnd, dirX, dirZ) => {
    let cost = lenToEnd;
    if (preferDir && speedKt >= 4 && e0.kind !== STAND && lenToEnd > 0.35) {
      const dot = preferDir[0] * dirX + preferDir[1] * dirZ;
      if (dot < -0.25) cost += 4.5;
      else cost += (1 - dot) * 0.8;
    }
    const state = e0.id * 2 + dirBit;
    if (cost < maxCost && cost < dBest[state]) {
      dBest[state] = cost;
      heap.push(cost, state);
    }
  };
  seed(0, (1 - fromSnap.t) * e0.len, e0.dx, e0.dz);
  seed(1, fromSnap.t * e0.len, -e0.dx, -e0.dz);

  let bestGoalCost = maxCost;
  let bestGoalState = -1;

  const turnPenalty = (dot, fromKind, toKind) => {
    if (dot < -0.25) return (fromKind === STAND || toKind === STAND) ? 1.5 : 16;
    return (1 - dot) * 2.2;
  };

  while (heap.size) {
    const [cost, state] = heap.pop();
    if (cost > dBest[state] || cost >= bestGoalCost) continue;

    const curEdgeId = state >> 1;
    const dirBit = state & 1;
    const curEdge = EDGES[curEdgeId];
    const u = dirBit === 0 ? curEdge.b : curEdge.a;
    const cdx = dirBit === 0 ? curEdge.dx : -curEdge.dx;
    const cdz = dirBit === 0 ? curEdge.dz : -curEdge.dz;

    // Can we finish directly along the target edge from node `u`?
    if (u === e1.a) {
      const rem = toSnap.t * e1.len;
      const dot = cdx * e1.dx + cdz * e1.dz;
      const total = cost + rem + (rem > 0.05 ? turnPenalty(dot, curEdge.kind, e1.kind) : 0);
      if (total < bestGoalCost) { bestGoalCost = total; bestGoalState = state; }
    } else if (u === e1.b) {
      const rem = (1 - toSnap.t) * e1.len;
      const dot = cdx * -e1.dx + cdz * -e1.dz;
      const total = cost + rem + (rem > 0.05 ? turnPenalty(dot, curEdge.kind, e1.kind) : 0);
      if (total < bestGoalCost) { bestGoalCost = total; bestGoalState = state; }
    }

    const adj = ADJ[u];
    for (let i = 0; i < adj.length; i++) {
      const out = adj[i];
      if (out.edgeId === curEdgeId) continue;

      let stepCost = out.len;
      if (out.kind === STAND && out.edgeId !== e1.id && out.edgeId !== e0.id && curEdge.kind !== STAND) {
        stepCost += 22;
      } else if (out.kind === RUNWAY && e0.kind !== RUNWAY && e1.kind !== RUNWAY && speedKt < 35) {
        stepCost += 18;
      }
      const dot = cdx * out.dx + cdz * out.dz;
      stepCost += turnPenalty(dot, curEdge.kind, out.kind);

      const nextCost = cost + stepCost;
      if (nextCost >= bestGoalCost) continue;

      const oe = EDGES[out.edgeId];
      const nextState = out.edgeId * 2 + (oe.a === u ? 0 : 1);
      if (nextCost < dBest[nextState]) {
        dBest[nextState] = nextCost;
        dPrev[nextState] = state;
        heap.push(nextCost, nextState);
      }
    }
  }

  if (bestGoalState < 0) return null;

  const midNodes = [];
  for (let st = bestGoalState; st >= 0; st = dPrev[st]) {
    const e = EDGES[st >> 1];
    midNodes.push((st & 1) === 0 ? e.b : e.a);
  }
  midNodes.reverse();

  const raw = [[fromSnap.x, fromSnap.z]];
  for (const n of midNodes) raw.push(NODES[n]);
  raw.push([toSnap.x, toSnap.z]);

  const pts = cleanPolyline(raw, 0.05);
  if (pts.length < 2) {
    return { pts: [[fromSnap.x, fromSnap.z], [toSnap.x, toSnap.z]], length: straight };
  }

  let trueLen = 0;
  for (let i = 1; i < pts.length; i++) {
    trueLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  if (trueLen > Math.max(30, straight * 2.8 + 10)) return null;

  return { pts, length: trueLen };
}

/**
 * Extend a ground path conservatively along the airfield graph beyond the latest radar report,
 * stopping cleanly at ambiguous forks rather than guessing the wrong turn or leaving the taxiway.
 */
export function extendGroundPath(basePts, toSnap, travelDir, headingDeg, speedKt) {
  if (!toSnap || toSnap.edgeId < 0 || toSnap.kind === STAND || speedKt < 4) {
    return basePts;
  }

  const v = (speedKt * 0.514444) / 10; // scene units / sec
  const maxLookahead = speedKt > 42 ? Math.min(v * 4.5, 36) : Math.min(v * 4.0, 14);
  if (maxLookahead < 0.3) return basePts;

  const hdgDir = headingDeg != null && Number.isFinite(headingDeg) ? headingToDir(headingDeg) : null;
  const dir = travelDir || hdgDir;
  if (!dir) return basePts;

  const e0 = EDGES[toSnap.edgeId];
  const goB = (dir[0] * e0.dx + dir[1] * e0.dz) >= 0;
  let cdx = goB ? e0.dx : -e0.dx;
  let cdz = goB ? e0.dz : -e0.dz;
  let u = goB ? e0.b : e0.a;
  let rem = goB ? (1 - toSnap.t) * e0.len : toSnap.t * e0.len;

  const out = basePts.slice();
  if (rem >= maxLookahead) {
    out.push([toSnap.x + cdx * maxLookahead, toSnap.z + cdz * maxLookahead]);
    return out;
  }

  let acc = 0;
  if (rem > 0.05) {
    out.push(NODES[u]);
    acc += rem;
  }

  let prevEdgeId = e0.id;
  for (let hop = 0; hop < 24 && acc < maxLookahead; hop++) {
    const adj = ADJ[u];
    const cands = [];
    for (let i = 0; i < adj.length; i++) {
      const e = adj[i];
      if (e.edgeId === prevEdgeId) continue;
      if (e.kind === STAND) continue;
      if (speedKt < 35 && toSnap.kind !== RUNWAY && e.kind === RUNWAY) continue;
      const dot = cdx * e.dx + cdz * e.dz;
      if (dot > 0.55) cands.push({ e, dot });
    }
    if (!cands.length) break;

    cands.sort((a, b) => b.dot - a.dot);
    let pick = cands[0].e;
    if (cands.length >= 2 && (cands[0].dot - cands[1].dot) < 0.16) {
      // Fork ahead: only continue if live heading unambiguously selects one branch
      if (!hdgDir) break;
      const hd0 = hdgDir[0] * cands[0].e.dx + hdgDir[1] * cands[0].e.dz;
      const hd1 = hdgDir[0] * cands[1].e.dx + hdgDir[1] * cands[1].e.dz;
      if (Math.abs(hd0 - hd1) < 0.25 || Math.max(hd0, hd1) < 0.6) break;
      pick = hd0 > hd1 ? cands[0].e : cands[1].e;
    }

    if (acc + pick.len >= maxLookahead) {
      const take = maxLookahead - acc;
      out.push([NODES[u][0] + pick.dx * take, NODES[u][1] + pick.dz * take]);
      break;
    }
    out.push(NODES[pick.to]);
    acc += pick.len;
    prevEdgeId = pick.edgeId;
    cdx = pick.dx;
    cdz = pick.dz;
    u = pick.to;
  }

  return out;
}

/**
 * Build a C0-continuous, corner-rounded taxiway path from the aircraft's current rendered position
 * through the new snapped report and along conservative graph lookahead.
 */
export function buildGroundPath(entPos, currSnap, newSnap, opts = {}) {
  const speedKt = opts.speedKt ?? 0;
  const headingDeg = opts.headingDeg;
  const reverse = Boolean(opts.reverse);
  const preferDir = opts.preferDir || null;

  const routed = routeGround(currSnap, newSnap, { preferDir, speedKt });
  if (!routed) return null;

  let raw = routed.pts;
  // Prepend current rendered position when slightly off the graph so aircraft merge smoothly without popping
  const entryGap = Math.hypot(entPos.x - raw[0][0], entPos.z - raw[0][1]);
  if (entryGap > 0.05 && entryGap < 7.5) {
    raw = [[entPos.x, entPos.z], ...raw];
  }
  raw = cleanPolyline(raw, 0.05);
  if (!raw.length) return null;

  let endDir = preferDir;
  if (raw.length >= 2) {
    const n = raw.length;
    const lx = raw[n - 1][0] - raw[n - 2][0], lz = raw[n - 1][1] - raw[n - 2][1];
    const ll = Math.hypot(lx, lz);
    if (ll > 0.05) endDir = [lx / ll, lz / ll];
  }

  const extended = (!reverse && speedKt >= 4)
    ? extendGroundPath(raw, newSnap, endDir, headingDeg, speedKt)
    : raw;

  const cleaned = cleanPolyline(extended, 0.05);
  if (cleaned.length < 2) return null;

  const pts = cleaned.length >= 3 ? roundCorners(cleaned, 1.8) : cleaned;
  const cum = lengths(pts);
  const total = cum[cum.length - 1];
  if (total < 0.02) return null;

  const reportProj = projectOntoPolyline(pts, cum, newSnap.x, newSnap.z);
  return {
    pts,
    cum,
    d: 0,
    reportD: reportProj.d,
    maxD: total,
    reverse,
  };
}

/**
 * Build an initial graph-constrained lookahead path when a moving live ground aircraft first spawns.
 */
export function buildInitialGroundPath(snap, headingDeg, speedKt) {
  if (!snap || snap.edgeId < 0 || snap.kind === STAND || speedKt < 4) return null;
  const base = [[snap.x, snap.z]];
  const extended = extendGroundPath(base, snap, null, headingDeg, speedKt);
  const cleaned = cleanPolyline(extended, 0.05);
  if (cleaned.length < 2) return null;
  const pts = cleaned.length >= 3 ? roundCorners(cleaned, 1.8) : cleaned;
  const cum = lengths(pts);
  const total = cum[cum.length - 1];
  if (total < 0.05) return null;
  return {
    pts,
    cum,
    d: 0,
    reportD: 0,
    maxD: total,
    reverse: false,
  };
}
