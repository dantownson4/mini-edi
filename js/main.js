import * as THREE from "three";
import { buildEdinburghAirport } from "./airport.js";
import { AircraftManager } from "./aircraft.js";
import { TrafficController } from "./traffic.js";
import { WeatherAtmosphere } from "./weather.js";
import { AirportAudio } from "./audio.js";
import { HudController } from "./ui.js";
import { MapView } from "./view.js";
import { Illustrator } from "./post.js";
import { MapSigns } from "./signs.js";
import { sizeLamps } from "./glow.js";

/**
 * Mini EDI: a live miniature map of Edinburgh Airport (EGPH). The 3D airport model is drawn as a
 * flat illustrated map from one fixed angle; see view.js for the camera and post.js for the look.
 */

// Lettering on textures needs its font before anything is drawn
await Promise.race([
  Promise.all(["700 40px Archivo", "italic 800 40px Archivo"].map((f) => document.fonts.load(f))),
  new Promise((done) => setTimeout(done, 2500)),
]).catch(() => {});

const IS_MOBILE = matchMedia("(pointer: coarse)").matches || Math.min(screen.width, screen.height) < 760;
let powerSaver = IS_MOBILE;

const container = document.getElementById("map");
// Avoid "high-performance" so desktop GPUs don't lock to max boost voltage / coil whine
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "default" });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = IS_MOBILE ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const view = new MapView(container);
const illustrator = new Illustrator(renderer, { mobile: IS_MOBILE });
const airport = buildEdinburghAirport({ mobile: IS_MOBILE });
scene.add(airport.group);
const aircraft = new AircraftManager(scene);
const weather = new WeatherAtmosphere(scene, { mobile: IS_MOBILE });
const traffic = new TrafficController();
const audio = new AirportAudio();

let selectedId = null;
let following = false;

function updateCard() {
  const ent = selectedId && aircraft.getEntity(selectedId);
  if (selectedId && !ent) return deselect();
  hud.setSelection(ent ? ent.data : null, following);
}

function selectFlight(id) {
  const ent = aircraft.getEntity(id);
  if (!ent) return;
  selectedId = id;
  following = true;
  aircraft.setSelected(id);
  const close = Math.min(view.maxPpu, (view.width * 0.2) / ent.length);
  view.flyTo(ent.pos.x, ent.pos.z, ent.pos.y > 2 ? Math.max(14, Math.min(26, view.goal.ppu)) : Math.max(view.goal.ppu, close * 0.8));
  updateCard();
}

function deselect() {
  selectedId = null;
  following = false;
  aircraft.setSelected(null);
  hud.setSelection(null, false);
}

function stopFollowing() {
  if (!following) return;
  following = false;
  updateCard();
}

function showPlace({ x, z, ppu }) {
  stopFollowing();
  view.flyTo(x, z, ppu);
}

const hud = new HudController({
  onFit: () => { stopFollowing(); view.fit(); },
  onZoom: (f) => view.zoomBy(f),
  onShowPlace: showPlace,
  onSelectFlight: selectFlight,
  onDeselectFlight: deselect,
  onSetFollow: (on) => { following = on; updateCard(); },
  onPortrait: (canvas) => aircraft.portrait(renderer, selectedId, canvas),
  onModeChange: (mode) => { deselect(); traffic.setMode(mode); },
  onTimeMode: (mode) => weather.setTimeMode(mode),
  onCycle: () => weather.toggleCycle(),
  onWeatherMode: (mode) => weather.setWeatherMode(mode),
  onToggleSound: () => audio.toggle(),
  onVolume: (v) => audio.setVolume(v),
  onLayer: (layer, on) => {
    if (layer === "paths") aircraft.setPathsVisible(on);
    if (layer === "names") signs.setVisible(on);
    if (layer === "clouds") illustrator.uniforms.cloudOn.value = on ? 1 : 0;
    if (layer === "tilt") illustrator.uniforms.tiltOn.value = on ? 1 : 0;
    if (layer === "eco") {
      powerSaver = on;
      resize();
    }
  },
});
const signs = new MapSigns(scene, document.getElementById("signs-layer"), showPlace);

if (IS_MOBILE) {
  // Start cool & battery-friendly on phones (user can still re-enable Tilt-Shift or 60fps in Layers)
  illustrator.uniforms.tiltOn.value = 0;
  hud.setLayerToggle("tilt", false);
  hud.setLayerToggle("eco", true);
}

view.onUserMove = stopFollowing;
view.onClick = (x, y) => {
  const id = aircraft.pick(view, x, y);
  if (id) selectFlight(id);
  else if (selectedId && !following) deselect();
};
let lastHoverCheck = 0;
view.onHover = (x, y) => {
  if (IS_MOBILE) return;
  const now = performance.now();
  if (now - lastHoverCheck < 65) return;
  lastHoverCheck = now;
  container.classList.toggle("over-plane", Boolean(aircraft.pick(view, x, y)));
};

