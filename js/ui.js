import { AIRCRAFT_NAMES, GATE_SIGNS, PLACES, getAirlineInfo } from "./config.js";
import { getAirportName } from "./airports.js";
import { STANDS } from "./layout.js";
import { drawMatrix } from "./matrix.js";

/** On-screen signs and panels: split-flap board, clock, weather, layers menu, flight card and labels. */

// Icon letter and wording per flight phase
const PHASES = {
  APPROACH: ["▼", "on approach"], FINAL: ["▼", "landing"], INBOUND: ["▼", "in the area"], RUNWAY: ["▼", "on the runway"],
  TAKEOFF: ["▲", "taking off"], CLIMBING: ["▲", "climbing out"], "LINE UP": ["▲", "lining up"],
  HOLDING: ["‖", "holding"], TAXIING: ["▶", "taxiing"], PUSHBACK: ["◀", "pushing back"],
  "AT GATE": ["P", "parked"], OVERFLYING: ["▶", "passing over"],
};
// The mini board shows what is moving first
const URGENCY = ["TAKEOFF", "FINAL", "RUNWAY", "LINE UP", "APPROACH", "CLIMBING", "PUSHBACK", "HOLDING", "TAXIING", "AT GATE", "INBOUND", "OVERFLYING"];
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const WX_ICONS = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M5.600 18.400 7 17M17 7l1.400-1.400"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 11a3.500 3.500 0 0 0 1 7z"/>',
  rain: '<path d="M7 14h10a3.700 3.700 0 0 0 .5-7.400A5.500 5.500 0 0 0 7 7.500 3.300 3.300 0 0 0 7 14zM8 17l-1 3M12.500 17l-1 3M17 17l-1 3"/>',
  fog: '<path d="M4 8h16M6 12h12M4 16h16"/>',
};
const FLAP_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const $ = (id) => document.getElementById(id);
const airlineName = (a) => (a.name === "General Aviation" || /^Flight /.test(a.name) ? "" : a.name);

/** Text on flaps that rattle through a few characters when it changes. */
class Flaps {
  constructor(parent, length, cls = "") {
    this.length = length;
    this.el = document.createElement("span");
    this.el.className = `flaps ${cls}`;
    this.el.style.width = `calc(var(--cell) * ${length})`;
    parent.appendChild(this.el);
    this.shown = "";
    this.text = "";
  }

  set(text) {
    const next = (text || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").slice(0, this.length).padEnd(this.length);
    if (next === this.text) return;
    this.text = next;
    clearInterval(this.timer);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden || !this.shown) {
      this.el.textContent = this.shown = next;
      return;
    }
    let step = 0;
    const from = this.shown;
    this.timer = setInterval(() => {
      step++;
      this.shown = [...next].map((ch, i) => {
        if (step > 4 + i * 0.35 || ch === from[i]) return ch;
        return ch === " " && step > 2 ? " " : FLAP_CHARS[(Math.random() * FLAP_CHARS.length) | 0];
      }).join("");
      this.el.textContent = this.shown;
      if (this.shown === next) clearInterval(this.timer);
    }, 45);
  }
}

class FlapRow {
  /** @param columns [[length, cssClass], ...] */
  constructor(parent, columns, onClick) {
    this.el = document.createElement("button");
    this.el.type = "button";
    this.el.className = "flap-row";
    this.logo = document.createElement("span");
    this.logo.className = "logo";
    this.el.appendChild(this.logo);
    this.cols = columns.map(([n, cls]) => {
      if (n) return new Flaps(this.el, n, cls);
      const icon = document.createElement("i");
      icon.className = "phase-icon";
      this.el.appendChild(icon);
      return { set: (t) => { if (icon.textContent !== t) icon.textContent = t; } };
    });
    this.el.addEventListener("click", () => this.item && onClick(this.item));
    parent.appendChild(this.el);
  }

