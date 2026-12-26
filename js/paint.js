import * as THREE from "three";
import { hash } from "./meshbuilder.js";

/**
 * Hand-painted looking, seamlessly tiling ground textures, generated once at start-up.
 */

/** Seamless value noise in 0..1: `cells` lattice cells across the tile, `oct` octaves. */
function noiseField(size, cells, oct, seed) {
  const out = new Float32Array(size * size);
  let amp = 1, total = 0;
  for (let o = 0; o < oct; o++, cells *= 2, amp *= 0.5) {
    total += amp;
    const lat = new Float32Array(cells * cells);
    for (let i = 0; i < lat.length; i++) lat[i] = hash(i * 1.37 + seed + o * 91.7);
    const smooth = new Float32Array(size), cell = new Int32Array(size);
    for (let i = 0; i < size; i++) {
      const f = (i / size) * cells;
      cell[i] = Math.floor(f);
      const t = f - cell[i];
      smooth[i] = t * t * (3 - 2 * t);
    }
    for (let y = 0; y < size; y++) {
      const r0 = cell[y] * cells, r1 = ((cell[y] + 1) % cells) * cells, ty = smooth[y];
      for (let x = 0; x < size; x++) {
        const c0 = cell[x], c1 = (c0 + 1) % cells, tx = smooth[x];
        const a = lat[r0 + c0] + (lat[r0 + c1] - lat[r0 + c0]) * tx;
        const b = lat[r1 + c0] + (lat[r1 + c1] - lat[r1 + c0]) * tx;
        out[y * size + x] += (a + (b - a) * ty) * amp;
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

const step = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function paint(size, colorAt) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i++) {
      const [r, gg, b] = colorAt(i, x, y);
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = gg;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return { canvas: c, g };
}

function texture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Warm concrete slabs with crisp cool patches and tar joints (16 slabs across a tile). */
export function concreteTexture() {
  const size = 1024, big = noiseField(size, 5, 6, 3), fine = noiseField(size, 64, 3, 8);
  const { canvas, g } = paint(size, (i, x, y) => {
    const slab = hash(Math.floor(x / 64) * 31 + Math.floor(y / 64) * 7) - 0.5;
    let c = mix([190, 181, 160], [205, 197, 178], step(0.35, 0.65, big[i]));
    c = mix(c, [150, 162, 176], step(0.575, 0.6, big[i]) * 0.72);
    c = mix(c, [128, 142, 162], step(0.655, 0.675, big[i]) * 0.6);
    const v = 1 + (fine[i] - 0.5) * 0.16 + slab * 0.05;
    return [c[0] * v, c[1] * v, c[2] * v];
  });
  g.strokeStyle = "rgba(74,82,98,0.55)";
  g.lineWidth = 2;
  g.beginPath();
  for (let k = 0; k <= 16; k++) {
    g.moveTo(k * 64, 0); g.lineTo(k * 64, size);
    g.moveTo(0, k * 64); g.lineTo(size, k * 64);
  }
  g.stroke();
  return texture(canvas);
}

/** Blue-grey asphalt with worn and patched areas. */
export function asphaltTexture() {
  const size = 512, big = noiseField(size, 4, 6, 21), fine = noiseField(size, 90, 2, 5);
  return texture(paint(size, (i) => {
    let c = mix([78, 88, 110], [96, 106, 128], step(0.35, 0.65, big[i]));
    c = mix(c, [64, 74, 97], step(0.56, 0.59, big[i]) * 0.7);
    const v = 1 + (fine[i] - 0.5) * 0.3;
    return [c[0] * v, c[1] * v, c[2] * v];
  }).canvas);
}

/** Near-white mottling that multiplies the colour of land, with an optional mown stripe pattern. */
export function grassTexture(stripes = 0) {
  const size = 512, big = noiseField(size, 5, 5, 40 + stripes), fine = noiseField(size, 80, 2, 12);
  return texture(paint(size, (i, x) => {
    let c = mix([214, 222, 216], [255, 252, 232], step(0.38, 0.62, big[i]));
    c = mix(c, [186, 212, 208], step(0.57, 0.62, big[i]) * 0.55);
    let v = 0.96 + (fine[i] - 0.5) * 0.3;
    if (stripes) v *= Math.floor((x / size) * stripes * 2) % 2 ? 1.035 : 0.955;
    return [c[0] * v, c[1] * v, c[2] * v];
  }).canvas);
}

/** Furrows for farmland, running along v. */
export function furrowTexture() {
  const size = 512, big = noiseField(size, 4, 5, 77), fine = noiseField(size, 70, 2, 31);
  return texture(paint(size, (i, x) => {
    const row = Math.sin((x / size) * Math.PI * 2 * 16);
    const v = 0.93 + row * 0.075 + (big[i] - 0.5) * 0.34 + (fine[i] - 0.5) * 0.16;
    return [250 * v, 250 * v, 240 * v];
  }).canvas);
}
