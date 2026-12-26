"""
Local web server and live ADS-B / METAR / route proxy for Mini EDI (Edinburgh Airport).
Usage: python tools/serve.py [port] [--open]
Zero external dependencies (Python 3 standard library only).
"""
import functools
import http.server
import json
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT_ARGS = [a for a in sys.argv[1:] if a.isdigit()]
PORT = int(PORT_ARGS[0]) if PORT_ARGS else 8124

EDI_LAT = 55.9500
EDI_LON = -3.3725
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

# Simple in-memory caches so we stay very gentle on public community APIs
_cache = {
    "flights": {"ts": 0.0, "data": None, "source": None},
    "metar": {"ts": 0.0, "data": None},
    "routes": {},  # callsign -> {"ts": float, "route": dict}
}

FR24_URL = (
    "https://data-cloud.flightradar24.com/zones/fcgi/feed.js"
    "?faa=1&satellite=1&mlat=1&flarm=1&adsb=1&gnd=1&air=1&vehicles=0&estimated=1&maxage=14400&gliders=0&stats=0"
    "&bounds=56.25,55.65,-3.95,-2.75"
)

FLIGHT_SOURCES = [
    ("adsb.fi", f"https://opendata.adsb.fi/api/v2/lat/{EDI_LAT}/lon/{EDI_LON}/dist/22"),
    ("adsb.lol", f"https://api.adsb.lol/v2/point/{EDI_LAT}/{EDI_LON}/22"),
]


def _http_json(url: str, method: str = "GET", payload=None, timeout: float = 6.0):
    body = None
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_flights():
    now = time.time()
    if _cache["flights"]["data"] is not None and (now - _cache["flights"]["ts"]) < 3.0:
        return _cache["flights"]["data"]

    errors = []

    # 1. Flightradar24 live zone feed (ground + air + routes)
    try:
        data = _http_json(FR24_URL, timeout=5.5)
        ac = []
        for k, v in (data or {}).items():
            if not isinstance(v, list) or len(v) < 15:
                continue
            try:
                lat, lon = float(v[1]), float(v[2])
            except (TypeError, ValueError):
                continue
            on_ground = bool(v[14])
            cs = str(v[16] or v[13] or v[9] or v[0] or k).strip()
            frm = str(v[11] or "").strip().upper()
            to = str(v[12] or "").strip().upper()
            ac.append({
                "hex": str(v[0] or k).strip().lower(),
                "flight": cs,
                "r": str(v[9] or "").strip().upper(),
                "t": str(v[8] or "").strip().upper(),
                "lat": lat,
                "lon": lon,
                "track": float(v[3] or 0),
                "alt_baro": "ground" if on_ground else int(v[4] or 0),
                "gs": float(v[5] or 0),
                "squawk": str(v[6] or ""),
                "baro_rate": int(v[15] or 0),
                "route": {"from": frm, "fromName": "", "to": to, "toName": ""} if (frm or to) else None,
                "seen_pos": 1.0,
            })
        result = {"ok": True, "source": "live radar", "now": int(now * 1000), "ac": ac}
        _cache["flights"] = {"ts": now, "data": result, "source": "live radar"}
        return result
    except Exception as exc:
        errors.append(f"fr24: {exc}")

    # 2. Community ADS-B feeds
    for name, url in FLIGHT_SOURCES:
        try:
            data = _http_json(url, timeout=5.5)
            ac = data.get("ac") or data.get("aircraft") or []
            result = {
                "ok": True,
                "source": name,
                "now": int(now * 1000),
                "ac": ac,
            }
            _cache["flights"] = {"ts": now, "data": result, "source": name}
            return result
        except Exception as exc:
            errors.append(f"{name}: {exc}")

    # OpenSky fallback (bbox around Edinburgh Airport)
    try:
        os_url = (
            "https://opensky-network.org/api/states/all"
            "?lamin=55.65&lomin=-3.95&lamax=56.25&lomax=-2.75"
        )
        data = _http_json(os_url, timeout=6.0)
        states = data.get("states") or []
        ac = []
        for s in states:
            if s[5] is None or s[6] is None:
                continue
            on_ground = bool(s[8])
            alt_m = s[7] if s[7] is not None else s[13]
            alt_ft = "ground" if on_ground else (round(alt_m * 3.28084) if alt_m is not None else 0)
            vel_ms = s[9] or 0.0
            vr_ms = s[11] or 0.0
            ac.append({
                "hex": (s[0] or "").strip().lower(),
                "flight": (s[1] or "").strip(),
                "lon": s[5],
                "lat": s[6],
                "alt_baro": alt_ft,
                "gs": round(vel_ms * 1.94384, 1),
                "track": s[10] if s[10] is not None else 0.0,
                "baro_rate": round(vr_ms * 196.85),
                "squawk": s[14] or "",
                "seen_pos": 1.0,
            })
        result = {"ok": True, "source": "opensky", "now": int(now * 1000), "ac": ac}
        _cache["flights"] = {"ts": now, "data": result, "source": "opensky"}
        return result
    except Exception as exc:
        errors.append(f"opensky: {exc}")

    return {"ok": False, "source": "none", "now": int(now * 1000), "ac": [], "errors": errors}


