import * as THREE from "three";
import { EDI } from "./config.js";
import { RIGHT, UP } from "./view.js";

/**
 * Live Edinburgh Airport (EGPH) weather and the light on the map.
 * Syncs with Open-Meteo (direct CORS) and the official EGPH METAR (via the local proxy). The time
 * of day (auto, dawn, day, dusk, night) and the weather (live, clear, rain, haar) can be overridden.
 */

const WMO_DESC = {
  0: "Clear Sky",
  1: "Mostly Clear",
  2: "Partly Cloudy",
  3: "Overcast",
  45: "Scottish Haar / Fog",
  48: "Freezing Fog",
  51: "Light Drizzle",
  53: "Drizzle",
  55: "Dense Drizzle",
  61: "Light Rain",
  63: "Moderate Rain",
  65: "Heavy Rain",
  71: "Light Snow",
  73: "Snow",
  75: "Heavy Snow",
  80: "Rain Showers",
  81: "Heavy Showers",
  82: "Violent Showers",
  95: "Thunderstorm",
};

/** Hour of the day in Edinburgh, as a decimal. */
function edinburghHour() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", hour: "numeric", minute: "numeric", hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
  return get("hour") + get("minute") / 60;
}

/** Shares of dawn, day, dusk and night at an hour, with approximate sunrise and sunset at 55.95 N. */
function daylight(hour) {
  const now = new Date();
  const dayOfYear = Math.floor((now - new Date(now.getFullYear(), 0, 1)) / 86400000);
  const seasonal = Math.cos(((dayOfYear - 172) / 365) * Math.PI * 2); // +1 midsummer, -1 midwinter
  const sunrise = 6.5 - seasonal * 2.1, sunset = 18.7 + seasonal * 3.1;
  const w = { dawn: 0, day: 0, dusk: 0, night: 0 };
  const blend = (from, via, to, t) => {
    if (t < 0.5) { w[from] = 1 - t * 2; w[via] = t * 2; } else { w[via] = 2 - t * 2; w[to] = t * 2 - 1; }
  };
  if (hour > sunrise - 0.8 && hour < sunrise + 1) blend("night", "dawn", "day", (hour - sunrise + 0.8) / 1.8);
  else if (hour > sunset - 1 && hour < sunset + 0.8) blend("day", "dusk", "night", (hour - sunset + 1) / 1.8);
  else w[hour >= sunrise + 1 && hour <= sunset - 1 ? "day" : "night"] = 1;
  return w;
}

/**
 * Light for each part of the day. `dir`: where the sun stands, as [towards screen right, towards
 * the top of the screen, up]. By day that is the south-west, the real afternoon sun.
 */
const hex = (h) => new THREE.Color(h);
const LIGHT = {
  dawn: { dir: [0.75, 0.2, 0.5], sun: hex(0xffc7a0), sunI: 2.1, sky: hex(0xa9b8e0), ground: hex(0x8f86a0), skyI: 1.45, night: 0.3,
    grade: hex(0xfaf0f0), lit: hex(0xffe4d2), shade: hex(0x9a94b8), haze: hex(0xd9c8cc), exposure: 0.98 },
  day: { dir: [-0.62, 0.22, 0.82], sun: hex(0xfff2db), sunI: 2.75, sky: hex(0xc3dbf5), ground: hex(0x8d9d92), skyI: 1.6, night: 0,
    grade: hex(0xffffff), lit: hex(0xf9fbff), shade: hex(0x8fabcc), haze: hex(0xc7d3de), exposure: 1 },
  dusk: { dir: [-0.85, 0.1, 0.42], sun: hex(0xffb98a), sunI: 2.5, sky: hex(0xa3aada), ground: hex(0x8d8096), skyI: 1.55, night: 0.42,
    grade: hex(0xfff0ea), lit: hex(0xffc6a0), shade: hex(0x7a6f9e), haze: hex(0xb9a3b4), exposure: 0.95 },
  night: { dir: [0.5, 0.35, 0.75], sun: hex(0x8fb0e6), sunI: 0.42, sky: hex(0x6488c4), ground: hex(0x2c4068), skyI: 0.68, night: 1,
    grade: hex(0xf0f6ff), lit: hex(0x5a7196), shade: hex(0x1c2e4e), haze: hex(0x33476b), exposure: 1 },
};
const TIMES = Object.keys(LIGHT);
const CYCLE_SECONDS = 48;

