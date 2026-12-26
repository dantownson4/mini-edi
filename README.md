# Mini EDI — Live Miniature Edinburgh Airport (EGPH)

An illustrated live map of **Edinburgh Airport (EGPH / EDI)** with real-time ADS-B flight tracking, styled after [minischiphol.nl](https://minischiphol.nl). The airport is a to-scale 3D model drawn from one fixed angle without perspective, so it reads as a flat, hand-painted map.

## Quick Start

Double-click **`Play.bat`** (or run `python tools/serve.py --open`).

This starts a zero-dependency local Python web server on `http://localhost:8124/` with built-in CORS-free proxies for:
- **Live ADS-B Air Traffic** (`/api/flights` — pulls real-time traffic around Edinburgh Airport from `airplanes.live`, `adsb.lol`, `adsb.fi`, and OpenSky Network)
- **Live Flight Routes** (`/api/routes` — origin & destination airport codes via `adsb.lol` routeset)
- **Live EGPH METAR** (`/api/metar` — official aviationweather.gov METAR alongside Open-Meteo weather)

## Features

- **Edinburgh Airport to scale from OpenStreetMap data** (1 unit = 10 m):
  - **Runway 06/24** (2,552 x 45 m) with its real displaced thresholds, stopways and markings, PAPI and approach lights, and wet-runway sheen in rain
  - Every taxiway centreline, apron, holding point and numbered stand, plus the closed **Runway 12/30**
  - **Terminal** from its individually mapped parts: main concourse, check-in hall, west pier, east expansion, elevated walkways, south-east pier and the pier extension under construction, with jet bridges on the contact stands
  - **56.7 m control tower**, multi-storey car park, plaza canopies, tram stop, hotels, fire station, fuel farm, cargo sheds, hangar and the **Royal Highland Centre** halls
  - The real **road network** for several kilometres around (A8, Eastfield Road, Gogar, M8/M9, Newbridge) with bridges, markings and left-hand traffic, **Edinburgh Trams**, the railway, River Almond, fields, woods, car parks and about 10,000 surrounding buildings
- **Live ADS-B + Realistic Schedule Simulator**:
  - Switch anytime between **LIVE** ADS-B flights and **SIM** (authentic Edinburgh airlines including Loganair, easyJet, Ryanair, British Airways, Jet2, KLM, Emirates, Aer Lingus, Lufthansa, United, and Qatar Airways)
  - Aircraft drawn at their real length and wingspan for about 90 types, with simplified airline colours, navigation lights, shadows and flight paths
  - Click an aircraft, its label or a row on the split-flap board to follow it and open its flight card
- **Find panel**: flights, stands and places in one searchable split-flap board
- **Map layers**: flight labels, flight paths, runway and place names, clouds and shadows, tilt-shift lens
- **Light and weather**: follows Edinburgh time and live weather, or pick dawn / day / dusk / night, a 48-second day cycle, and clear / rain / haar
- Optional ambient sound that changes with the zoom, wind, rain and nearby jets

## Map data pipeline

The scene is generated; edit the scripts rather than the files in `assets/`.

1. `python tools/fetch_osm.py` downloads the area from OpenStreetMap to `tools/edi_osm.json.gz` (only needed to refresh the map).
2. `python tools/build_world_data.py` (needs `pip install shapely`) writes `assets/edi_airfield.json`, `assets/edi_world.json` and `tools/campus_buildings.json`.
3. `blender --background --python tools/build_airport_blender.py` (Blender 5.x) builds the airport buildings: `assets/edinburgh_airport_buildings.glb` and the editable `assets/edinburgh_airport.blend`.

In the game, `js/airfield.js` draws the pavement, markings and lights, `js/world.js` the surroundings, `js/ground_traffic.js` the vehicles, and `js/layout.js` routes simulated aircraft along the real taxiways. `js/view.js` is the fixed-angle camera, `js/paint.js` makes the ground textures and `js/post.js` adds the ink lines, clouds, lens blur and rain. Place names and their positions are in `js/config.js`.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License. Building heights that are not tagged in the map data are estimates.

## Controls

- **Drag**: move the map · **Scroll, pinch, `+` / `-`**: zoom · **Arrow keys**: move · **`0`** or the name sign: whole airport
- **Click an aircraft, label or board row**: follow it · **`F`** or **`/`**: find · **`Esc`**: close
