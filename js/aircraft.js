import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { EDI, getAirlineInfo } from "./config.js";
import { buildAircraft } from "./aircraft_model.js";
import { GRAPH_KINDS } from "./layout.js";
import {
  buildGroundPath,
  buildInitialGroundPath,
  headingToDir,
  projectOntoPolyline,
  snapToGround,
} from "./ground_nav.js";
import { along } from "./meshbuilder.js";

/**
 * All aircraft on the map: smooth motion between position reports, taxiway-constrained ground
 * tracking in live mode, dead reckoning in flight, flight paths, tyre smoke and picking.
 */

// On a map without perspective, height shifts an aircraft up the screen. Halving it keeps
// aircraft close to the place they are flying over.
const ALTITUDE_SCALE = 0.45;
const TRAIL_POINTS = 90;

function shortestAngle(from, to) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

function isLiveGround(f) {
  return !f.isSim && (f.altBaro === "ground" || f.y <= 0.05);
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
        const posChanged = f.x !== ent.report.x || f.z !== ent.report.z || f.y !== ent.report.y;
        if (f.isSim) {
          ent.target.set(f.x, y, f.z);
          ent.report = { x: f.x, y: f.y, z: f.z };
          ent.targetYaw = yaw;
          ent.groundPath = null;
          ent.groundSnap = null;
          ent.groundSpeed = 0;
          ent.parkedStandHdg = null;
        } else if (!isLiveGround(f)) {
          // Airborne live flight: release ground graph tracking and use smooth 3D interpolation
          ent.groundPath = null;
          ent.groundSnap = null;
          ent.groundSpeed = 0;
          ent.parkedStandHdg = null;
          if (posChanged) {
            ent.target.set(f.x, y, f.z);
            ent.report = { x: f.x, y: f.y, z: f.z };
            ent.reportAge = 0;
          }
          ent.targetYaw = yaw;
        } else {
          this.updateLiveGroundReport(ent, f, yaw, posChanged);
        }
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

  /** Map-match a live ground report onto the airfield graph and route smoothly along taxiways. */
  updateLiveGroundReport(ent, f, yaw, posChanged) {
    const speedKt = f.speedKt || 0;
    if (!posChanged) {
      if (speedKt < 2.5 && ent.groundPath) {
        ent.groundPath.maxD = Math.min(ent.groundPath.maxD, ent.groundPath.d + 0.35);
        ent.groundPath.reportD = Math.min(ent.groundPath.reportD, ent.groundPath.d);
      }
      if (ent.groundSnap?.standId && !f.stand) f.stand = ent.groundSnap.standId;
      return;
    }

    ent.report = { x: f.x, y: f.y, z: f.z };
    ent.reportAge = 0;

    const newSnap = snapToGround(f.x, f.z, {
      heading: f.heading,
      speedKt,
      prevEdgeId: ent.groundSnap?.edgeId ?? -1,
      standoff: ent.standoff,
    });

    // Outside the surveyed airfield graph (> 42 m from any taxiway/runway/stand)
    if (!newSnap) {
      ent.groundPath = null;
      ent.groundSnap = null;
      ent.groundSpeed = 0;
      ent.parkedStandHdg = null;
      if (speedKt >= 2.5 || Math.hypot(f.x - ent.pos.x, f.z - ent.pos.z) > 1.2) {
        ent.target.set(f.x, 0, f.z);
        ent.targetYaw = yaw;
      }
      return;
    }

    // Parked squarely on a painted stand
    if (newSnap.mode === "stand") {
      if (!f.stand && newSnap.standId) f.stand = newSnap.standId;
      ent.parkedStandHdg = newSnap.hdg;
      const distToStand = Math.hypot(newSnap.x - ent.pos.x, newSnap.z - ent.pos.z);
      if (distToStand < 1.0) {
        ent.groundPath = null;
        ent.groundSpeed = 0;
        ent.groundSnap = newSnap;
        ent.target.set(newSnap.x, 0, newSnap.z);
        ent.targetYaw = Math.PI - (newSnap.hdg * Math.PI) / 180;
        return;
      }
      if (ent.groundSnap && ent.groundSnap.edgeId >= 0 && newSnap.edgeId >= 0 && distToStand < 50) {
        const currHdgDeg = (((Math.PI - ent.yaw) * 180) / Math.PI + 360) % 360;
        const currSnap = snapToGround(ent.pos.x, ent.pos.z, {
          heading: currHdgDeg,
          speedKt: Math.max(speedKt, 6),
          prevEdgeId: ent.groundSnap.edgeId,
          standoff: ent.standoff,
          ignoreStandSnap: true,
        });
        const path = currSnap && buildGroundPath(ent.pos, currSnap, newSnap, {
          speedKt: Math.max(speedKt, 6),
          headingDeg: newSnap.hdg,
          preferDir: [Math.sin(ent.yaw), Math.cos(ent.yaw)],
        });
        if (path) {
          ent.groundPath = path;
          ent.groundSnap = newSnap;
          return;
        }
      }
      ent.groundPath = null;
      ent.groundSpeed = 0;
      ent.groundSnap = newSnap;
      ent.target.set(newSnap.x, 0, newSnap.z);
      ent.targetYaw = Math.PI - (newSnap.hdg * Math.PI) / 180;
      return;
    }

    // Moving or holding on a taxiway, runway, or stand lead-in line
    ent.parkedStandHdg = null;
    const moveDx = newSnap.x - ent.pos.x, moveDz = newSnap.z - ent.pos.z;
    const moveDist = Math.hypot(moveDx, moveDz);

    // Ignore tiny GPS jitter when stationary on a taxiway / holding point
    if (speedKt < 2.5 && moveDist < 1.2) {
      ent.groundSnap = newSnap;
      if (ent.groundPath) {
        ent.groundPath.maxD = Math.min(ent.groundPath.maxD, ent.groundPath.d + 0.25);
        ent.groundPath.reportD = Math.min(ent.groundPath.reportD, ent.groundPath.d);
      }
      return;
    }

    // Detect pushback (moving slowly away from nose heading on/leaving a stand)
    const [nhx, nhz] = headingToDir(f.heading);
    const isReverse = speedKt < 12 && moveDist > 0.6
      && (newSnap.kind === GRAPH_KINDS.STAND || ent.groundSnap?.kind === GRAPH_KINDS.STAND)
      && ((moveDx * nhx + moveDz * nhz) / moveDist) < -0.35;

    // Anti-overshoot guard: if we slightly over-predicted along the same taxiway,
    // decelerate smoothly and wait instead of rubber-banding backwards
    if (!isReverse && ent.groundPath && !ent.groundPath.reverse) {
      const proj = projectOntoPolyline(ent.groundPath.pts, ent.groundPath.cum, newSnap.x, newSnap.z);
      if (proj.dist < 2.4 && proj.d < ent.groundPath.d && (ent.groundPath.d - proj.d) < 7.5) {
        ent.groundPath.reportD = proj.d;
        ent.groundPath.maxD = Math.min(ent.groundPath.maxD, ent.groundPath.d + 0.5);
        ent.groundSnap = newSnap;
        return;
      }
    }

    // Huge telemetry gap (> 850 m): reposition cleanly onto the graph instead of streaking across the airfield
    if (moveDist > 85) {
      ent.pos.set(newSnap.x, 0, newSnap.z);
      ent.target.copy(ent.pos);
      ent.groundSnap = newSnap;
      ent.groundPath = buildInitialGroundPath(newSnap, f.heading, speedKt);
      ent.groundSpeed = (speedKt * 0.514444) / 10;
      ent.targetYaw = yaw;
      return;
    }

    const currHdgDeg = (((Math.PI - ent.yaw) * 180) / Math.PI + 360) % 360;
    const currSnap = snapToGround(ent.pos.x, ent.pos.z, {
      heading: currHdgDeg,
      speedKt: Math.max(speedKt, 6),
      prevEdgeId: ent.groundSnap?.edgeId ?? -1,
      standoff: ent.standoff,
      ignoreStandSnap: true,
    });
    const preferDir = isReverse ? [-nhx, -nhz] : [Math.sin(ent.yaw), Math.cos(ent.yaw)];
    const path = currSnap && buildGroundPath(ent.pos, currSnap, newSnap, {
      speedKt,
      headingDeg: f.heading,
      reverse: isReverse,
      preferDir,
    });

    if (path) {
      ent.groundPath = path;
      ent.groundSnap = newSnap;
      if (ent.groundSpeed < 0.15 && speedKt >= 4) {
        ent.groundSpeed = Math.min((speedKt * 0.514444) / 10, 0.45);
      }
    } else {
      ent.groundPath = null;
      ent.groundSnap = newSnap;
      ent.groundSpeed = 0;
      ent.target.set(newSnap.x, 0, newSnap.z);
      ent.targetYaw = yaw;
    }
  }

  add(f, y, yaw) {
    const airline = getAirlineInfo(f.callsign);
    const built = buildAircraft(f.typeCode, f.category, airline);
    const standoff = Math.max(1.1, built.length * 0.52);

    let initX = f.x, initZ = f.z, initYaw = yaw;
    let groundSnap = null, groundPath = null, groundSpeed = 0, parkedStandHdg = null;

    if (isLiveGround(f)) {
      const snap = snapToGround(f.x, f.z, { heading: f.heading, speedKt: f.speedKt || 0, standoff });
      if (snap) {
        groundSnap = snap;
        initX = snap.x;
        initZ = snap.z;
        if (snap.mode === "stand") {
          parkedStandHdg = snap.hdg;
          initYaw = Math.PI - (snap.hdg * Math.PI) / 180;
          if (!f.stand && snap.standId) f.stand = snap.standId;
        } else if ((f.speedKt || 0) >= 4) {
          groundPath = buildInitialGroundPath(snap, f.heading, f.speedKt);
          groundSpeed = ((f.speedKt || 0) * 0.514444) / 10;
          if (groundPath) {
            const at = along(groundPath.pts, groundPath.cum, 0);
            if (at.dx || at.dz) initYaw = Math.atan2(at.dx, at.dz);
          }
        }
      }
    }

    built.mesh.position.set(initX, y, initZ);
    built.mesh.rotation.order = "YXZ";
    const trail = new Line2(new LineGeometry(), this.trailMat);
    trail.visible = false;
    trail.frustumCulled = false;
    this.group.add(built.mesh, trail);
    this.entities.set(f.id, {
      id: f.id, airline, ...built, standoff, trail, history: [], trailTimer: 0,
      data: Object.assign(f, { airline }), report: { x: f.x, y: f.y, z: f.z }, reportAge: 0,
      groundSnap, groundPath, groundSpeed, parkedStandHdg,
      pos: new THREE.Vector3(initX, y, initZ), target: new THREE.Vector3(initX, y, initZ),
      yaw: initYaw, targetYaw: initYaw, pitch: 0, roll: 0, wasAirborne: y > 0.2, seed: Math.random() * 10,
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
      ent.reportAge += dt;

      if (isLive && ent.groundPath) {
        // Smooth taxiway / runway centreline motion with inertia and conservative lookahead
        const gp = ent.groundPath;
        const vReport = (speed * 0.514444) / 10;
        const remToReport = gp.reportD - gp.d;
        const remTotal = gp.maxD - gp.d;

        let vDesired = 0;
        if (remTotal > 0.01) {
          if (remToReport > 0.05) {
            if (speed < 2.5) {
              // Finishing roll-in to a stand or holding point: gently brake over the last 15 m
              vDesired = Math.min(Math.max(0.15, remToReport * 0.65), 1.4);
            } else {
              const catchup = remToReport / 3.8;
              const vCap = speed > 40 ? Math.max(vReport * 1.45, 8.5) : Math.max(vReport * 1.55, 2.8);
              vDesired = Math.min(Math.max(vReport * 0.9, catchup), vCap);
            }
          } else if (gp.reportD < gp.d - 0.1 && remTotal < 0.7) {
            // Holding cleanly after slight lookahead overshoot
            vDesired = 0;
          } else {
            // Conservative lookahead along the taxiway between radar polls
            const distFactor = THREE.MathUtils.clamp(remTotal / Math.max(2.5, vReport * 1.5), 0, 1);
            const ageFactor = THREE.MathUtils.clamp(1 - Math.max(0, ent.reportAge - 2.5) / 4.0, 0, 1);
            vDesired = vReport * distFactor * ageFactor;
          }
        }

        const maxAccel = speed > 40 ? 4.5 : 1.6;
        const dv = THREE.MathUtils.clamp(vDesired - ent.groundSpeed, -maxAccel * 1.6 * dt, maxAccel * dt);
        ent.groundSpeed = Math.max(0, ent.groundSpeed + dv);
        gp.d = Math.min(gp.maxD, gp.d + ent.groundSpeed * dt);

        const at = along(gp.pts, gp.cum, gp.d);
        ent.pos.set(at.x, 0, at.z);
        ent.target.copy(ent.pos);

        if (ent.groundSpeed > 0.06 && (at.dx !== 0 || at.dz !== 0)) {
          const s = gp.reverse ? -1 : 1;
          ent.targetYaw = Math.atan2(at.dx * s, at.dz * s);
        } else if (ent.parkedStandHdg != null && gp.d >= gp.reportD - 0.2) {
          ent.targetYaw = Math.PI - (ent.parkedStandHdg * Math.PI) / 180;
        }
      } else {
        if (isLive && ent.parkedStandHdg != null) {
          ent.targetYaw = Math.PI - (ent.parkedStandHdg * Math.PI) / 180;
        } else if (isLive && speed > 4) {
          // Time-tapered dead reckoning so stale reports never drift indefinitely
          const ageDecay = ent.target.y > 0.2
            ? THREE.MathUtils.clamp(1 - Math.max(0, ent.reportAge - 4.0) / 6.0, 0, 1)
            : THREE.MathUtils.clamp(1 - Math.max(0, ent.reportAge - 1.5) / 2.5, 0, 1);
          if (ageDecay > 0) {
            const v = ((speed * 0.514444) / 10) * ageDecay, h = ((d.heading || 0) * Math.PI) / 180;
            ent.target.x += Math.sin(h) * v * dt;
            ent.target.z -= Math.cos(h) * v * dt;
            if (ent.target.y > 0.2) {
              ent.target.y = Math.max(0, ent.target.y + ((d.verticalRate || 0) / 60) * 0.03048 * 0.85 * ALTITUDE_SCALE * ageDecay * dt);
            }
          }
        }
        ent.pos.lerp(ent.target, alpha);
      }

      const turn = shortestAngle(ent.yaw, ent.targetYaw);
      const yawRate = isLive && ent.groundPath ? 5.2 : 4.5;
      ent.yaw += turn * Math.min(1, dt * yawRate);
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

      const running = speed > 1 || ent.groundSpeed > 0.05 || airborne;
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
    const moving = (ent.data.speedKt || 0) > 2 || ent.groundSpeed > 0.08 || airborne;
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
