import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { EDI, getAirlineInfo } from "./config.js";
import { buildAircraft } from "./aircraft_model.js";
import { along } from "./meshbuilder.js";

/**
 * All aircraft on the map: smooth motion between position reports, dead reckoning in live mode,
 * flight paths, tyre smoke and picking.
 */

// On a map without perspective, height shifts an aircraft up the screen. Halving it keeps
// aircraft close to the place they are flying over.
const ALTITUDE_SCALE = 0.45;
const TRAIL_POINTS = 90;

function shortestAngle(from, to) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

export class AircraftManager {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = "AircraftLayer";
    scene.add(this.group);
    this.entities = new Map(); // id -> entity
    this.selectedId = null;
    this.showPaths = true;
    this.smokePuffs = [];
    this.smokeGeo = new THREE.IcosahedronGeometry(0.16, 1);

    const line = (color, opacity, linewidth, extra) => new LineMaterial({
      color, transparent: true, opacity, linewidth, depthWrite: false, ...extra,
    });
    this.trailMat = line(0xffffff, 0.5, 1.6);
    this.selectedTrailMat = line(0xf6c94e, 0.95, 2.6);
    // Route still to fly or taxi, known for simulated flights only
    this.aheadMat = line(0xf6c94e, 0.9, 2.4, { dashed: true, dashSize: 1.5, gapSize: 1.1 });
    this.ahead = new Line2(new LineGeometry(), this.aheadMat);
    this.ahead.visible = false;
    this.ahead.frustumCulled = false;
    this.group.add(this.ahead);
    this.aheadTimer = 0;
  }

  spawnSmoke(x, z) {
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xe9eff5, transparent: true, opacity: 0.6, depthWrite: false });
      const mesh = new THREE.Mesh(this.smokeGeo, mat);
      mesh.position.set(x + (Math.random() - 0.5) * 0.7, 0.1 + Math.random() * 0.15, z + (Math.random() - 0.5) * 0.7);
      this.group.add(mesh);
      this.smokePuffs.push({ mesh, mat, age: 0, maxAge: 1.4 + Math.random() * 0.6 });
    }
  }

  /** Sync incoming flight list (from either live ADS-B or the simulator). */
  syncFlights(flights) {
    const active = new Set();
    for (const f of flights) {
      active.add(f.id);
      const y = f.y * ALTITUDE_SCALE;
      const yaw = Math.PI - ((f.heading || 0) * Math.PI) / 180; // compass bearing to rotation about +Y with the nose at +Z
      const ent = this.entities.get(f.id);
      if (!ent) {
        this.add(f, y, yaw);
        continue;
      }
      if (ent.data !== f) {
        // live positions arrive every few seconds; only a new report replaces the dead-reckoned target
        if (f.isSim || f.x !== ent.report.x || f.z !== ent.report.z || f.y !== ent.report.y) {
          ent.target.set(f.x, y, f.z);
          ent.report = { x: f.x, y: f.y, z: f.z };
        }
        ent.targetYaw = yaw;
        ent.data = Object.assign(f, { airline: ent.airline });
      }
    }
    for (const [id, ent] of this.entities) {
      if (active.has(id)) continue;
      this.group.remove(ent.mesh, ent.trail);
      ent.trail.geometry.dispose();
      this.entities.delete(id);
      if (this.selectedId === id) this.setSelected(null);
    }
  }

  add(f, y, yaw) {
    const airline = getAirlineInfo(f.callsign);
    const built = buildAircraft(f.typeCode, f.category, airline);
    built.mesh.position.set(f.x, y, f.z);
    built.mesh.rotation.order = "YXZ";
    const trail = new Line2(new LineGeometry(), this.trailMat);
    trail.visible = false;
    trail.frustumCulled = false;
    this.group.add(built.mesh, trail);
    this.entities.set(f.id, {
      id: f.id, airline, ...built, trail, history: [], trailTimer: 0,
      data: Object.assign(f, { airline }), report: { x: f.x, y: f.y, z: f.z },
      pos: new THREE.Vector3(f.x, y, f.z), target: new THREE.Vector3(f.x, y, f.z),
      yaw, targetYaw: yaw, pitch: 0, roll: 0, wasAirborne: y > 0.2, seed: Math.random() * 10,
    });
  }

  getEntity(id) {
    return this.entities.get(id) || null;
  }

  setSelected(id) {
    this.selectedId = id && this.entities.has(id) ? id : null;
    this.aheadTimer = 0;
    this.ahead.visible = false;
  }

  setPathsVisible(on) {
    this.showPaths = on;
  }

  /** The aircraft drawn nearest to a screen position, within reach of a click. */
  pick(view, px, py) {
    let best = null, bestD = Infinity;
    for (const ent of this.entities.values()) {
      const p = view.project(ent.pos.x, ent.pos.y + 0.3, ent.pos.z);
      const d = Math.hypot(p.x - px, p.y - py);
      if (d < Math.max(16, ent.length * ent.scale * view.ppu * 0.48) && d < bestD) { best = ent.id; bestD = d; }
    }
    return best;
  }

  update(dt, elapsed, isLive, view) {
    const alpha = 1 - Math.exp(-(isLive ? 2.4 : 9) * dt);
    for (const ent of this.entities.values()) {
      const d = ent.data, speed = d.speedKt || 0;
      if (isLive && speed > 4) {
        const v = (speed * 0.514444) / 10, h = ((d.heading || 0) * Math.PI) / 180;
        ent.target.x += Math.sin(h) * v * dt;
        ent.target.z -= Math.cos(h) * v * dt;
        if (ent.target.y > 0.2) ent.target.y = Math.max(0, ent.target.y + ((d.verticalRate || 0) / 60) * 0.03048 * 0.85 * ALTITUDE_SCALE * dt);
      }
      ent.pos.lerp(ent.target, alpha);

      const turn = shortestAngle(ent.yaw, ent.targetYaw);
      ent.yaw += turn * Math.min(1, dt * 4.5);
      const airborne = ent.pos.y > 0.12;
      if (ent.wasAirborne && !airborne && speed > 40) this.spawnSmoke(ent.pos.x, ent.pos.z);
      ent.wasAirborne = airborne;

      const pitch = typeof d.simPitch === "number" ? d.simPitch : airborne ? THREE.MathUtils.clamp(-(d.verticalRate || 0) / 9500, -0.2, 0.16) : 0;
      const roll = airborne ? THREE.MathUtils.clamp(-turn * 1.1, -0.42, 0.42) : 0;
      const k = Math.min(1, dt * 4);
      ent.pitch += (pitch - ent.pitch) * k;
      ent.roll += (roll - ent.roll) * k;

      // Airborne aircraft grow a little when zoomed out, so they stay visible on the whole map
      const wanted = THREE.MathUtils.clamp(24 / (ent.length * view.ppu), 1, 2.2);
      ent.scale = 1 + (wanted - 1) * THREE.MathUtils.smoothstep(ent.pos.y, 0.3, 3);
      ent.mesh.position.copy(ent.pos);
      ent.mesh.rotation.set(ent.pitch, ent.yaw, ent.roll);
      ent.mesh.scale.setScalar(ent.scale);

      const running = speed > 1 || airborne;
      for (const r of ent.rotors) if (running) r.mesh.rotation[r.axis] += r.speed * dt;
      const t = (elapsed + ent.seed) % 1.35;
      const strobe = (t < 0.06 || (t > 0.14 && t < 0.2)) && (airborne || speed > 15);
      ent.strobes[0].visible = ent.strobes[1].visible = strobe;
      ent.beacon.visible = running && (elapsed * 1.2 + ent.seed) % 1 < 0.16;
      ent.landingLight.visible = ent.pos.y < 14 && speed > 35;

      this.updateTrail(ent, dt, airborne);
    }
    this.updateAhead(dt);

    for (let i = this.smokePuffs.length - 1; i >= 0; i--) {
      const s = this.smokePuffs[i];
      s.age += dt;
      const f = s.age / s.maxAge;
      if (f >= 1) {
        this.group.remove(s.mesh);
        s.mat.dispose();
        this.smokePuffs.splice(i, 1);
        continue;
      }
      s.mesh.position.y += dt * 0.3;
      s.mesh.scale.setScalar(1 + f * 2.6);
      s.mat.opacity = (1 - f) * 0.55;
    }
  }

  updateTrail(ent, dt, airborne) {
    const { history } = ent, selected = ent.id === this.selectedId;
    ent.trailTimer += dt;
    const moving = (ent.data.speedKt || 0) > 2 || airborne;
    if (ent.trailTimer > 0.5 && moving) {
      ent.trailTimer = 0;
      const n = history.length;
      if (!n || Math.hypot(ent.pos.x - history[n - 3], ent.pos.z - history[n - 1]) > 0.25) {
        history.push(ent.pos.x, ent.pos.y + 0.1, ent.pos.z);
        if (history.length > TRAIL_POINTS * 3) history.splice(0, 3);
        if (history.length >= 6) {
          ent.trail.geometry.dispose();
          ent.trail.geometry = new LineGeometry();
          ent.trail.geometry.setPositions(history);
        }
      }
    }
    if (!moving && history.length) history.length = 0;
    ent.trail.material = selected ? this.selectedTrailMat : this.trailMat;
    ent.trail.visible = this.showPaths && history.length >= 6 && (airborne || selected);
  }

  updateAhead(dt) {
    this.aheadTimer -= dt;
    if (this.aheadTimer > 0) return;
    this.aheadTimer = 0.25;
    const ent = this.getEntity(this.selectedId), plan = ent?.data.plan;
    this.ahead.visible = Boolean(this.showPaths && plan);
    if (!this.ahead.visible) return;
    const { pts, cum, wps } = plan.path, now = along(pts, cum, plan.d);
    const list = [ent.pos.x, ent.pos.y + 0.06, ent.pos.z];
    for (let i = now.i + 1; i < pts.length; i++) {
      const agl = Math.max(0, wps[i].altFt - EDI.elevationFt) * 0.03048;
      list.push(pts[i][0], agl * 0.85 * ALTITUDE_SCALE + 0.06, pts[i][1]);
    }
    this.ahead.visible = list.length >= 6;
    if (!this.ahead.visible) return;
    this.ahead.geometry.dispose();
    this.ahead.geometry = new LineGeometry();
    this.ahead.geometry.setPositions(list);
    this.ahead.computeLineDistances();
  }

  /** Side view of one aircraft for the flight card, drawn onto a 2D canvas. */
  portrait(renderer, id, canvas) {
    const ent = this.getEntity(id);
    if (!ent) return;
    const { width: w, height: h } = canvas;
    this.studio ??= makeStudio(w, h);
    const { scene, camera, target, holder } = this.studio;
    const model = ent.mesh.clone();
    model.position.set(0, 0, 0);
    model.rotation.set(0, -Math.PI / 2, 0);            // nose to the left, port side facing the camera
    model.scale.setScalar(5.6 / ent.length);
    for (const c of model.children) if (c.material?.isMeshBasicMaterial) c.visible = false;
    holder.add(model);
    const old = renderer.getRenderTarget();
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    const px = new Uint8Array(w * h * 4);
    renderer.readRenderTargetPixels(target, 0, 0, w, h, px);
    renderer.setRenderTarget(old);
    renderer.shadowMap.enabled = shadows;
    holder.remove(model);

    const g = canvas.getContext("2d"), img = g.createImageData(w, h);
    const toSrgb = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = ((h - 1 - y) * w + x) * 4, t = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) img.data[t + c] = toSrgb(px[s + c] / 255);
        img.data[t + 3] = px[s + 3];
      }
    }
    g.putImageData(img, 0, 0);
  }
}

function makeStudio(w, h) {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xe8f1fa, 0x8b9ab0, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.7);
  sun.position.set(-2, 6, 5);
  scene.add(sun);
  const holder = new THREE.Group();
  scene.add(holder);
  const half = 2.95, camera = new THREE.OrthographicCamera(-half, half, (half * h) / w, (-half * h) / w, 0.1, 60);
  camera.position.set(0, 9, 26);
  camera.lookAt(0, 0.72, 0);
  return { scene, camera, holder, target: new THREE.WebGLRenderTarget(w, h, { samples: 4 }) };
}