export class WeatherAtmosphere {
  constructor(scene, { mobile = false } = {}) {
    this.scene = scene;
    this.timeMode = "auto"; // "auto" | "dawn" | "day" | "dusk" | "night"
    this.wxMode = "live";   // "live" | "clear" | "rain" | "fog"
    this.cycling = false;
    this.cycleHour = 0;

    this.liveData = {
      tempC: 9,
      windDeg: 240,
      windKt: 12,
      pressureHpa: 1012,
      wmoCode: 2,
      condition: "Partly Cloudy",
      isRaining: false,
      isFoggy: false,
      cloudCover: 45,
      rawMetar: "Loading EGPH METAR…",
      activeRunway: "24",
    };

    this.weights = { dawn: 0, day: 0, dusk: 0, night: 0, ...daylight(edinburghHour()) };
    this.night = 0;
    this.rain = 0;
    this.haar = 0;
    this.cover = 0.35;
    this.drift = new THREE.Vector2(130, 40);
    this.onWeatherUpdate = null;

    const shadowRes = mobile ? 1024 : 2048;
    this.sky = new THREE.HemisphereLight(0xffffff, 0x888888, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(shadowRes, shadowRes);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 900;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    scene.add(this.sky, this.sun, this.sun.target);
    this.dir = new THREE.Vector3(0, 1, 0);
    this._lastShadowKey = "";
  }

  startPolling() {
    this.fetchLiveWeather();
    setInterval(() => this.fetchLiveWeather(), 180000);
  }

  async fetchLiveWeather() {
    // 1. Open-Meteo (free, no key, direct CORS)
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${EDI.lat}&longitude=${EDI.lon}` +
        `&current=temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,surface_pressure` +
        `&wind_speed_unit=kn`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        const cur = data.current || {};
        const code = Number(cur.weather_code ?? 2);
        const windDeg = Math.round(Number(cur.wind_direction_10m ?? 240));
        const windKt = Math.round(Number(cur.wind_speed_10m ?? 10));

        this.liveData.tempC = Math.round(Number(cur.temperature_2m ?? 9));
        this.liveData.windDeg = windDeg;
        this.liveData.windKt = windKt;
        this.liveData.pressureHpa = Math.round(Number(cur.surface_pressure ?? 1012));
        this.liveData.cloudCover = Number(cur.cloud_cover ?? 50);
        this.liveData.wmoCode = code;
        this.liveData.condition = WMO_DESC[code] || "Cloudy";
        this.liveData.isRaining = [51, 53, 55, 61, 63, 65, 80, 81, 82, 95].includes(code);
        this.liveData.isFoggy = [45, 48].includes(code);
        this.liveData.activeRunway = this._computeActiveRunway(windDeg);
      }
    } catch {
      // Keep graceful defaults
    }

    // 2. Official EGPH METAR via local Python proxy if available
    if (window.location.protocol.startsWith("http")) {
      try {
        const res = await fetch("/api/metar", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (data.ok && data.metar) {
            const m = data.metar;
            this.liveData.rawMetar = m.rawOb || "EGPH METAR available";
            if (typeof m.wdir === "number") {
              this.liveData.windDeg = Math.round(m.wdir);
              this.liveData.activeRunway = this._computeActiveRunway(this.liveData.windDeg);
            }
            if (typeof m.wspd === "number") this.liveData.windKt = Math.round(m.wspd);
            if (typeof m.temp === "number") this.liveData.tempC = Math.round(m.temp);
            if (typeof m.altim === "number") this.liveData.pressureHpa = Math.round(m.altim);
          } else {
            this.liveData.rawMetar = this._synthesizeMetar();
          }
        }
      } catch {
        this.liveData.rawMetar = this._synthesizeMetar();
      }
    } else {
      this.liveData.rawMetar = this._synthesizeMetar();
    }

    if (this.onWeatherUpdate) this.onWeatherUpdate(this.liveData);
  }

  _computeActiveRunway(windDeg) {
    // Runway 24 faces 239°, Runway 06 faces 059°. Boundary perpendicular is 149° / 329°.
    return windDeg >= 149 && windDeg <= 329 ? "24" : "06";
  }

  _synthesizeMetar() {
    const d = this.liveData;
    const wdir = String(d.windDeg).padStart(3, "0");
    const wspd = String(d.windKt).padStart(2, "0");
    const temp = d.tempC < 0 ? `M${String(Math.abs(d.tempC)).padStart(2, "0")}` : String(d.tempC).padStart(2, "0");
    const wx = d.isRaining ? " -RA" : d.isFoggy ? " BR" : "";
    return `EGPH LIVE ${wdir}${wspd}KT 9999${wx} ${temp}/${temp} Q${d.pressureHpa}`;
  }

  setTimeMode(mode) {
    this.cycling = false;
    this.timeMode = mode;
  }

  /** Run through a whole day in under a minute, starting from now. */
  toggleCycle() {
    this.cycling = !this.cycling;
    if (this.cycling) this.cycleHour = edinburghHour();
    return this.cycling;
  }

  setWeatherMode(mode) {
    this.wxMode = mode;
  }

  update(dt, airport, view, uniforms) {
    // Part of the day
    let target;
    if (this.cycling) {
      this.cycleHour = (this.cycleHour + (dt * 24) / CYCLE_SECONDS) % 24;
      target = daylight(this.cycleHour);
    } else target = this.timeMode === "auto" ? daylight(edinburghHour()) : { [this.timeMode]: 1 };
    const ease = 1 - Math.exp(-(this.cycling ? 8 : 2.4) * dt);
    for (const t of TIMES) this.weights[t] += ((target[t] || 0) - this.weights[t]) * ease;
    const mixNumber = (key) => TIMES.reduce((sum, t) => sum + LIGHT[t][key] * this.weights[t], 0);
    const mixColor = (key, out) => {
      out.setRGB(0, 0, 0);
      for (const t of TIMES) {
        const c = LIGHT[t][key], w = this.weights[t];
        out.r += c.r * w; out.g += c.g * w; out.b += c.b * w;
      }
      return out;
    };

    // Weather
    const live = this.wxMode === "live";
    const raining = this.wxMode === "rain" || (live && this.liveData.isRaining);
    const foggy = this.wxMode === "fog" || (live && this.liveData.isFoggy);
    const slow = 1 - Math.exp(-1.6 * dt);
    this.rain += ((raining ? 1 : 0) - this.rain) * slow;
    this.haar += ((foggy ? 1 : 0) - this.haar) * slow;
    const cover = raining ? 0.5 : this.wxMode === "clear" ? 0.12 : live ? 0.15 + this.liveData.cloudCover / 330 : 0.35;
    this.cover += (cover - this.cover) * slow;
    const dull = 1 - 0.42 * Math.max(this.rain, this.haar);

    // Lights
    this.night = mixNumber("night");
    mixColor("sun", this.sun.color);
    mixColor("sky", this.sky.color);
    mixColor("ground", this.sky.groundColor);
    this.sun.intensity = mixNumber("sunI") * dull;
    this.sky.intensity = mixNumber("skyI") * (1 + 0.12 * (1 - dull));
    this.dir.set(0, 0, 0);
    for (const t of TIMES) {
      const [r, u, y] = LIGHT[t].dir, w = this.weights[t];
      this.dir.addScaledVector(RIGHT, r * w).addScaledVector(UP, u * w);
      this.dir.y += y * w;
    }
    this.dir.normalize();
    const shadowMoved = this.fitShadow(view);

    airport.setNightFactor(this.night);
    airport.setRainWetness(this.rain);

    // Clouds drift with the wind, a little faster than life
    const windRad = (((this.liveData.windDeg + 180) % 360) * Math.PI) / 180;
    const speed = 0.5 + this.liveData.windKt * 0.09;
    this.drift.x -= Math.sin(windRad) * speed * dt;
    this.drift.y += Math.cos(windRad) * speed * dt;
    const u = uniforms;
    u.wind.value.copy(this.drift);
    u.cover.value = this.cover;
    u.night.value = this.night;
    u.rain.value = this.rain;
    u.haar.value = this.haar;
    u.exposure.value = mixNumber("exposure") * (1 - 0.08 * this.rain);
    mixColor("lit", u.cloudLit.value).multiplyScalar(1 - 0.2 * this.rain);
    mixColor("shade", u.cloudShade.value).multiplyScalar(1 - 0.12 * this.rain);
    mixColor("haze", u.haze.value);
    mixColor("grade", u.grade.value);
    const lift = 16 / Math.max(0.4, this.dir.y);
    u.sunShift.value.set(-this.dir.x * lift, -this.dir.z * lift);
    return shadowMoved;
  }

  /** Shadows cover exactly what is on screen, so they are sharp when zoomed in. */
  fitShadow(view) {
    const cam = this.sun.shadow.camera;
    const r = Math.min(300, view.radius * 1.06 + 6);
    let moved = false;
    if (Math.abs(cam.right - r) > r * 0.002) {
      cam.left = cam.bottom = -r;
      cam.right = cam.top = r;
      cam.updateProjectionMatrix();
      moved = true;
    }
    // Move in whole shadow pixels, otherwise edges shimmer while panning
    const texel = (2 * r) / this.sun.shadow.mapSize.x;
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), this.dir).normalize();
    const up = new THREE.Vector3().crossVectors(this.dir, right);
    const c = new THREE.Vector3(view.x, 0, view.z);
    const a = Math.round(c.dot(right) / texel) * texel, b = Math.round(c.dot(up) / texel) * texel;
    c.copy(right).multiplyScalar(a).addScaledVector(up, b);
    const key = `${a.toFixed(2)},${b.toFixed(2)},${this.dir.x.toFixed(3)},${this.dir.y.toFixed(3)}`;
    if (key !== this._lastShadowKey) {
      this._lastShadowKey = key;
      this.sun.target.position.copy(c);
      this.sun.position.copy(c).addScaledVector(this.dir, 450);
      this.sun.target.updateMatrixWorld();
      moved = true;
    }
    return moved;
  }
}