weather.onWeatherUpdate = (wx) => {
  hud.updateWeather(wx);
  traffic.setActiveRunway(wx.activeRunway);
};
let offeredSim = false, quietNote = false;
traffic.onStatusChange = (status) => {
  hud.updateTrafficStatus(status);
  if (status.mode === "live" && traffic.lastLiveSuccess && !status.liveCount && !quietNote) {
    quietNote = true;
    hud.toast("No aircraft near Edinburgh right now. Simulated flights are in settings.", 7000);
  }
  if (status.mode === "live" && status.liveError && !offeredSim) {
    offeredSim = true;
    traffic.setMode("sim");
    const isLocal = location.protocol === "file:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
    hud.toast(
      isLocal
        ? "No live flight data here, showing simulated flights. Start the game with Play.bat for live flights."
        : "Live flight feed temporarily unavailable — showing simulated flights.",
      6000
    );
  }
};

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (hud.boardOpen) hud.openBoard(false);
    else if (hud.closeSettings()) return;
    else deselect();
    return;
  }
  if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
  const pan = { ArrowLeft: [120, 0], ArrowRight: [-120, 0], ArrowUp: [0, 120], ArrowDown: [0, -120] }[e.key];
  if (pan) { stopFollowing(); view.rate = 7; view.panBy(...pan); }
  else if (e.key === "+" || e.key === "=") view.zoomBy(1.5);
  else if (e.key === "-") view.zoomBy(1 / 1.5);
  else if (e.key === "0" || e.key === "Home") { stopFollowing(); view.fit(); }
  else if (e.key === "/" || e.key === "f") { e.preventDefault(); hud.openBoard(true); }
});

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  if (!w || !h) return;
  // Phones have small CSS viewports (~390x844), so 1.75x-2x DPR stays sharp while keeping total pixels low
  const maxDpr = IS_MOBILE ? (powerSaver ? 1.75 : 2) : (powerSaver ? 1.25 : 1.5);
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h);
  illustrator.setSize(w, h, dpr);
  view.resize(w, h);
  renderer.shadowMap.needsUpdate = true;
}
window.addEventListener("resize", resize);
resize();

weather.startPolling();
traffic.start();

let hudTimer = 1, shadowTimer = 1, elapsed = 0;

/** Advance everything by dt seconds and draw one frame. */
export function step(dt) {
  elapsed += dt;

  const flights = traffic.getActiveFlights(dt);
  aircraft.syncFlights(flights);
  aircraft.update(dt, elapsed, traffic.mode === "live", view);
  if (following) {
    const ent = aircraft.getEntity(selectedId);
    if (ent) view.follow(ent.pos);
  }
  view.update(dt);
  airport.update(dt, elapsed, weather.liveData);
  const shadowMoved = weather.update(dt, airport, view, illustrator.uniforms);
  signs.update(view, weather.night);
  sizeLamps(view.ppu, illustrator.uniforms.dpr.value);

  // Refresh shadows immediately when panning/zooming, otherwise ~10 Hz (or ~5 Hz in power saver) for moving planes/cars
  shadowTimer += dt;
  const shadowInterval = powerSaver ? 0.2 : 0.1;
  if (shadowMoved || shadowTimer >= shadowInterval) {
    shadowTimer = 0;
    renderer.shadowMap.needsUpdate = true;
  }

  hud.updateLabels(aircraft.entities, view);
  hudTimer += dt;
  if (hudTimer > 0.5) {
    hudTimer = 0;
    hud.updateFlights(flights);
    if (selectedId) updateCard();
  }

  let nearest = 999;
  for (const ent of aircraft.entities.values()) {
    if ((ent.data.speedKt || 0) > 8) nearest = Math.min(nearest, Math.hypot(ent.pos.x - view.x, ent.pos.z - view.z));
  }
  audio.update({
    closeness: THREE.MathUtils.clamp(Math.log(view.ppu / 4) / Math.log(12), 0, 1),
    nearestMovingJetDist: nearest,
    rainIntensity: weather.rain,
    windKt: weather.liveData.windKt,
  });
  illustrator.render(scene, view, elapsed);
}

// Frame-paced render loop (60 fps desktop cap kills 144-240 Hz coil whine; 30 fps on mobile/power saver; 0% when tab hidden)
let lastFrameMs = 0;
function loop(now) {
  if (document.hidden) return;
  const minInterval = powerSaver ? 1000 / 30 : 1000 / 60;
  if (lastFrameMs && now - lastFrameMs < minInterval * 0.85) return;
  const dt = lastFrameMs ? Math.min((now - lastFrameMs) / 1000, 0.1) : 1 / 60;
  lastFrameMs = now;
  step(dt);
}
renderer.setAnimationLoop(loop);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    renderer.setAnimationLoop(null);
    lastFrameMs = 0;
  } else {
    lastFrameMs = 0;
    renderer.shadowMap.needsUpdate = true;
    renderer.setAnimationLoop(loop);
  }
});

// For the browser console: const edi = await import("/js/main.js")
export { aircraft, illustrator, renderer, scene, traffic, view, weather };
