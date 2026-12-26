/**
 * Edinburgh Airport (EGPH / EDI) geographic reference, coordinate projection,
 * runway axis, places on the map, airline liveries, and aircraft classification.
 * (Taxiways and stands come from the survey data, see layout.js.)
 *
 * World Coordinate System (Three.js right-handed):
 *   1 scene unit = 10 meters
 *   +X = East, -Z = North, +Y = Up
 *   Origin (0, 0, 0) = Aerodrome Reference Point (55.9500° N, -3.3725° W)
 */

export const EDI = {
  icao: "EGPH",
  iata: "EDI",
  name: "Edinburgh Airport",
  lat: 55.9500,
  lon: -3.3725,
  elevationFt: 136,
  scaleMetersPerUnit: 10,
  metersPerDegLat: 111320,
  metersPerDegLon: 111320 * Math.cos((55.9500 * Math.PI) / 180), // ~62330 m/deg
};

/** Convert WGS-84 (lat, lon, altFt) into Three.js scene coordinates (x, y, z). */
export function latLonToWorld(lat, lon, altFt = 0) {
  const eastMeters = (lon - EDI.lon) * EDI.metersPerDegLon;
  const northMeters = (lat - EDI.lat) * EDI.metersPerDegLat;
  const x = eastMeters / EDI.scaleMetersPerUnit;
  const z = -northMeters / EDI.scaleMetersPerUnit;
  const y = altitudeFtToWorldY(altFt);
  return { x, y, z };
}

/**
 * Convert barometric altitude (feet AMSL or "ground") to stylized diorama height.
 * Ground traffic clamps to 0. Low-altitude approaches & departures remain linearly
 * accurate up to 2,500 ft AGL, then gently compress so high overflights stay framed.
 */
export function altitudeFtToWorldY(altBaro) {
  if (altBaro === "ground" || altBaro === null || altBaro === undefined) return 0;
  const aglFt = Math.max(0, Number(altBaro) - EDI.elevationFt);
  if (aglFt <= 45) return 0;
  const aglMeters = aglFt * 0.3048;
  // Slightly lifted diorama vertical scale so approaches feel dramatic yet true
  if (aglMeters <= 750) {
    return (aglMeters / EDI.scaleMetersPerUnit) * 0.85;
  }
  const base = (750 / EDI.scaleMetersPerUnit) * 0.85;
  const extra = Math.log1p((aglMeters - 750) / 550) * 32;
  return base + extra;
}

/** Runway 06/24: 2,552 x 45 m between the surveyed pavement ends, true heading SW -> NE */
export const RWY = {
  heading06Deg: 58.84,
  lengthUnits: 255.2,
  center: { x: -0.81, z: 0.515 },
};

// Unit vectors along RWY 06 (SW->NE) and perpendicular SE (toward terminal)
const h06Rad = (RWY.heading06Deg * Math.PI) / 180;
export const RWY_DIR = {
  // +sin(heading) East (+X), +cos(heading) North (-Z)
  x: Math.sin(h06Rad),
  z: -Math.cos(h06Rad),
};
export const RWY_SE = {
  // Perpendicular, south-east toward the terminal
  x: Math.cos(h06Rad),
  z: Math.sin(h06Rad),
};

/** Helper: convert runway-aligned coordinates (along in units from center, offsetSE in units SE of centerline) to world (x, z). */
export function rwyToWorld(along, offsetSE = 0) {
  return {
    x: RWY.center.x + RWY_DIR.x * along + RWY_SE.x * offsetSE,
    z: RWY.center.z + RWY_DIR.z * along + RWY_SE.z * offsetSE,
  };
}

/**
 * Signs on the map and entries in the "places" list. Positions were looked up in OpenStreetMap.
 *   kind: town (blue road sign), spot (small dark sign, only when zoomed in)
 */
