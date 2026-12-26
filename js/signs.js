import * as THREE from "three";
import { GATE_SIGNS, PLACES, RWY, RWY_DIR, rwyToWorld } from "./config.js";
import { AIRFIELD } from "./layout.js";

/** Names on the map: white lettering lying on the ground, and HTML signs for gates and places. */

const FONT = "Archivo, Arial, sans-serif";

function lettering(text) {
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  const font = `700 96px ${FONT}`;
  g.font = font;
  c.width = Math.ceil(g.measureText(text).width) + 40;
  c.height = 132;
  g.font = font;
  g.textBaseline = "middle";
  g.shadowColor = "rgba(24,40,60,0.75)";
  g.shadowBlur = 14;
  g.fillStyle = "#eef3f6";
  g.fillText(text, 20, 70);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(c.width / c.height, 1), new THREE.MeshBasicMaterial({
    map, transparent: true, depthWrite: false,
  }));
  mesh.renderOrder = -300;                          // on the ground, underneath everything that stands on it
  return mesh;
}

export class MapSigns {
  constructor(scene, layer, onOpen) {
    this.visible = true;
    this.texts = [];
    const half = RWY.lengthUnits / 2, R = AIRFIELD.runway;
    const add = (text, x, z, size, dir) => {
      const mesh = lettering(text);
      // lie flat, reading along `dir`
      const right = new THREE.Vector3(dir.x, 0, dir.z), up = new THREE.Vector3(dir.z, 0, -dir.x);
      mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, new THREE.Vector3(0, 1, 0)));
      mesh.position.set(x, 0, z);
      scene.add(mesh);
      this.texts.push({ mesh, size });
    };
    let p = rwyToWorld(-6, -7.5);
    add("Runway 06 / 24", p.x, p.z, 1, RWY_DIR);
    p = rwyToWorld(-half - R.stop06 - 5, 0);
    add("06", p.x, p.z, 0.9, RWY_DIR);
    p = rwyToWorld(half + R.stop24 + 5, 0);
    add("24", p.x, p.z, 0.9, RWY_DIR);
    p = rwyToWorld(-52, 13.6);
    add("Taxiway Alpha", p.x, p.z, 0.62, RWY_DIR);
    const closed = AIRFIELD.crosses.map(([x, z]) => [x / 100, z / 100]);
    if (closed.length > 1) {
      const [a, b] = [closed[0], closed.at(-1)];
      let dx = b[0] - a[0], dz = b[1] - a[1];
      const l = Math.hypot(dx, dz) || 1;
      if (dx < 0) { dx = -dx; dz = -dz; }
      add("Runway 12 / 30 (closed)", (a[0] + b[0]) / 2 + 4.5, (a[1] + b[1]) / 2 - 3, 0.6, { x: dx / l, z: dz / l });
    }

    this.signs = [];
    const sign = (item, cls, label) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = `map-sign ${cls}`;
      el.textContent = label;
      el.title = item.name;
      el.tabIndex = -1;
      el.addEventListener("click", () => onOpen(item));
      layer.appendChild(el);
      this.signs.push({ el, item, cls });
    };
    for (const g of GATE_SIGNS) sign({ ...g, ppu: 22 }, "gate", g.label);
    for (const pl of PLACES) if (pl.kind !== "list") sign(pl, pl.kind, pl.name);
  }

  setVisible(on) {
    this.visible = on;
  }

  update(view, night) {
    const { ppu } = view;
    // Ground lettering keeps a readable size on screen and makes way for the real paint up close
    const size = Math.min(7, 24 / ppu), opacity = this.visible ? 0.95 * (1 - THREE.MathUtils.smoothstep(ppu, 11, 17)) : 0;
    for (const t of this.texts) {
      t.mesh.visible = opacity > 0.01;
      t.mesh.scale.setScalar(size * t.size);
      t.mesh.material.opacity = opacity;
      t.mesh.material.color.setScalar(1 - 0.45 * night);
    }
    for (const { el, item, cls } of this.signs) {
      const show = this.visible && (cls === "gate" ? ppu > 3 && ppu < 30 : cls === "town" ? ppu < 14 : ppu > 9 && ppu < 40);
      const p = show && view.project(item.x, cls === "gate" ? 1.6 : 0.8, item.z);
      if (!show || p.x < -120 || p.y < -40 || p.x > view.width + 120 || p.y > view.height + 40) {
        if (!el.hidden) el.hidden = true;
        continue;
      }
      if (el.hidden) el.hidden = false;
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
    }
  }
}
