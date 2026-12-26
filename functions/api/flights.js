/**
 * Cloudflare Pages Function: GET /api/flights
 * Mirrors tools/serve.py's live ADS-B proxy with 4-second shared Cloudflare edge caching.
 */

const EDI_LAT = 55.95;
const EDI_LON = -3.3725;
const USER_AGENT = "MiniEDI/1.0 (Edinburgh Airport Miniature Live Tracker)";

const FLIGHT_SOURCES = [
  ["airplanes.live", `https://api.airplanes.live/v2/point/${EDI_LAT}/${EDI_LON}/22`],
  ["adsb.lol", `https://api.adsb.lol/v2/point/${EDI_LAT}/${EDI_LON}/22`],
  ["adsb.fi", `https://opendata.adsb.fi/api/v2/lat/${EDI_LAT}/lon/${EDI_LON}/dist/22`],
];

async function fetchJson(url, timeoutMs = 5500) {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function jsonResponse(body, { status = 200, cacheSeconds = 0 } = {}) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": cacheSeconds > 0
      ? `public, max-age=${Math.max(1, cacheSeconds - 1)}, s-maxage=${cacheSeconds}`
      : "no-store",
  };
  return new Response(JSON.stringify(body), { status, headers });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

let memCache = { ts: 0, body: null };

export async function onRequestGet(context) {
  const now = Date.now();
  if (memCache.body && now - memCache.ts < 3500) {
    return jsonResponse(memCache.body, { cacheSeconds: 4 });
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
      memCache = { ts: now, body: payload };
      const res = jsonResponse(payload, { cacheSeconds: 4 });
      if (cache) context.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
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
    memCache = { ts: now, body: payload };
    const res = jsonResponse(payload, { cacheSeconds: 5 });
    if (cache) context.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
    return res;
  } catch (err) {
    errors.push(`opensky: ${err.message}`);
  }

  return jsonResponse({ ok: false, source: "none", now, ac: [], errors }, { status: 200 });
}
