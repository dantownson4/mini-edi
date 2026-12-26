import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { AIRFIELD } from "./layout.js";
import { buildAirfield } from "./airfield.js";
import { buildBuildings, buildLandscape, buildParkedCars, buildRoads, buildTrees } from "./world.js";
import { ApronVehicles, RoadTraffic, buildRailVehicles, buildStreetLights } from "./ground_traffic.js";

/**
 * Edinburgh Airport and its surroundings. All geometry comes from map data
 * (see tools/): this module only assembles the parts and animates them.
 */

const WORLD = await (async () => {
  const res = await fetch("./assets/edi_world.json");
  if (!res.ok) throw new Error(`Could not load the map data (HTTP ${res.status})`);
  return res.json();
})();

// Illustration colours for the building model, by glTF material name
const PALETTE = {
  Blue: 0x3f6fa8, Brick: 0xb2705a, Bronze: 0x99684c, CarparkBand: 0xc3d0dc, Concrete: 0xc5c4ba, Crane: 0xefbe3a,
  DarkGrey: 0x56627a, Deck: 0x748096, Grey: 0x9aa7b4, Light: 0xd3dce3, Pale: 0xe5e6e0, Plant: 0xd7dfe5, PlantDark: 0x66728a,
  Render: 0xdfd6c2, RoofBrown: 0x8d6a56, RoofCream: 0xe6dfc4, RoofDark: 0x66728a, RoofGrey: 0xa7b4c1, RoofLight: 0xd2dce3,
  RoofRed: 0xb4594e, RoofSlate: 0x708294, RoofWhite: 0xeef2f4, Rubber: 0x2b3547, Rust: 0xc06a44, SignGlow: 0xf6f8fa,
  SkylightGlass: 0x4f9fba, SlabDark: 0x47536b, Steel: 0x3f4a60, TerminalGlass: 0x2f7690, TowerLED: 0x9fb6dc, TowerRib: 0x8c9aa8,
  TowerSkin: 0xc9d3da, TowerVCRGlass: 0x2f9a9a, Void: 0x29344a, White: 0xf4f6f7, WarmInterior: 0xf2cf8f,
  CarBlue: 0x3d5f94, CarDark: 0x333d50, CarGrey: 0x9aa4af, CarRed: 0xa8404a, CarWhite: 0xeef1f3,
};
// Emissive colour and strength of windows and signs after dark
const GLOW = {
  TerminalGlass: [0xffcf8a, 0.95], SkylightGlass: [0xffd79c, 0.7], TowerVCRGlass: [0x9ff0e6, 0.8],
  TowerLED: [0x9ec4ff, 1.5], SignGlow: [0xffffff, 1.2], WarmInterior: [0xffc877, 1.3],
};

// Micro-detail materials whose tiny faces add heavy shadow-pass vertex load for zero visible shadow gain
const NO_CAST_SHADOW = new Set([
  "TowerRib", "Steel", "Plant", "PlantDark", "SignGlow", "TowerLED", "SkylightGlass",
  "Rubber", "CarWhite", "CarGrey", "CarDark", "CarBlue", "CarRed",
]);

/** @returns {{ group, update(dt, elapsed, weather), setNightFactor(f), setRainWetness(w) }} */
export function buildEdinburghAirport({ mobile = false } = {}) {
  const group = new THREE.Group();
  group.name = "EdinburghAirport";

  // Painter's order: land, then roads and car parks, then the airfield pavement
  buildLandscape(WORLD, group);
  const { pavedMat } = buildRoads(WORLD, group);
  const airfield = buildAirfield(group);
  buildBuildings(WORLD, group);
  buildTrees(WORLD, group);
  buildParkedCars(WORLD, group);

  const vehicleGlass = new THREE.MeshLambertMaterial({ color: 0x2c4a63, emissive: 0xffd9a0, emissiveIntensity: 0 });
  const traffic = new RoadTraffic(WORLD, group, mobile ? 140 : 280);
  if (mobile) {
    for (const m of traffic.meshes) m.castShadow = false;
  }
  const rail = buildRailVehicles(WORLD, group, vehicleGlass);
  const apron = new ApronVehicles(AIRFIELD.apronLanes, group);
  const street = buildStreetLights(WORLD, group);

  const glowing = [{ mat: vehicleGlass, strength: 0.9 }];
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3b30 }));
  let night = 0;

  new GLTFLoader().load("./assets/edinburgh_airport_buildings.glb", ({ scene }) => {
    const restyled = new Map();
    scene.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.material.name.replace("Mat_", "");
      o.castShadow = !NO_CAST_SHADOW.has(name);
      o.receiveShadow = true;
      if (!restyled.has(name)) {
        const mat = new THREE.MeshLambertMaterial({ side: o.material.side });
        if (name in PALETTE) mat.color.setHex(PALETTE[name]);
        else mat.color.copy(o.material.color);
        if (GLOW[name]) {
          mat.emissive.setHex(GLOW[name][0]);
          glowing.push({ mat, strength: GLOW[name][1] });
        }
        restyled.set(name, mat);
      }
      o.material = restyled.get(name);
    });
    group.add(scene);
    scene.getObjectByName("TowerRadarAnchor")?.add(beacon);
    setNightFactor(night);
  }, undefined, (err) => console.error("Mini EDI: could not load the building model", err));

  function setNightFactor(factor) {
    night = THREE.MathUtils.clamp(factor, 0, 1);
    for (const { mat, strength } of glowing) mat.emissiveIntensity = strength * night;
    for (const l of airfield.lights) {
      l.mat.opacity = THREE.MathUtils.lerp(l.day, 1, night);
    }
    airfield.setFloods(night * 5);
    street.lamp.opacity = night;
    street.lamp.visible = night > 0.02;
    street.setPools(night * 3);
    traffic.setNight(night);
  }

  function setRainWetness(wetness) {
    const w = THREE.MathUtils.clamp(wetness, 0, 1);
    airfield.setWetness(w);
    pavedMat.color.setRGB(1 - 0.22 * w, 1 - 0.18 * w, 1 - 0.1 * w);
  }

  function update(dt, elapsed, weather) {
    beacon.visible = Math.sin(elapsed * 4.2) > -0.25;

    // Wind blows from windDeg, so the sock points the other way; it lifts as the wind picks up
    const windDeg = weather?.windDeg ?? 240, windKt = weather?.windKt ?? 10;
    const yaw = -(windDeg * Math.PI) / 180;
    const droop = THREE.MathUtils.clamp(1.1 - (windKt / 15) * 1.05, 0.03, 1.1);
    airfield.windsocks.forEach(({ swivel, cone }, i) => {
      swivel.rotation.y = yaw + Math.sin(elapsed * 3.1 + i) * 0.08;
      cone.rotation.x = droop + Math.sin(elapsed * (4 + windKt * 0.3) + i) * 0.05;
    });

    traffic.update(dt);
    for (const v of rail) v.update(dt);
    apron.update(dt, elapsed);
  }

  return { group, update, setNightFactor, setRainWetness };
}
