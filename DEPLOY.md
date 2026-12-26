# Deploying Mini EDI to Cloudflare Pages (Free)

Mini EDI is ready to deploy directly to **Cloudflare Pages** with zero build step. The `functions/api/` directory mirrors `tools/serve.py` 1:1 (`/api/flights`, `/api/metar`, `/api/routes`, `/api/health`) and adds shared Cloudflare edge caching so multiple visitors don't hammer upstream ADS-B APIs.

---

## Option 1: Deploy via GitHub (Recommended, auto-updates on push)

1. **Create a GitHub repository** (public or private) and push the `MiniEDI` folder to it.
   - `.gitignore` automatically excludes the heavy `.blend` source files and raw OSM dumps so only the ~7 MB web app is pushed.
2. Go to the **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
3. Select your `MiniEDI` repository.
4. Use these exact build settings:
   - **Framework preset:** `None`
   - **Build command:** *(leave empty)*
   - **Build output directory:** `.` (or leave empty / root)
5. Click **Save and Deploy**.

Within ~30 seconds, your site will be live at `https://mini-edi.pages.dev` (and you can attach any custom domain for free under **Custom domains**).

---

## Option 2: Direct Upload (No GitHub needed)

If you have Node.js installed and prefer deploying straight from your PC:

```bash
npx wrangler pages deploy . --project-name mini-edi
```

*(Note: when using Direct Upload rather than GitHub, temporarily move `assets/edinburgh_airport.blend*` and `tools/edi_osm.json*` out of the folder or use GitHub so you don't upload unused source files.)*

---

## How the Live Proxy Works on Cloudflare

| Endpoint | Upstream Source | Shared Edge Cache |
|---|---|---|
| `GET /api/flights` | `airplanes.live` → `adsb.lol` → `adsb.fi` → OpenSky | 4 seconds |
| `GET /api/metar` | `aviationweather.gov` (EGPH) | 3 minutes |
| `POST /api/routes` | `adsb.lol/api/0/routeset` | 1 hour per callsign |
| `GET /api/health` | Status check | None |

Local development via `Play.bat` (`tools/serve.py`) continues working identically alongside Cloudflare Pages.