  set(item, badge, color, values, selected) {
    this.item = item;
    if (this.logo.textContent !== badge) this.logo.textContent = badge;
    if (this.color !== color) this.logo.style.background = this.color = color;
    values.forEach((v, i) => this.cols[i].set(v));
    this.el.classList.toggle("selected", Boolean(selected));
  }
}

export class HudController {
  constructor(callbacks) {
    this.cb = callbacks;
    this.selectedId = null;
    this.flights = [];
    this.tab = "flights";
    this.query = "";
    this.showLabels = true;
    this.tags = new Map();
    this.fullRows = [];
    this.miniRows = [0, 1, 2].map(() => new FlapRow($("mini-rows"), [[8], [11, "soft"], [4], [0]], (f) => this.cb.onSelectFlight(f.id)));
    this.bind();
    this.buildClock();
  }

  bind() {
    const { cb } = this;
    $("btn-home").onclick = $("btn-fit").onclick = () => cb.onFit();
    $("btn-in").onclick = () => cb.onZoom(1.7);
    $("btn-out").onclick = () => cb.onZoom(1 / 1.7);
    $("btn-find").onclick = () => this.openBoard(true);
    $("btn-board-close").onclick = () => this.openBoard(false);
    $("search").oninput = (e) => { this.query = e.target.value.trim().toLowerCase(); this.renderBoard(); };
    $("search").onkeydown = (e) => { if (e.key === "Enter") this.fullRows[0]?.el.click(); };
    for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => this.setTab(b.dataset.tab);

    const toggle = (button, panel) => {
      const open = $(panel).hidden;
      $(panel).hidden = !open;
      $(button).setAttribute("aria-expanded", String(open));
    };
    $("btn-weather").onclick = () => toggle("btn-weather", "metar");
    $("btn-settings").onclick = () => toggle("btn-settings", "settings");
    $("btn-settings-close").onclick = () => {
      $("settings").hidden = true;
      $("btn-settings").setAttribute("aria-expanded", "false");
    };
    this.closeSettings = () => {
      if ($("settings").hidden) return false;
      $("settings").hidden = true;
      $("btn-settings").setAttribute("aria-expanded", "false");
      return true;
    };
    $("btn-sound").onclick = () => {
      const on = cb.onToggleSound();
      $("btn-sound").setAttribute("aria-pressed", String(on));
    };
    $("volume").oninput = (e) => {
      $("volume-out").textContent = `${e.target.value}%`;
      cb.onVolume(e.target.value / 100);
    };
    for (const b of document.querySelectorAll("[data-layer]")) {
      b.onclick = () => {
        const on = b.classList.toggle("on");
        b.textContent = on ? "on" : "off";
        b.setAttribute("aria-pressed", String(on));
        if (b.dataset.layer === "labels") this.setLabels(on);
        else cb.onLayer(b.dataset.layer, on);
      };
    }
    this.setLayerToggle = (layer, on) => {
      const b = document.querySelector(`[data-layer="${layer}"]`);
      if (!b) return;
      b.classList.toggle("on", on);
      b.textContent = on ? "on" : "off";
      b.setAttribute("aria-pressed", String(on));
    };
    const choice = (attr, fn) => {
      const all = [...document.querySelectorAll(`[data-${attr}]`)];
      for (const b of all) b.onclick = () => {
        for (const o of all) o.classList.toggle("active", o === b);
        fn(b.dataset[attr]);
      };
    };
    choice("wx", (m) => cb.onWeatherMode(m));
    choice("time", (m) => { $("btn-cycle").setAttribute("aria-pressed", "false"); cb.onTimeMode(m); });
    for (const b of document.querySelectorAll("[data-source]")) b.onclick = () => { $("toast").hidden = true; cb.onModeChange(b.dataset.source); };
    $("btn-cycle").onclick = () => $("btn-cycle").setAttribute("aria-pressed", String(cb.onCycle()));
    $("btn-flight-close").onclick = () => cb.onDeselectFlight();
    $("btn-follow").onclick = () => cb.onSetFollow(!this.following);
  }