export const PLACES = [
  { name: "Terminal", x: 62, z: 10, ppu: 15, kind: "list" },
  { name: "Control tower", x: 53.4, z: 45, ppu: 30, kind: "spot" },
  { name: "Tram stop", x: 81, z: 32, ppu: 30, kind: "spot" },
  { name: "Multi-storey car park", x: 65, z: 25, ppu: 26, kind: "spot" },
  { name: "Runway 24 threshold", x: 90, z: -54, ppu: 16, kind: "list" },
  { name: "Runway 06 threshold", x: -92, z: 56, ppu: 16, kind: "list" },
  { name: "Fire station", x: -4, z: 34, ppu: 28, kind: "spot" },
  { name: "Cargo Village", x: 130, z: -20, ppu: 20, kind: "spot" },
  { name: "Royal Highland Centre", x: -4, z: 80, ppu: 13, kind: "town" },
  { name: "Ingliston Park & Ride", x: 105, z: 122, ppu: 15, kind: "town" },
  { name: "Newbridge", x: -184, z: 118, ppu: 10, kind: "town" },
  { name: "Ratho Station", x: -98, z: 142, ppu: 12, kind: "town" },
  { name: "Kirkliston", x: -186, z: -62, ppu: 10, kind: "town" },
  { name: "Gogar", x: 246, z: 131, ppu: 12, kind: "town" },
  { name: "Turnhouse", x: 227, z: -2, ppu: 13, kind: "town" },
  { name: "West Craigs", x: 301, z: 49, ppu: 11, kind: "town" },
  { name: "Maybury", x: 369, z: 100, ppu: 11, kind: "town" },
  { name: "Cammo", x: 371, z: -104, ppu: 11, kind: "town" },
  { name: "Cramond Brig", x: 340, z: -172, ppu: 12, kind: "town" },
  { name: "Edinburgh Park", x: 362, z: 206, ppu: 10, kind: "town" },
  { name: "Carlowrie Castle", x: -19, z: -61, ppu: 18, kind: "spot" },
];

/** Yellow gate signs along the piers, placed at the gates mapped in OpenStreetMap. */
export const GATE_SIGNS = [
  { label: "1-5", name: "Gates 1 to 5", x: 44, z: 31 },
  { label: "6-12", name: "Gates 6 to 12", x: 53, z: 10.5 },
  { label: "13-18", name: "Gates 13 to 18", x: 74.5, z: 11 },
  { label: "19-29", name: "Gates 19 to 29", x: 89, z: 24.5 },
];

