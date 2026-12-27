import { EDI, RWY, classifyAircraft, latLonToWorld, rwyToWorld } from "./config.js";
import { getAirportName } from "./airports.js";
import { AIRFIELD, ALL_STANDS, STANDS, arrivalPath, departurePath, roundCorners, standDir } from "./layout.js";
import { along, lengths } from "./meshbuilder.js";

/**
 * Dual-mode Traffic Engine for Mini EDI:
 *  - LIVE mode: fetches real-time ADS-B around Edinburgh Airport (EGPH) via
 *    local proxy (/api/flights) with automatic direct CORS fallback, plus live
 *    route lookups (origin -> destination).
 *  - SIM mode: physically convincing real-time Edinburgh Airport schedule
 *    featuring real EDI airlines flying arrivals, rollouts, taxiing to gates,
 *    turnarounds, pushbacks, and departures matched to the active wind runway!
 */

const DIRECT_ADSB_URLS = [
  { name: "adsb.fi", url: `https://opendata.adsb.fi/api/v2/lat/${EDI.lat}/lon/${EDI.lon}/dist/22` },
  { name: "adsb.lol", url: `https://api.adsb.lol/v2/point/${EDI.lat}/${EDI.lon}/20` },
];

function classifyFlightPhase(altBaro, speedKt, verticalRate, distUnits) {
  const onGround = altBaro === "ground" || (typeof altBaro === "number" && altBaro - EDI.elevationFt < 65);
  if (onGround) {
    if (speedKt < 2.5) return "AT GATE";
    if (speedKt > 55) return "RUNWAY";
    return "TAXIING";
  }
  const agl = Math.max(0, (Number(altBaro) || 0) - EDI.elevationFt);
  if (agl < 1800 && verticalRate < -250 && distUnits < 140) return "FINAL";
  if (verticalRate < -220 && agl < 7500) return "APPROACH";
  if (verticalRate > 350 && agl < 2500 && distUnits < 150) return "TAKEOFF";
  if (verticalRate > 250 && agl < 11000) return "CLIMBING";
  if (agl > 15000) return "OVERFLYING";
  return "INBOUND";
}

// =========================================================================
// REALISTIC EDINBURGH AIRPORT TRAFFIC SIMULATOR
// =========================================================================
const SIM_TEMPLATES = [
  { callsign: "EZY6901", reg: "G-UZHA", type: "A20N", from: "LGW", fromName: "London Gatwick",   to: "EDI", toName: "Edinburgh" },
  { callsign: "BAW1442", reg: "G-TTNG", type: "A20N", from: "LHR", fromName: "London Heathrow",  to: "EDI", toName: "Edinburgh" },
  { callsign: "LOG42M",  reg: "G-LMTD", type: "AT76", from: "SYY", fromName: "Stornoway",        to: "EDI", toName: "Edinburgh" },
  { callsign: "RYR73QA", reg: "EI-HGS", type: "B38M", from: "DUB", fromName: "Dublin",           to: "EDI", toName: "Edinburgh" },
  { callsign: "KLM1279", reg: "PH-EZS", type: "E190", from: "AMS", fromName: "Amsterdam",        to: "EDI", toName: "Edinburgh" },
  { callsign: "EXS31G",  reg: "G-JZBS", type: "B738", from: "AGP", fromName: "Malaga",           to: "EDI", toName: "Edinburgh" },
  { callsign: "UAE23",   reg: "A6-EXA", type: "A359", from: "DXB", fromName: "Dubai",            to: "EDI", toName: "Edinburgh" },
  { callsign: "DLH962",  reg: "D-AINW", type: "A20N", from: "FRA", fromName: "Frankfurt",        to: "EDI", toName: "Edinburgh" },
  { callsign: "EIN3254", reg: "EI-HDH", type: "AT76", from: "BHD", fromName: "Belfast City",     to: "EDI", toName: "Edinburgh" },
  { callsign: "UAL36",   reg: "N14121", type: "B752", from: "EWR", fromName: "Newark",           to: "EDI", toName: "Edinburgh" },
  { callsign: "AFR1686", reg: "F-GKXS", type: "A320", from: "CDG", fromName: "Paris CDG",        to: "EDI", toName: "Edinburgh" },
  { callsign: "QTR29",   reg: "A7-BCN", type: "B788", from: "DOH", fromName: "Doha",             to: "EDI", toName: "Edinburgh" },
  { callsign: "LOG18K",  reg: "G-SAJG", type: "E145", from: "KOI", fromName: "Kirkwall",         to: "EDI", toName: "Edinburgh" },
  { callsign: "THY1343", reg: "TC-JSO", type: "A321", from: "IST", fromName: "Istanbul",         to: "EDI", toName: "Edinburgh" },
  { callsign: "SAS2541", reg: "SE-RSO", type: "A20N", from: "CPH", fromName: "Copenhagen",       to: "EDI", toName: "Edinburgh" },
  { callsign: "FDX5204", reg: "N852FD", type: "B763", from: "STN", fromName: "London Stansted",  to: "EDI", toName: "Edinburgh" },
];