  buildClock() {
    let ticks = "";
    for (let i = 0; i < 60; i++) {
      const major = i % 5 === 0;
      ticks += `<path d="M50 ${major ? 10 : 9.5}V${major ? 17 : 12}" stroke-width="${major ? 2.6 : 0.8}" transform="rotate(${i * 6} 50 50)"/>`;
    }
    $("clock-ticks").innerHTML = ticks;
    const format = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const tick = () => {
      const text = format.format(new Date()), [h, m, s] = text.split(":").map(Number);
      const turn = (id, deg) => $(id).setAttribute("transform", `rotate(${deg} 50 50)`);
      turn("hand-hour", (h % 12) * 30 + m / 2);
      turn("hand-minute", m * 6 + s / 10);
      turn("hand-second", s * 6);
      $("board-clock").textContent = text;
      $("clock").setAttribute("aria-label", `Local time in Edinburgh: ${text.slice(0, 5)}`);
    };
    tick();
    setInterval(tick, 1000);
  }

  toast(message, ms = 3200) {
    $("toast").textContent = message;
    $("toast").hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { $("toast").hidden = true; }, ms);
  }

  updateTrafficStatus({ mode, sourceName, liveError }) {
    for (const b of document.querySelectorAll("[data-source]")) b.classList.toggle("active", b.dataset.source === mode);
    $("source").textContent = mode === "sim" ? "simulated flights" : liveError ? "no live flight data" : sourceName.replace("Live · ", "flights: ");
  }

  updateWeather(wx) {
    $("wx-temp").textContent = `${wx.tempC}°C`;
    $("wx-wind").textContent = `${wx.windKt} kt`;
    $("wx-dir").textContent = COMPASS[Math.round(wx.windDeg / 22.5) % 16];
    $("wx-icon").innerHTML = WX_ICONS[wx.isRaining ? "rain" : wx.isFoggy ? "fog" : wx.cloudCover > 45 ? "cloud" : "sun"];
    $("wx-cond").textContent = wx.condition;
    $("wx-qnh").textContent = `${wx.pressureHpa} hPa`;
    $("wx-runway").textContent = wx.activeRunway;
    $("wx-raw").textContent = wx.rawMetar;
  }

  // --- Split-flap board ---------------------------------------------------------------------

  openBoard(open) {
    $("board").classList.toggle("open", open);
    $("board-mini").hidden = open;
    $("board-full").hidden = !open;
    if (!open) return;
    this.renderBoard();
    if (matchMedia("(hover: hover)").matches) $("search").focus();
  }

  get boardOpen() {
    return !$("board-full").hidden;
  }

  setTab(tab) {
    this.tab = tab;
    for (const b of document.querySelectorAll("[data-tab]")) b.classList.toggle("active", b.dataset.tab === tab);
    this.renderBoard();
  }

  updateFlights(flights) {
    const rank = (f) => { const i = URGENCY.indexOf(f.phase); return i < 0 ? 99 : i; };
    this.flights = [...flights].sort((a, b) => rank(a) - rank(b) || a.callsign.localeCompare(b.callsign));
    const selected = this.flights.find((f) => f.id === this.selectedId);
    const top = selected ? [selected, ...this.flights.filter((f) => f !== selected)] : this.flights;
    this.miniRows.forEach((row, i) => {
      const f = top[i];
      if (f) this.fillFlight(row, f, false);
      else row.set(null, "", "#4a5a68", ["", i === 0 && !flights.length ? "NO FLIGHTS" : "", "", ""], false);
    });
    if (this.boardOpen) this.renderBoard();
  }

  /** Stand for flights at the airport, otherwise the other end of the route. */
  where(f) {
    if (f.stand && (f.phase === "AT GATE" || f.isSim)) return f.stand;
    return f.route ? (f.route.from === "EDI" ? f.route.to : f.route.from) || "" : "";
  }

  fillFlight(row, f, full) {
    const a = getAirlineInfo(f.callsign), [icon, words] = PHASES[f.phase] || ["▶", f.phase];
    const known = airlineName(a);
    const values = full
      ? [f.callsign, known, this.where(f), icon, words]
      : [f.callsign, known.replace(/ (Airways|Airlines|Air Lines|Royal Dutch)$/i, ""), this.where(f), icon];
    row.set(f, known ? a.code : "", a.accent, values, f.id === this.selectedId);
  }

  renderBoard() {
    const q = this.query, has = (...texts) => !q || texts.some((t) => (t || "").toLowerCase().includes(q));
    const rows = [];
    // With a search term all three lists are searched; otherwise only the open tab is shown
    if (this.tab === "flights" || q) {
      for (const f of this.flights) {
        if (has(f.callsign, getAirlineInfo(f.callsign).name, f.typeCode, f.reg, f.stand, f.route?.from, f.route?.to, f.route?.fromName, f.route?.toName)) rows.push(["flight", f]);
      }
    }
    if (this.tab === "stands" || q) {
      for (const s of STANDS) if (has(`stand ${s.id}`, s.id)) rows.push(["stand", s]);
      if (!q) rows.sort((a, b) => Number.parseInt(a[1].id, 10) - Number.parseInt(b[1].id, 10));
    }
    if (this.tab === "places" || q) {
      for (const p of [...GATE_SIGNS.map((g) => ({ ...g, ppu: 22, kind: "gate" })), ...PLACES]) if (has(p.name)) rows.push(["place", p]);
    }
    const box = $("full-rows"), list = rows.slice(0, 80);
    if (this.emptyNote) { this.emptyNote.remove(); this.emptyNote = null; }
    if (!list.length) {
      this.emptyNote = document.createElement("p");
      this.emptyNote.className = "empty";
      this.emptyNote.textContent = q ? "Nothing found." : "No flights near Edinburgh right now. Choose simulated flights in settings to see the airport at work.";
      box.appendChild(this.emptyNote);
    }
    while (this.fullRows.length < list.length) this.fullRows.push(new FlapRow(box, [[8], [21, "soft"], [5], [0], [19, "wide"]], (item) => this.openItem(item)));
    while (this.fullRows.length > list.length) this.fullRows.pop().el.remove();
    list.forEach(([kind, item], i) => {
      const row = this.fullRows[i];
      if (kind === "flight") return this.fillFlight(row, item, true);
      if (kind === "stand") {
        const f = this.flights.find((o) => o.stand === item.id && o.phase === "AT GATE");
        const a = f && getAirlineInfo(f.callsign);
        return row.set(item, f && airlineName(a) ? a.code : "", f ? a.accent : "#4a5a68",
          [f ? f.callsign : "", f ? airlineName(a) : "", item.id, "P", f ? "parked" : "free"], f && f.id === this.selectedId);
      }
      const gate = item.kind === "gate";
      row.set(item, "", gate ? "#e7c35a" : item.kind === "town" ? "#1c57a5" : "#5d6d7b", [gate ? "GATES" : item.kind === "town" ? "AREA" : "AIRPORT", item.name.replace(/^Gates /, ""), "", "▶", "show"], false);
    });
  }

  openItem(item) {
    this.openBoard(false);
    if (item.callsign) return this.cb.onSelectFlight(item.id);
    if (item.nose) {
      const f = this.flights.find((o) => o.stand === item.id && o.phase === "AT GATE");
      return f ? this.cb.onSelectFlight(f.id) : this.cb.onShowPlace({ x: item.nose[0], z: item.nose[1], ppu: 44 });
    }
    this.cb.onShowPlace(item);
  }

  // --- Flight card --------------------------------------------------------------------------

  setSelection(f, following) {
    const changed = (f ? f.id : null) !== this.selectedId;
    this.selectedId = f ? f.id : null;
    this.following = Boolean(following);
    $("flight").hidden = !f;
    document.body.classList.toggle("has-flight", Boolean(f));
    if (!f) return;
    if (changed) this.cb.onPortrait($("fc-portrait"));

    const a = getAirlineInfo(f.callsign), [icon, words] = PHASES[f.phase] || ["▶", f.phase.toLowerCase()];
    const set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
    set("fc-callsign", f.callsign);
    set("fc-airline", airlineName(a) || "private or unknown operator");
    set("fc-icon", icon);
    set("fc-phase", words);
    set("fc-stand", f.stand || "");
    set("btn-follow", this.following ? "following" : "follow");
    $("btn-follow").classList.toggle("on", this.following);
    const r = f.route;
    $("fc-route").hidden = !(r && (r.from || r.to));
    if (r) {
      set("fc-from", r.from || "···");
      set("fc-from-name", r.fromName || getAirportName(r.from) || "");
      set("fc-to", r.to || "···");
      set("fc-to-name", r.toName || getAirportName(r.to) || "");
    }
    set("fc-type", AIRCRAFT_NAMES[f.typeCode] || f.typeCode || "unknown");
    set("fc-reg", f.reg || "unknown");
    set("fc-heading", `${String(Math.round(f.heading || 0) % 360).padStart(3, "0")}°`);
    set("fc-squawk", f.squawk || "none");

    const ground = f.altBaro === "ground" || f.altBaro == null;
    const vs = Math.round((f.verticalRate || 0) / 50) * 50;
    const lines = [
      [f.callsign, "#ff9d2e"],
      ground ? [`${f.typeCode || ""} ${f.reg || ""}`.trim() || "ON GROUND", "#ff9d2e"] : [`${Math.round(f.altBaro / 25) * 25} FT ${vs > 0 ? "+" : ""}${vs || ""}`.trim(), "#ff9d2e"],
      ground && f.phase === "AT GATE" ? [f.stand ? `STAND ${f.stand}` : "PARKED", "#3fe08a"] : [`${f.speedKt ?? 0} KT`, "#3fe08a"],
    ];
    const key = JSON.stringify(lines);
    if (key !== this.matrixKey) {
      this.matrixKey = key;
      drawMatrix($("fc-matrix"), lines);
      $("fc-matrix").setAttribute("aria-label", lines.map((l) => l[0]).join(", "));
    }
  }

  // --- Labels on the map --------------------------------------------------------------------

  setLabels(on) {
    this.showLabels = on;
    $("labels-layer").hidden = !on;
  }

  updateLabels(entities, view) {
    if (!this.showLabels) return;
    for (const [id, ent] of entities) {
      let tag = this.tags.get(id);
      if (!tag) {
        const el = document.createElement("button");
        el.type = "button";
        el.className = "tag";
        el.tabIndex = -1;
        el.innerHTML = "<i></i><span></span><small></small>";
        el.onclick = () => this.cb.onSelectFlight(id);
        $("labels-layer").appendChild(el);
        el.children[0].style.background = ent.airline.accent;
        el.children[1].textContent = ent.data.callsign;
        tag = { el, alt: "" };
        this.tags.set(id, tag);
      }
      const { el } = tag, selected = id === this.selectedId, airborne = ent.pos.y > 0.12;
      // Parked aircraft are only labelled once you zoom in, as there are too many to read
      const parked = ent.data.phase === "AT GATE";
      const p = view.project(ent.pos.x, ent.pos.y + 0.5 * ent.scale, ent.pos.z);
      const show = (selected || !parked || view.ppu > 9) && p.x > -60 && p.x < view.width + 60 && p.y > -10 && p.y < view.height + 40;
      if (el.hidden === show) el.hidden = !show;
      if (!show) continue;
      const lift = Math.min(46, 10 + ent.length * ent.scale * view.ppu * 0.13);
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y - lift).toFixed(1)}px) translate(-50%, -100%)`;
      el.classList.toggle("selected", selected);
      const alt = airborne && typeof ent.data.altBaro === "number" ? `${Math.round(ent.data.altBaro / 100) * 100} ft` : "";
      if (alt !== tag.alt) el.children[2].textContent = tag.alt = alt;
    }
    for (const [id, tag] of this.tags) {
      if (entities.has(id)) continue;
      tag.el.remove();
      this.tags.delete(id);
    }
  }
}
