/**
 * Cloudflare Pages Function: POST /api/routes
 * Resolves origin -> destination airports for active callsigns via adsb.lol routeset,
 * caching each callsign for 1 hour in Cloudflare's edge cache.
 */

const EDI_LAT = 55.95;
const EDI_LON = -3.3725;
const USER_AGENT = "MiniEDI/1.0 (Edinburgh Airport Miniature Live Tracker)";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

const memRoutes = new Map(); // callsign -> { ts, route }

export async function onRequestPost(context) {
  let body;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse({ ok: false, routes: {}, error: "Invalid JSON" }, 400);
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
              context.waitUntil(cache.put(key, toStore).catch(() => {}));
            }
          }
        }
      }
    } catch {
      // Optional enrichment — return what we have
    }
  }

  return jsonResponse({ ok: true, routes: out });
}