/** Stand number at a parked position, or "" when none is close by. */
function nearestStand({ x, z }) {
  let best = "", bd = 4;
  for (const s of ALL_STANDS) {
    const [dx, dz] = s.dir;
    const d = Math.hypot(s.nose[0] - dx * 1.9 - x, s.nose[1] - dz * 1.9 - z);
    if (d < bd) { bd = d; best = s.id; }
  }
  return best;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

const CARGO_AIRLINES = new Set(["FDX", "BCS", "UPS", "NPT"]);
// Distance from the end of the painted lead-in line back to the middle of the aircraft
const STANDOFF = { widebody: 3.1, narrowbody: 1.95, prop: 1.4 };
const GROUND = EDI.elevationFt;
const RWY_HALF = RWY.lengthUnits / 2;
const THRESHOLD = { "06": AIRFIELD.runway.thr06, "24": AIRFIELD.runway.thr24 };
const TAXI_KT = 26;
const LIVELY = 1.25; // slightly brisk, so the diorama feels alive

/** Drop the first `d` units of a polyline. */
function trimStart(pts, d) {
  const cum = lengths(pts);
  const p = along(pts, cum, d);
  return [[p.x, p.z], ...pts.slice(p.i + 1)];
}

const trimEnd = (pts, d) => trimStart([...pts].reverse(), d).reverse();

class EdinburghSimulator {
  constructor() {
    this.planes = [];
    this.activeRunway = "24"; // "24" (landing SW) or "06" (landing NE)
    this.usedStands = new Set();
    this.nextSeq = 1;
    this.inboundQueue = 0; // arrivals waiting for a gap in the approach sequence
    this.seedInitialFleet();
  }

  setActiveRunway(rwy) {
    if (rwy === "06" || rwy === "24") this.activeRunway = rwy;
  }

  pickFreeStand(kind, cargo) {
    const free = STANDS.filter((s) => !this.usedStands.has(s.id));
    const passenger = free.filter((s) => s.main && !s.cargo);
    const pools = [
      cargo ? free.filter((s) => s.cargo) : [],
      passenger.filter((s) => s.heavy === (kind === "widebody")),
      passenger,
      free,
    ];
    const pool = pools.find((p) => p.length) || STANDS;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    this.usedStands.add(chosen.id);
    return chosen;
  }

  releaseStand(p) {
    if (!p.standFreed) this.usedStands.delete(p.stand.id);
    p.standFreed = true;
  }

  /** Way-points in the runway frame, looking along the landing / take-off direction. */
  runwayPoint(runway, dist, offset, props) {
    const dir = runway === "24" ? -1 : 1;
    const p = rwyToWorld(dir * (dist - RWY_HALF), dir * offset);
    return { x: p.x, z: p.z, altFt: GROUND, pitch: 0, ...props };
  }

  buildArrival(stand, kind) {
    const runway = this.activeRunway;
    const thr = THRESHOLD[runway];
    const path = trimEnd(roundCorners(arrivalPath(runway, stand), 2.4), STANDOFF[kind]);
    // A 3 degree glide path that crosses the threshold at 50 ft
    const wps = [
      this.runwayPoint(runway, thr - 230, 0, { altFt: 580, spdKt: 148, phase: "APPROACH", pitch: 0 }),
      this.runwayPoint(runway, thr - 95, 0, { altFt: 348, spdKt: 136, phase: "FINAL", pitch: 0 }),
      this.runwayPoint(runway, thr, 0, { altFt: 185, spdKt: 128, phase: "FINAL", pitch: -0.02 }),
      this.runwayPoint(runway, thr + 38, 0, { altFt: GROUND, spdKt: 118, phase: "RUNWAY", pitch: -0.07 }),
      this.runwayPoint(runway, thr + 95, 0, { spdKt: 75, phase: "RUNWAY" }),
    ];
    // Keep some speed until shortly before the turn-off
    const exit = Math.hypot(path[0][0] - wps[4].x, path[0][1] - wps[4].z);
    if (exit > 24) wps.push(this.runwayPoint(runway, thr + 95 + exit - 14, 0, { spdKt: 50, phase: "RUNWAY" }));
    path.forEach(([x, z], i) => wps.push({ x, z, altFt: GROUND, pitch: 0, spdKt: TAXI_KT, phase: i ? "TAXIING" : "RUNWAY" }));
    wps[wps.length - 1].spdKt = 2;
    return this.finishPath(wps, runway);
  }

  buildDeparture(stand, kind) {
    const runway = this.activeRunway;
    const { push, taxi } = departurePath(runway, stand);
    const wps = trimStart(push, STANDOFF[kind])
      .map(([x, z]) => ({ x, z, altFt: GROUND, pitch: 0, spdKt: 5, phase: "PUSHBACK", reverse: true }));
    wps.at(-1).reverse = false;
    wps.at(-1).phase = "TAXIING";

    // Taxi to the runway, then line up; the aircraft waits short of the runway until it is free
    const start = this.runwayPoint(runway, 24, 0, {});
    const ground = roundCorners([...taxi, [start.x, start.z]], 2.4).slice(1);
    for (const [x, z] of ground) wps.push({ x, z, altFt: GROUND, pitch: 0, spdKt: TAXI_KT, phase: "TAXIING" });
    wps.push(
      this.runwayPoint(runway, 30, 0, { spdKt: 40, phase: "TAKEOFF" }),
      this.runwayPoint(runway, 150, 0, { spdKt: 142, phase: "TAKEOFF", pitch: -0.05 }),
      this.runwayPoint(runway, 250, 0, { altFt: 560, spdKt: 160, phase: "TAKEOFF", pitch: -0.15 }),
      this.runwayPoint(runway, 370, 0, { altFt: 1130, spdKt: 170, phase: "CLIMBING", pitch: -0.14 }),
      this.runwayPoint(runway, 540, 60, { altFt: 1950, spdKt: 185, phase: "CLIMBING", pitch: -0.11 }),
    );
    const route = this.finishPath(wps, runway);
    // Holding point: last spot more than 10 units (100 m) from the runway centreline
    const lineUp = wps.findIndex((w) => w.phase === "TAKEOFF");
    let hold = lineUp;
    while (hold > 0 && this.offRunway(wps[hold]) < 10) hold--;
    for (let i = hold + 1; i < lineUp; i++) wps[i].phase = "LINE UP";
    const a = this.offRunway(wps[hold]), b = this.offRunway(wps[hold + 1]);
    route.holdAt = route.cum[hold] + (route.cum[hold + 1] - route.cum[hold]) * Math.min(1, Math.max(0, (a - 10) / (a - b || 1)));
    return route;
  }

  offRunway(p) {
    const c = rwyToWorld(0, 0), e = rwyToWorld(0, 1);
    return Math.abs((p.x - c.x) * (e.x - c.x) + (p.z - c.z) * (e.z - c.z));
  }

  finishPath(wps, runway) {
    const pts = wps.map((w) => [w.x, w.z]);
    return { wps, pts, cum: lengths(pts), runway };
  }

  spawnPlane(template, state, progress = 0) {
    const kind = classifyAircraft(template.type);
    const stand = this.pickFreeStand(kind, CARGO_AIRLINES.has(template.callsign.slice(0, 3)));
    const home = { code: "EDI", name: "Edinburgh" }, away = { code: template.from, name: template.fromName };
    const [from, to] = state === "departing" ? [home, away] : [away, home];
    const seq = this.nextSeq++;
    const plane = {
      id: `sim-${seq}`,
      seq, template, kind, stand, state, // "arriving" | "parked" | "departing"
      callsign: template.callsign,
      reg: template.reg,
      typeCode: template.type,
      squawk: String(4200 + ((seq * 73) % 3500)),
      route: { from: from.code, fromName: from.name, to: to.code, toName: to.name },
      path: null,
      d: 0,
      parkTimer: 0,
      x: 0, y: 0, z: 0,
      heading: stand.hdg,
      altFt: GROUND,
      speedKt: 0,
      verticalRate: 0,
      phase: "AT GATE",
      simPitch: 0,
    };
    if (state === "parked") {
      this.park(plane, 12 + Math.random() * 600);
      const [dx, dz] = standDir(stand);
      plane.x = stand.nose[0] - dx * STANDOFF[kind];
      plane.z = stand.nose[1] - dz * STANDOFF[kind];
    } else {
      plane.path = state === "arriving" ? this.buildArrival(stand, kind) : this.buildDeparture(stand, kind);
      plane.d = progress * plane.path.cum.at(-1);
      this.place(plane);
    }
    this.planes.push(plane);
    return plane;
  }

  park(p, seconds) {
    Object.assign(p, {
      state: "parked", parkTimer: seconds, heading: p.stand.hdg, y: 0, altFt: GROUND,
      speedKt: 0, verticalRate: 0, phase: "AT GATE", simPitch: 0,
    });
  }

  seedInitialFleet() {
    for (const i of [0, 1, 2, 3, 4, 5, 12, 13, 15]) this.spawnPlane(SIM_TEMPLATES[i], "parked");
    this.spawnPlane(SIM_TEMPLATES[6], "arriving", 0);
    this.spawnPlane(SIM_TEMPLATES[7], "arriving", 0.32);
    this.spawnPlane(SIM_TEMPLATES[8], "arriving", 0.8);
    this.spawnPlane(SIM_TEMPLATES[9], "departing", 0.01);
    this.spawnPlane(SIM_TEMPLATES[10], "departing", 0.15);
    this.spawnPlane(SIM_TEMPLATES[11], "departing", 0.8);
  }

  /** Set position, attitude and flight data from the distance travelled along the path. */
  place(p) {
    const { wps, pts, cum } = p.path;
    const at = along(pts, cum, p.d);
    const a = wps[at.i], b = wps[at.i + 1];
    p.x = at.x;
    p.z = at.z;
    p.altFt = lerp(a.altFt, b.altFt, at.f);
    const agl = Math.max(0, (p.altFt - GROUND) * 0.3048);
    p.y = agl < 4 ? 0 : (agl / 10) * 0.85;
    p.pathKt = lerp(a.spdKt, b.spdKt, at.f);
    p.phase = a.phase;
    p.simPitch = lerp(a.pitch, b.pitch, at.f);
    const s = a.reverse ? -1 : 1;
    p.heading = ((Math.atan2(at.dx * s, -at.dz * s) * 180) / Math.PI + 360) % 360;
    const seconds = Math.max(0.5, ((cum[at.i + 1] - cum[at.i]) * 10) / Math.max(1, ((a.spdKt + b.spdKt) / 2) * 0.514444));
    p.verticalRate = Math.round(((b.altFt - a.altFt) / seconds) * 60);
  }

  /** Is anyone on approach, on the runway, or taking off? One aircraft at a time. */
  runwayBusy(self = null) {
    return this.planes.some((o) => {
      if (o === self) return false;
      if (o.state === "arriving") return o.y > 0 || this.offRunway(o) < 9;
      return o.state === "departing" && o.d > o.path.holdAt && o.y < 6;
    });
  }

  /** Is this aircraft part of a ring of aircraft that all wait for each other? */
  gridlocked(p) {
    let o = p.blockedBy;
    for (let i = 0; o && i < this.planes.length; i++) {
      if (o === p) return true;
      o = o.blockedBy;
    }
    return false;
  }

  /** Someone ahead going the same way: keep a gap instead of driving through them. */
  blockedAhead(p) {
    p.blockedBy = null;
    if (p.y > 0 || p.phase === "TAKEOFF" || p.phase === "RUNWAY" || p.priority > 0) return false;
    const h = (p.heading * Math.PI) / 180, s = p.phase === "PUSHBACK" ? -1 : 1;
    const dx = Math.sin(h) * s, dz = -Math.cos(h) * s;
    p.blockedBy = this.planes.find((o) => {
      if (o === p || o.y > 0 || o.state === "parked") return false;
      if (o.blockedBy === p && p.seq < o.seq) return false; // both waiting for each other: the earlier flight goes first
      const ox = o.x - p.x, oz = o.z - p.z, l = Math.hypot(ox, oz);
      if (l > 6.5 || ox * dx + oz * dz < l * 0.72) return false;
      const oh = (o.heading * Math.PI) / 180, os = o.phase === "PUSHBACK" ? -1 : 1;
      return dx * Math.sin(oh) * os - dz * Math.cos(oh) * os > 0.2 || (o.phase === "PUSHBACK" && p.phase !== "PUSHBACK");
    }) || null;
    return p.blockedBy !== null;
  }

  /** @returns {boolean} true once the end of the path is reached */
  advance(p, dt) {
    let step = ((Math.max(4, p.pathKt) * 0.514444) / 10) * LIVELY * dt;
    p.priority = Math.max(0, (p.priority || 0) - dt);
    let moving = !this.blockedAhead(p);
    if (!moving && this.gridlocked(p)) p.priority = 9;
    const hold = p.path.holdAt;
    p.awaitingRunway = hold !== undefined && p.d <= hold && p.d + step > hold && this.runwayBusy(p);
    if (p.awaitingRunway) moving = false;
    else if (p.d <= hold && p.d + step > hold && moving) this.lastOnRunway = "departure";
    if (!moving) step = 0;
    p.d += step;
    this.place(p);
    p.speedKt = moving ? Math.round(p.pathKt) : 0;
    if (!moving) p.phase = p.phase === "PUSHBACK" ? p.phase : "HOLDING";
    return p.d >= p.path.cum.at(-1);
  }

  update(dt) {
    for (let i = this.planes.length - 1; i >= 0; i--) {
      const p = this.planes[i];
      if (p.state === "parked") {
        p.parkTimer -= dt;
        if (p.parkTimer > 0) continue;
        // Turnaround complete
        p.state = "departing";
        p.route = { from: "EDI", fromName: "Edinburgh", to: p.template.from, toName: p.template.fromName };
        p.path = this.buildDeparture(p.stand, p.kind);
        p.d = 0;
        this.place(p);
      } else if (this.advance(p, dt)) {
        if (p.state === "arriving") {
          this.park(p, 300 + Math.random() * 600);
        } else {
          // Left Edinburgh airspace: free the stand and line up the next arrival
          this.planes.splice(i, 1);
          this.releaseStand(p);
          this.inboundQueue++;
          continue;
        }
      }
      // The stand is free again as soon as a departure has taxied clear of it
      if (p.state === "departing" && Math.hypot(p.x - p.stand.nose[0], p.z - p.stand.nose[1]) > 14) this.releaseStand(p);
    }

    // Arrivals and departures take turns on the runway
    const departureNext = this.lastOnRunway !== "departure" && this.planes.some((o) => o.awaitingRunway);
    if (this.inboundQueue > 0 && !departureNext && !this.runwayBusy()) {
      this.inboundQueue--;
      this.lastOnRunway = "arrival";
      const flying = new Set(this.planes.map((o) => o.callsign));
      const next = SIM_TEMPLATES.filter((t) => !flying.has(t.callsign));
      this.spawnPlane(next[Math.floor(Math.random() * next.length)], "arriving", 0);
    }

    return this.planes.map((p) => ({
      id: p.id,
      hex: p.id,
      callsign: p.callsign,
      reg: p.reg,
      typeCode: p.typeCode,
      category: "",
      squawk: p.squawk,
      x: p.x,
      y: p.y,
      z: p.z,
      altBaro: p.y <= 0.05 ? "ground" : Math.round(p.altFt),
      speedKt: p.speedKt,
      heading: p.heading,
      verticalRate: p.verticalRate,
      phase: p.phase,
      simPitch: p.simPitch,
      route: p.route,
      stand: p.stand.id,
      plan: p.path && p.state !== "parked" ? { path: p.path, d: p.d } : null,
      isSim: true,
    }));
  }
}

// =========================================================================
// MAIN TRAFFIC CONTROLLER (LIVE ADS-B + SIMULATOR)
// =========================================================================
export class TrafficController {
  constructor() {
    this.mode = "live"; // "live" | "sim"
    this.simulator = new EdinburghSimulator();
    this.liveFlights = [];
    this.routesCache = new Map();
    this.sourceName = "Connecting…";
    this.lastLiveSuccess = 0;
    this.liveError = null;
    this.pollTimer = null;
    this.onStatusChange = null;
  }

  start() {
    this.pollLive();
    this.pollTimer = setInterval(() => {
      if (this.mode === "live") this.pollLive();
    }, 4500);
  }

  setMode(mode) {
    this.mode = mode === "sim" ? "sim" : "live";
    if (this.mode === "live") {
      this.pollLive();
    }
    this.emitStatus();
  }

  setActiveRunway(rwy) {
    this.simulator.setActiveRunway(rwy);
  }

  emitStatus() {
    if (this.onStatusChange) {
      this.onStatusChange({
        mode: this.mode,
        sourceName: this.mode === "sim" ? "EDI Schedule Sim" : this.sourceName,
        liveCount: this.liveFlights.length,
        liveError: this.liveError,
      });
    }
  }

  async pollLive() {
    let rawAc = null;
    let source = null;

    // 1. Try local Python proxy first (zero CORS issues when run via Play.bat)
    if (window.location.protocol.startsWith("http")) {
      try {
        const res = await fetch("/api/flights", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (data.ok && Array.isArray(data.ac)) {
            rawAc = data.ac;
            source = data.source || "proxy";
          }
        }
      } catch {
        // Not running behind serve.py — fall through to direct CORS sources
      }
    }

    // 2. Direct browser CORS fallback
    if (!rawAc) {
      for (const src of DIRECT_ADSB_URLS) {
        try {
          const res = await fetch(src.url, { cache: "no-store" });
          if (res.ok) {
            const data = await res.json();
            const list = data.ac || data.aircraft;
            if (Array.isArray(list)) {
              rawAc = list;
              source = src.name;
              break;
            }
          }
        } catch {
          // Try next provider
        }
      }
    }

    if (!rawAc) {
      this.liveError = "Could not reach live ADS-B feed (CORS or offline).";
      this.sourceName = "Offline";
      this.emitStatus();
      return;
    }

    this.liveError = null;
    this.sourceName = `Live · ${source}`;
    this.lastLiveSuccess = Date.now();

    const parsed = [];
    const needRoutes = [];

    for (const a of rawAc) {
      if (typeof a.lat !== "number" || typeof a.lon !== "number") continue;
      if ((a.seen_pos ?? 0) > 60) continue;

      const pos = latLonToWorld(a.lat, a.lon, a.alt_baro);
      const distUnits = Math.hypot(pos.x, pos.z);
      // Keep flights within ~28 km (2800 scene units -> 15nm) so diorama stays clean
      if (distUnits > 2600) continue;

      const callsign = (a.flight || a.r || a.hex || "UNKN").trim().toUpperCase();
      const speedKt = Math.round(Number(a.gs) || 0);
      const heading = Number(a.track ?? a.true_heading ?? a.mag_heading ?? 0);
      const verticalRate = Math.round(Number(a.baro_rate ?? a.geom_rate ?? 0));
      const phase = classifyFlightPhase(a.alt_baro, speedKt, verticalRate, distUnits);

      const rawRoute = a.route || this.routesCache.get(callsign) || null;
      const route = rawRoute
        ? {
            ...rawRoute,
            fromName: rawRoute.fromName || getAirportName(rawRoute.from),
            toName: rawRoute.toName || getAirportName(rawRoute.to),
          }
        : null;

      if (route && (route.from || route.to)) {
        this.routesCache.set(callsign, route);
      } else if (callsign.length >= 4 && !this.routesCache.has(callsign)) {
        needRoutes.push({ callsign, lat: a.lat, lng: a.lon });
      }

      parsed.push({
        id: (a.hex || callsign).toLowerCase(),
        hex: (a.hex || "").toUpperCase(),
        callsign,
        reg: (a.r || "").trim().toUpperCase(),
        typeCode: (a.t || "").trim().toUpperCase(),
        category: a.category || "",
        squawk: a.squawk || "",
        x: pos.x,
        y: pos.y,
        z: pos.z,
        altBaro: a.alt_baro,
        speedKt,
        heading,
        verticalRate,
        phase,
        stand: phase === "AT GATE" ? nearestStand(pos) : "",
        route,
        distUnits,
        isSim: false,
      });
    }

    // Prioritize closest & lowest aircraft near Edinburgh Airport
    parsed.sort((a, b) => a.distUnits - b.distUnits);
    this.liveFlights = parsed.slice(0, 60);
    this.emitStatus();

    if (needRoutes.length > 0) {
      this.fetchRoutes(needRoutes.slice(0, 15));
    }
  }

  async fetchRoutes(planes) {
    // Mark as queried immediately to prevent duplicate bursts
    for (const p of planes) this.routesCache.set(p.callsign, null);

    try {
      const endpoint = window.location.protocol.startsWith("http")
        ? "/api/routes"
        : "https://api.adsb.lol/api/0/routeset";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planes }),
      });
      if (!res.ok) return;
      const data = await res.json();
      const routesMap = data.routes || {};
      if (Array.isArray(data)) {
        for (const entry of data) {
          const cs = (entry.callsign || "").trim().toUpperCase();
          const aps = entry._airports || [];
          if (cs && aps.length >= 2) {
            this.routesCache.set(cs, {
              from: aps[0].iata || aps[0].icao || "",
              fromName: aps[0].name || "",
              to: aps[aps.length - 1].iata || aps[aps.length - 1].icao || "",
              toName: aps[aps.length - 1].name || "",
            });
          }
        }
      } else {
        for (const [cs, r] of Object.entries(routesMap)) {
          this.routesCache.set(cs, r);
        }
      }
      // Attach newly resolved routes to live flights
      for (const f of this.liveFlights) {
        if (this.routesCache.has(f.callsign)) {
          f.route = this.routesCache.get(f.callsign);
        }
      }
    } catch {
      // Optional enrichment — fail silently
    }
  }

  getActiveFlights(dt) {
    if (this.mode === "sim") {
      return this.simulator.update(dt);
    }
    return this.liveFlights;
  }
}
