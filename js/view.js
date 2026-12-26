import * as THREE from "three";

/**
 * The map view: a fixed oblique camera without perspective. Dragging pans, the wheel, a pinch or
 * + and - zoom, and the angle never changes, so the 3D model reads as a drawn 2D map.
 */

const TILT = (33 * Math.PI) / 180;      // away from straight down
const RIGHT_HEADING = (54 * Math.PI) / 180; // compass heading of screen-right: puts runway 06/24 almost level
const DISTANCE = 600;

/** Unit vectors on the ground: screen right, screen up; and towards the camera. */
export const RIGHT = new THREE.Vector3(Math.sin(RIGHT_HEADING), 0, -Math.cos(RIGHT_HEADING));
export const UP = new THREE.Vector3(-Math.cos(RIGHT_HEADING), 0, -Math.sin(RIGHT_HEADING));
const TO_CAMERA = UP.clone().multiplyScalar(-Math.sin(TILT)).add(new THREE.Vector3(0, Math.cos(TILT), 0));

const BOUNDS = { x0: -400, x1: 420, z0: -260, z1: 260 };
export const AIRPORT = { x: 24, z: 4, width: 292, depth: 176 };

export class MapView {
  constructor(element) {
    this.el = element;
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, DISTANCE * 2);
    this.camera.up.copy(UP);
    this.width = this.height = 1;
    this.x = AIRPORT.x; this.z = AIRPORT.z; this.ppu = 4;  // current centre and pixels per unit
    this.goal = { x: this.x, z: this.z, ppu: this.ppu };
    this.rate = 9;
    this.velocity = { x: 0, z: 0 };
    this.pointers = new Map();
    this.moves = [];                      // recent drag steps: [time, dx, dz]
    this.onUserMove = null;
    this.onClick = null;
    this.onHover = null;
    this.bind();
  }

  resize(width, height) {
    const first = this.width === 1;
    this.width = width;
    this.height = height;
    this.minPpu = Math.max(height / 330, width / 640);
    this.maxPpu = 84;
    if (first) {
      this.fit();
      Object.assign(this, this.goal);
    }
    this.clampGoal();
  }

  clampGoal() {
    const g = this.goal;
    g.ppu = Math.min(this.maxPpu, Math.max(this.minPpu, g.ppu));
    g.x = Math.min(BOUNDS.x1, Math.max(BOUNDS.x0, g.x));
    g.z = Math.min(BOUNDS.z1, Math.max(BOUNDS.z0, g.z));
  }

  /** Ground position under a point given in pixels from the top left. */
  groundAt(px, py, s = this) {
    const u = (px - this.width / 2) / s.ppu;
    const v = (this.height / 2 - py) / s.ppu / Math.cos(TILT);
    return { x: s.x + RIGHT.x * u + UP.x * v, z: s.z + RIGHT.z * u + UP.z * v };
  }

  /** Pixel position of a world point. */
  project(x, y, z) {
    const dx = x - this.x, dz = z - this.z;
    return {
      x: this.width / 2 + (dx * RIGHT.x + dz * RIGHT.z) * this.ppu,
      y: this.height / 2 - ((dx * UP.x + dz * UP.z) * Math.cos(TILT) + y * Math.sin(TILT)) * this.ppu,
    };
  }

  flyTo(x, z, ppu = this.goal.ppu, rate = 3.4) {
    this.velocity.x = this.velocity.z = 0;
    Object.assign(this.goal, { x, z, ppu });
    this.rate = rate;
    this.clampGoal();
  }

  fit() {
    const narrow = this.width < 700;
    const ppu = narrow
      ? Math.min(this.width / 170, this.height / 150)
      : Math.min(this.width / AIRPORT.width, this.height / (AIRPORT.depth * Math.cos(TILT)));
    this.flyTo(narrow ? 58 : AIRPORT.x, narrow ? 14 : AIRPORT.z, ppu);
  }

  /** Keep an aircraft in the middle of the screen, allowing for its height. */
  follow(pos) {
    const lift = pos.y * Math.tan(TILT);
    this.goal.x = pos.x + UP.x * lift;
    this.goal.z = pos.z + UP.z * lift;
    this.rate = Math.max(this.rate, 3.4);
    this.velocity.x = this.velocity.z = 0;
    this.clampGoal();
  }

  zoomBy(factor, px = this.width / 2, py = this.height / 2) {
    const before = this.groundAt(px, py, this.goal);
    this.goal.ppu *= factor;
    this.clampGoal();
    const after = this.groundAt(px, py, this.goal);
    this.goal.x += before.x - after.x;
    this.goal.z += before.z - after.z;
    this.rate = 9;
    this.clampGoal();
  }

  /** Move the map with the pointer; dx, dy in pixels. */
  panBy(dx, dy) {
    const u = -dx / this.ppu, v = dy / this.ppu / Math.cos(TILT);
    const mx = RIGHT.x * u + UP.x * v, mz = RIGHT.z * u + UP.z * v;
    this.goal.x += mx;
    this.goal.z += mz;
    this.clampGoal();
    return [mx, mz];
  }

  /** Glide on after a drag, at the speed of its last 80 ms. */
  fling() {
    const now = performance.now(), recent = this.moves.filter(([t]) => now - t < 80);
    const vx = recent.reduce((s, m) => s + m[1], 0) / 0.08, vz = recent.reduce((s, m) => s + m[2], 0) / 0.08;
    const k = Math.min(1, 1100 / this.ppu / (Math.hypot(vx, vz) || 1));  // at most 1100 px/s
    this.velocity.x = vx * k;
    this.velocity.z = vz * k;
  }

  bind() {
    const { el, pointers } = this;
    const local = (e) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    el.style.touchAction = "none";
    el.addEventListener("pointerdown", (e) => {
      if (e.button > 1) return;
      const p = local(e);
      pointers.set(e.pointerId, { ...p, x0: p.x, y0: p.y, t: performance.now() });
      try { el.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
      this.velocity.x = this.velocity.z = 0;
      this.moves.length = 0;
      this.goal.x = this.x;
      this.goal.z = this.z;
    });
    el.addEventListener("pointermove", (e) => {
      const p = pointers.get(e.pointerId), q = local(e);
      if (!p) return this.onHover?.(q.x, q.y);
      const now = performance.now();
      if (pointers.size === 2) {
        const [other] = [...pointers].find(([id]) => id !== e.pointerId).slice(1);
        const d0 = Math.hypot(p.x - other.x, p.y - other.y), d1 = Math.hypot(q.x - other.x, q.y - other.y);
        this.panBy((q.x - p.x) / 2, (q.y - p.y) / 2);
        if (d0 > 10) this.zoomBy(d1 / d0, (q.x + other.x) / 2, (q.y + other.y) / 2);
        this.moved = true;
      } else {
        if (Math.hypot(q.x - p.x0, q.y - p.y0) > 5) this.moved = true;
        if (this.moved) {
          const [mx, mz] = this.panBy(q.x - p.x, q.y - p.y);
          this.moves.push([now, mx, mz]);
          this.rate = 30;
        }
      }
      if (this.moved) this.onUserMove?.();
      Object.assign(p, { x: q.x, y: q.y, t: now });
    });
    const release = (e) => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      pointers.delete(e.pointerId);
      if (pointers.size) return;
      if (this.moved) this.fling();
      if (!this.moved && e.type === "pointerup") this.onClick?.(p.x, p.y);
      this.moved = false;
    };
    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      const p = local(e);
      const lines = e.deltaMode === 1 ? 33 : 1;
      this.zoomBy(Math.exp(-Math.max(-240, Math.min(240, e.deltaY * lines)) * 0.0016), p.x, p.y);
    }, { passive: false });
  }

  update(dt) {
    const { goal, velocity } = this;
    if (!this.pointers.size && (velocity.x || velocity.z)) {
      goal.x += velocity.x * dt;
      goal.z += velocity.z * dt;
      const k = Math.exp(-4.5 * dt);
      velocity.x *= k;
      velocity.z *= k;
      if (Math.hypot(velocity.x, velocity.z) * this.ppu < 4) velocity.x = velocity.z = 0;
      this.clampGoal();
    }
    const f = 1 - Math.exp(-this.rate * dt);
    // Zooming towards the cursor keeps that spot still only if centre and scale move together
    const p0 = this.ppu;
    this.ppu *= (goal.ppu / this.ppu) ** f;
    const span = 1 / goal.ppu - 1 / p0;
    const g = Math.abs(span) > 1e-6 && this.rate === 9 ? (1 / this.ppu - 1 / p0) / span : f;
    this.x += (goal.x - this.x) * g;
    this.z += (goal.z - this.z) * g;

    const c = this.camera, w = this.width / 2 / this.ppu, h = this.height / 2 / this.ppu;
    c.left = -w; c.right = w; c.top = h; c.bottom = -h;
    c.position.set(this.x, 0, this.z).addScaledVector(TO_CAMERA, DISTANCE);
    c.lookAt(this.x, 0, this.z);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }

  /** Radius on the ground that covers the whole screen. */
  get radius() {
    return Math.hypot(this.width / 2, this.height / 2 / Math.cos(TILT)) / this.ppu;
  }
}

export { TILT, DISTANCE };
