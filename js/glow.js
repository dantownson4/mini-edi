import * as THREE from "three";

/**
 * Small lamps drawn as round sprites. Their size follows the zoom but never drops below a
 * pixel or two, so runway and street lights stay readable from far away.
 */

const lamps = [];
let sprite = null;

function lampSprite() {
  if (sprite) return sprite;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "rgba(255,255,255,1)");
  r.addColorStop(0.45, "rgba(255,255,255,1)");
  r.addColorStop(0.62, "rgba(255,255,255,0.45)");
  r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  sprite = new THREE.CanvasTexture(c);
  return sprite;
}

/** @param positions [[x, y, z], ...]  @param size diameter in scene units */
export function addLamps(parent, positions, color, size, minPx = 1.5) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions.flat(), 3));
  const mat = new THREE.PointsMaterial({
    color, map: lampSprite(), transparent: true, depthWrite: false, sizeAttenuation: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  parent.add(points);
  lamps.push({ mat, size, minPx });
  return mat;
}

/** @param ppu screen pixels per scene unit  @param dpr device pixels per screen pixel */
export function sizeLamps(ppu, dpr) {
  for (const l of lamps) l.mat.size = Math.min(16, Math.max(l.minPx, l.size * ppu)) * dpr;
}

/**
 * Pools of lamp light: [[x, z, radius], ...]. They brighten whatever is already drawn there, so
 * paint, aircraft and vehicles stay visible in the light. Returns a function that sets the strength.
 */
export function addLightPools(parent, pools, color) {
  const pos = [], uv = [], idx = [];
  for (const [x, z, r] of pools) {
    const b = pos.length / 3;
    pos.push(x - r, 0, z - r, x + r, 0, z - r, x + r, 0, z + r, x - r, 0, z + r);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, "#fff");
  r.addColorStop(0.35, "#999");
  r.addColorStop(0.7, "#2c2c2c");
  r.addColorStop(1, "#000");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  const mat = new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(c), transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 3;                             // after everything solid, before the lamps themselves
  mesh.frustumCulled = false;
  parent.add(mesh);
  const base = new THREE.Color(color);
  return (strength) => {
    mesh.visible = strength > 0.01;
    mat.color.copy(base).multiplyScalar(strength);
  };
}