/** Airlines operating regularly at Edinburgh Airport (ICAO 3-letter prefix -> livery & metadata) */
export const AIRLINES = {
  EZY: { name: "easyJet UK",      body: "#ffffff", accent: "#ff6600", tail: "#ff6600", belly: "#f1f5f9" },
  EJU: { name: "easyJet Europe",  body: "#ffffff", accent: "#ff6600", tail: "#ff6600", belly: "#f1f5f9" },
  EZS: { name: "easyJet Swiss",   body: "#ffffff", accent: "#ff6600", tail: "#ff6600", belly: "#f1f5f9" },
  RYR: { name: "Ryanair",         body: "#ffffff", accent: "#073590", tail: "#073590", belly: "#073590", stripe: "#f1c933" },
  RUK: { name: "Ryanair UK",      body: "#ffffff", accent: "#073590", tail: "#073590", belly: "#073590", stripe: "#f1c933" },
  BAW: { name: "British Airways", body: "#ffffff", accent: "#075aaa", tail: "#b91c1c", belly: "#102a5c" },
  CFE: { name: "BA Cityflyer",    body: "#ffffff", accent: "#075aaa", tail: "#b91c1c", belly: "#102a5c" },
  LOG: { name: "Loganair",        body: "#ffffff", accent: "#b91c1c", tail: "#991b1b", belly: "#1e293b", stripe: "#d97706" },
  EXS: { name: "Jet2.com",        body: "#e2e8f0", accent: "#dc2626", tail: "#dc2626", belly: "#dc2626" },
  KLM: { name: "KLM Royal Dutch", body: "#00a1de", accent: "#00a1de", tail: "#00a1de", belly: "#f8fafc", stripe: "#0b3d91" },
  KLC: { name: "KLM Cityhopper",  body: "#00a1de", accent: "#00a1de", tail: "#00a1de", belly: "#f8fafc", stripe: "#0b3d91" },
  EIN: { name: "Aer Lingus",      body: "#ffffff", accent: "#006272", tail: "#006272", belly: "#006272", stripe: "#4ade80" },
  EAI: { name: "Emerald Airlines",body: "#ffffff", accent: "#006272", tail: "#15803d", belly: "#006272" },
  DLH: { name: "Lufthansa",       body: "#ffffff", accent: "#05164d", tail: "#05164d", belly: "#e2e8f0", stripe: "#f59e0b" },
  AFR: { name: "Air France",      body: "#ffffff", accent: "#002157", tail: "#ef4444", belly: "#f1f5f9" },
  UAE: { name: "Emirates",        body: "#ffffff", accent: "#d71921", tail: "#d71921", belly: "#f8fafc", stripe: "#c5a059" },
  QTR: { name: "Qatar Airways",   body: "#f1f5f9", accent: "#5c0632", tail: "#5c0632", belly: "#cbd5e1" },
  THY: { name: "Turkish Airlines",body: "#ffffff", accent: "#c70a0c", tail: "#c70a0c", belly: "#e2e8f0" },
  UAL: { name: "United Airlines", body: "#ffffff", accent: "#005daa", tail: "#005daa", belly: "#cbd5e1", stripe: "#38bdf8" },
  DAL: { name: "Delta Air Lines", body: "#ffffff", accent: "#003366", tail: "#003366", belly: "#003366", stripe: "#c8102e" },
  ACA: { name: "Air Canada",      body: "#ffffff", accent: "#d80621", tail: "#111827", belly: "#111827" },
  SAS: { name: "SAS Scandinavian",body: "#f8fafc", accent: "#000099", tail: "#000099", belly: "#e2e8f0" },
  NOZ: { name: "Norwegian",       body: "#ffffff", accent: "#d81939", tail: "#d81939", belly: "#f1f5f9" },
  NSZ: { name: "Norwegian SE",    body: "#ffffff", accent: "#d81939", tail: "#d81939", belly: "#f1f5f9" },
  WZZ: { name: "Wizz Air",        body: "#ffffff", accent: "#c6007e", tail: "#c6007e", belly: "#24135f" },
  WUK: { name: "Wizz Air UK",     body: "#ffffff", accent: "#c6007e", tail: "#c6007e", belly: "#24135f" },
  VLG: { name: "Vueling",         body: "#ffffff", accent: "#ffcc00", tail: "#ffcc00", belly: "#64748b" },
  IBE: { name: "Iberia",          body: "#ffffff", accent: "#d7192d", tail: "#d7192d", belly: "#f8fafc", stripe: "#f59e0b" },
  IBS: { name: "Iberia Express",  body: "#ffffff", accent: "#d7192d", tail: "#d7192d", belly: "#f8fafc" },
  SWR: { name: "SWISS",           body: "#ffffff", accent: "#dc2626", tail: "#dc2626", belly: "#f1f5f9" },
  EWG: { name: "Eurowings",       body: "#ffffff", accent: "#981d57", tail: "#981d57", belly: "#f1f5f9" },
  FIN: { name: "Finnair",         body: "#ffffff", accent: "#0b1560", tail: "#0b1560", belly: "#f8fafc" },
  ICE: { name: "Icelandair",      body: "#ffffff", accent: "#003087", tail: "#003087", belly: "#f1f5f9", stripe: "#38bdf8" },
  TRA: { name: "Transavia",       body: "#ffffff", accent: "#00d66c", tail: "#00d66c", belly: "#00d66c" },
  TOM: { name: "TUI Airways",     body: "#7dd3fc", accent: "#e11d48", tail: "#38bdf8", belly: "#e0f2fe" },
  VIR: { name: "Virgin Atlantic", body: "#ffffff", accent: "#e10a0a", tail: "#b91c1c", belly: "#f1f5f9" },
  PGT: { name: "Pegasus",         body: "#ffffff", accent: "#ffb81c", tail: "#ffb81c", belly: "#f8fafc" },
  SXS: { name: "SunExpress",      body: "#ffffff", accent: "#f59e0b", tail: "#0284c7", belly: "#f8fafc" },
  FDX: { name: "FedEx Express",   body: "#ffffff", accent: "#4d148c", tail: "#4d148c", belly: "#f1f5f9", stripe: "#ff6600" },
  BCS: { name: "DHL / EAT",       body: "#ffcc00", accent: "#d40511", tail: "#ffcc00", belly: "#ffcc00" },
  UPS: { name: "UPS Airlines",    body: "#ffffff", accent: "#351c15", tail: "#351c15", belly: "#e2e8f0", stripe: "#ffb500" },
  NPT: { name: "West Atlantic",   body: "#ffffff", accent: "#0369a1", tail: "#0369a1", belly: "#e2e8f0" },
  GMA: { name: "Gama Aviation",   body: "#f8fafc", accent: "#1e3a8a", tail: "#1e3a8a", belly: "#cbd5e1" },
  NJE: { name: "NetJets Europe",  body: "#f8fafc", accent: "#334155", tail: "#1e293b", belly: "#94a3b8" },
};

