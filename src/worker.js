/**
 * Cloudflare Worker for Mini EDI (Edinburgh Airport EGPH).
 * Handles /api/flights, /api/metar, /api/routes, and /api/health while
 * Cloudflare Workers Static Assets serves the 3D web app directly from the edge.
 */

const EDI_LAT = 55.95;
const EDI_LON = -3.3725;
const USER_AGENT = "MiniEDI/1.0 (Edinburgh Airport Miniature Live Tracker)";

const FLIGHT_SOURCES = [
  ["airplanes.live", `https://api.airplanes.live/v2/point/${EDI_LAT}/${EDI_LON}/22`],
  ["adsb.lol", `https://api.adsb.lol/v2/point/${EDI_LAT}/${EDI_LON}/22`],
  ["adsb.fi", `https://opendata.adsb.fi/api/v2/lat/${EDI_LAT}/lon/${EDI_LON}/dist/22`],
];

let memFlights = { ts: 0, body: null };
let memMetar = { ts: 0, body: null };
const memRoutes = new Map();

function jsonResponse(body, { status = 200, cacheSeconds = 0 } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": cacheSeconds > 0
        ? `public, max-age=${Math.max(1, cacheSeconds - 1)}, s-maxage=${cacheSeconds}`
        : "no-store",
    },
  });
}

