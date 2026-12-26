/**
 * Cloudflare Pages Function: GET /api/metar
 * Proxies official EGPH METAR from aviationweather.gov with 3-minute edge caching.
 */

const USER_AGENT = "MiniEDI/1.0 (Edinburgh Airport Miniature Live Tracker)";

function jsonResponse(body, { status = 200, cacheSeconds = 0 } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": cacheSeconds > 0
        ? `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}`
        : "no-store",
    },
  });
}

let memMetar = { ts: 0, body: null };

export async function onRequestGet(context) {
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
    const resp = await fetch("https://aviationweather.gov/api/data/metar?ids=EGPH&format=json", {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const metar = Array.isArray(data) && data.length > 0 ? data[0] : null;
    const result = { ok: Boolean(metar), metar, fetchedAt: now };
    if (metar) memMetar = { ts: now, body: result };
    const res = jsonResponse(result, { cacheSeconds: metar ? 180 : 30 });
    if (cache) context.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
    return res;
  } catch (err) {
    return jsonResponse({ ok: false, metar: null, error: err.message });
  }
}