def fetch_metar():
    now = time.time()
    if _cache["metar"]["data"] is not None and (now - _cache["metar"]["ts"]) < 180.0:
        return _cache["metar"]["data"]
    try:
        url = "https://aviationweather.gov/api/data/metar?ids=EGPH&format=json"
        data = _http_json(url, timeout=6.0)
        metar = data[0] if isinstance(data, list) and data else None
        result = {"ok": bool(metar), "metar": metar, "fetchedAt": int(now * 1000)}
        _cache["metar"] = {"ts": now, "data": result}
        return result
    except Exception as exc:
        return {"ok": False, "metar": None, "error": str(exc)}


def fetch_routes(planes_req):
    now = time.time()
    out = {}
    to_query = []

    for item in planes_req[:25]:
        cs = str(item.get("callsign", "")).strip().upper()
        if not cs or len(cs) < 3:
            continue
        cached = _cache["routes"].get(cs)
        if cached and (now - cached["ts"]) < 3600.0:
            if cached["route"]:
                out[cs] = cached["route"]
        else:
            to_query.append({
                "callsign": cs,
                "lat": float(item.get("lat", EDI_LAT)),
                "lng": float(item.get("lng", EDI_LON)),
            })

    if to_query:
        try:
            resp = _http_json(
                "https://api.adsb.lol/api/0/routeset",
                method="POST",
                payload={"planes": to_query},
                timeout=5.5,
            )
            if isinstance(resp, list):
                for entry in resp:
                    cs = str(entry.get("callsign", "")).strip().upper()
                    airports = entry.get("_airports") or []
                    route_str = entry.get("airport_codes") or ""
                    if len(airports) >= 2:
                        route = {
                            "from": airports[0].get("iata") or airports[0].get("icao") or "",
                            "fromName": airports[0].get("name") or "",
                            "to": airports[-1].get("iata") or airports[-1].get("icao") or "",
                            "toName": airports[-1].get("name") or "",
                            "codes": route_str,
                        }
                    elif "-" in route_str:
                        parts = route_str.split("-")
                        route = {"from": parts[0], "fromName": "", "to": parts[-1], "toName": "", "codes": route_str}
                    else:
                        route = None
                    if cs:
                        _cache["routes"][cs] = {"ts": now, "route": route}
                        if route:
                            out[cs] = route
        except Exception:
            pass

    return {"ok": True, "routes": out}


class MiniEDIHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".glb": "model/gltf-binary",
        ".gltf": "model/gltf+json",
    }

    def _send_json(self, obj, status=200):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(raw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/flights":
            return self._send_json(fetch_flights())
        if path == "/api/metar":
            return self._send_json(fetch_metar())
        if path == "/api/health":
            return self._send_json({"ok": True, "airport": "EGPH"})
        if any(part.startswith(".") for part in path.split("/") if part):
            return self.send_error(404)
        super().do_GET()

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/routes":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(min(length, 65536))
                body = json.loads(raw.decode("utf-8")) if raw else {}
                planes = body.get("planes") if isinstance(body, dict) else []
                return self._send_json(fetch_routes(planes or []))
            except Exception as exc:
                return self._send_json({"ok": False, "routes": {}, "error": str(exc)}, status=400)
        return self.send_error(404)

    def log_message(self, fmt, *a):
        if len(a) > 1 and str(a[1]).startswith(("4", "5")):
            super().log_message(fmt, *a)


if __name__ == "__main__":
    url = f"http://localhost:{PORT}/"
    handler = functools.partial(MiniEDIHandler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler) as srv:
        print(f"Mini EDI (Edinburgh Airport) running at {url}  (Ctrl+C to stop)", flush=True)
        if "--open" in sys.argv:
            webbrowser.open(url)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