const WIDEBODY_TYPES = new Set([
  "A332", "A333", "A338", "A339", "A343", "A346", "A359", "A35K", "A388",
  "B744", "B748", "B763", "B764", "B772", "B77L", "B77W", "B788", "B789", "B78X",
]);

const PROP_TYPES = new Set([
  "AT43", "AT45", "AT46", "AT72", "AT75", "AT76", "DH8A", "DH8B", "DH8C", "DH8D",
  "SF34", "S200", "JS41", "D228", "B190", "PC12", "C208", "C172", "PA28", "DA40", "BN2P",
]);

const HELI_TYPES = new Set([
  "S92", "S76", "EC35", "EC45", "EC55", "H135", "H145", "H175", "AW13", "A139",
  "A169", "B429", "B407", "B206", "R44", "R66", "AS50", "AS55", "EC20",
]);

export const AIRCRAFT_NAMES = {
  A319: "Airbus A319",
  A320: "Airbus A320",
  A20N: "Airbus A320neo",
  A321: "Airbus A321",
  A21N: "Airbus A321neo",
  A333: "Airbus A330-300",
  A359: "Airbus A350-900",
  B738: "Boeing 737-800",
  B38M: "Boeing 737 MAX 8",
  B752: "Boeing 757-200",
  B763: "Boeing 767-300",
  B77W: "Boeing 777-300ER",
  B788: "Boeing 787-8 Dreamliner",
  B789: "Boeing 787-9 Dreamliner",
  E190: "Embraer E190",
  E195: "Embraer E195",
  E295: "Embraer E195-E2",
  E145: "Embraer ERJ-145",
  AT76: "ATR 72-600",
  AT46: "ATR 42-600",
  DH8D: "Dash 8 Q400",
  BCS3: "Airbus A220-300",
  C56X: "Cessna Citation Excel",
  GLEX: "Bombardier Global",
  H145: "Airbus H145 Helicopter",
};

export function classifyAircraft(typeCode = "", category = "") {
  const t = (typeCode || "").toUpperCase();
  if (HELI_TYPES.has(t) || category === "A7") return "heli";
  if (WIDEBODY_TYPES.has(t) || category === "A5") return "widebody";
  if (PROP_TYPES.has(t) || category === "A1") return "prop";
  return "narrowbody";
}

export function getAirlineInfo(callsign = "") {
  const cs = (callsign || "").trim().toUpperCase();
  const prefix = cs.slice(0, 3);
  if (AIRLINES[prefix]) {
    return { code: prefix, ...AIRLINES[prefix] };
  }
  // Deterministic attractive fallback livery for private/unknown aircraft
  let hash = 0;
  for (let i = 0; i < cs.length; i++) hash = (hash * 31 + cs.charCodeAt(i)) & 0xffff;
  const palettes = [
    { accent: "#0284c7", tail: "#0369a1" },
    { accent: "#0f766e", tail: "#115e59" },
    { accent: "#4f46e5", tail: "#3730a3" },
    { accent: "#be123c", tail: "#9f1239" },
    { accent: "#b45309", tail: "#92400e" },
  ];
  const p = palettes[hash % palettes.length];
  return {
    code: prefix || "PVT",
    name: prefix ? `Flight ${prefix}` : "General Aviation",
    body: "#f8fafc",
    accent: p.accent,
    tail: p.tail,
    belly: "#e2e8f0",
  };
}