async function fetchJson(url, timeoutMs = 5500) {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function handleFlights(ctx) {
  const now = Date.now();
  if (memFlights.body && now - memFlights.ts < 3500) {
    return jsonResponse(memFlights.body, { cacheSeconds: 4 });
  }

  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request("https://miniedi.edge.cache/api/flights", { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey).catch(() => null);
    if (cached) return cached;
  }

  const errors = [];
  for (const [name, url] of FLIGHT_SOURCES) {
    try {
      const data = await fetchJson(url, 5500);
      const ac = data.ac || data.aircraft || [];
      const payload = { ok: true, source: name, now, ac };
      memFlights = { ts: now, body: payload };
      const res = jsonResponse(payload, { cacheSeconds: 4 });
      if (cache) ctx.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
      return res;
    } catch (err) {
      errors.push(`${name}: ${err.message}`);
    }
  }

  // OpenSky bbox fallback around Edinburgh Airport
  try {
    const osUrl =
      "https://opensky-network.org/api/states/all" +
      "?lamin=55.65&lomin=-3.95&lamax=56.25&lomax=-2.75";
    const data = await fetchJson(osUrl, 6000);
    const states = data.states || [];
    const ac = [];
    for (const s of states) {
      if (s[5] == null || s[6] == null) continue;
      const onGround = Boolean(s[8]);
      const altM = s[7] != null ? s[7] : s[13];
      const altFt = onGround ? "ground" : (altM != null ? Math.round(altM * 3.28084) : 0);
      const velMs = s[9] || 0;
      const vrMs = s[11] || 0;
      ac.push({
        hex: String(s[0] || "").trim().toLowerCase(),
        flight: String(s[1] || "").trim(),
        lon: s[5],
        lat: s[6],
        alt_baro: altFt,
        gs: Math.round(velMs * 1.94384 * 10) / 10,
        track: s[10] != null ? s[10] : 0,
        baro_rate: Math.round(vrMs * 196.85),
        squawk: s[14] || "",
        seen_pos: 1.0,
      });
    }
    const payload = { ok: true, source: "opensky", now, ac };
    memFlights = { ts: now, body: payload };
    const res = jsonResponse(payload, { cacheSeconds: 5 });
    if (cache) ctx.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
    return res;
  } catch (err) {
    errors.push(`opensky: ${err.message}`);
  }

  return jsonResponse({ ok: false, source: "none", now, ac: [], errors });
}

async function handleMetar(ctx) {
  const now = Date.now();
  if (memMetar.body && now - memMetar.ts < 180000) {
    return jsonResponse(memMetar.body, { cacheSeconds: 180 });
  }

  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request("https://miniedi.edge.cache/api/metar", { method: "GET" });
  if (cache) {
    const cached = await cache.match(cacheKey).catch(() => null);
    if (cached) return cached;
  }

  try {
    const data = await fetchJson("https://aviationweather.gov/api/data/metar?ids=EGPH&format=json", 6000);
    const metar = Array.isArray(data) && data.length > 0 ? data[0] : null;
    const payload = { ok: Boolean(metar), metar, fetchedAt: now };
    if (metar) memMetar = { ts: now, body: payload };
    const res = jsonResponse(payload, { cacheSeconds: metar ? 180 : 30 });
    if (cache) ctx.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
    return res;
  } catch (err) {
    return jsonResponse({ ok: false, metar: null, error: err.message });
  }
}

async function handleRoutes(request, ctx) {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, routes: {}, error: "Invalid JSON" }, { status: 400 });
  }

  const now = Date.now();
  const planes = Array.isArray(body?.planes) ? body.planes.slice(0, 25) : [];
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const out = {};
  const toQuery = [];

  for (const item of planes) {
    const cs = String(item?.callsign || "").trim().toUpperCase();
    if (cs.length < 3 || !/^[A-Z0-9]+$/.test(cs)) continue;

    const mem = memRoutes.get(cs);
    if (mem && now - mem.ts < 3600000) {
      if (mem.route) out[cs] = mem.route;
      continue;
    }

    const key = new Request(`https://miniedi.edge.cache/api/route/${cs}`, { method: "GET" });
    const hit = cache ? await cache.match(key).catch(() => null) : null;
    if (hit) {
      const cached = await hit.json().catch(() => null);
      memRoutes.set(cs, { ts: now, route: cached });
      if (cached) out[cs] = cached;
    } else {
      toQuery.push({
        callsign: cs,
        lat: Number.isFinite(Number(item.lat)) ? Number(item.lat) : EDI_LAT,
        lng: Number.isFinite(Number(item.lng)) ? Number(item.lng) : EDI_LON,
      });
    }
  }

  if (toQuery.length > 0) {
    try {
      const resp = await fetch("https://api.adsb.lol/api/0/routeset", {
        method: "POST",
        headers: {
          "User-Agent": USER_AGENT,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ planes: toQuery }),
        signal: AbortSignal.timeout(5500),
      });
      if (resp.ok) {
        const list = await resp.json();
        if (Array.isArray(list)) {
          for (const entry of list) {
            const cs = String(entry?.callsign || "").trim().toUpperCase();
            if (!cs) continue;
            const airports = entry._airports || [];
            const routeStr = entry.airport_codes || "";
            let route = null;
            if (airports.length >= 2) {
              route = {
                from: airports[0].iata || airports[0].icao || "",
                fromName: airports[0].name || "",
                to: airports[airports.length - 1].iata || airports[airports.length - 1].icao || "",
                toName: airports[airports.length - 1].name || "",
                codes: routeStr,
              };
            } else if (routeStr.includes("-")) {
              const parts = routeStr.split("-");
              route = { from: parts[0], fromName: "", to: parts[parts.length - 1], toName: "", codes: routeStr };
            }
            memRoutes.set(cs, { ts: now, route });
            if (route) out[cs] = route;
            if (cache) {
              const key = new Request(`https://miniedi.edge.cache/api/route/${cs}`, { method: "GET" });
              const toStore = new Response(JSON.stringify(route), {
                headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600, s-maxage=3600" },
              });
              ctx.waitUntil(cache.put(key, toStore).catch(() => {}));
            }
          }
        }
      }
    } catch {
      // Optional route enrichment
    }
  }

  return jsonResponse({ ok: true, routes: out });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === "OPTIONS" && pathname.startsWith("/api/")) {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        },
      });
    }

    if (pathname === "/api/flights" && request.method === "GET") {
      return handleFlights(ctx);
    }
    if (pathname === "/api/metar" && request.method === "GET") {
      return handleMetar(ctx);
    }
    if (pathname === "/api/routes" && request.method === "POST") {
      return handleRoutes(request, ctx);
    }
    if (pathname === "/api/health" && request.method === "GET") {
      return jsonResponse({ ok: true, airport: "EGPH", runtime: "cloudflare-workers" });
    }

    return env.ASSETS.fetch(request);
  },
};
