import * as THREE from "three";
import { DISTANCE, RIGHT, TILT, UP } from "./view.js";

/**
 * Turns the rendered scene into an illustrated map: ink outlines, painted grain, tilt-shift blur,
 * glowing lamps, drifting clouds with shadows, a cloud bank around the mapped area, rain and haar.
 */

const QUAD_VS = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Seamless noise atlas. R billows, G broad shapes, B paint mottling, A fine grain. */
const NOISE_FS = /* glsl */ `
  varying vec2 vUv;
  float h(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vn(vec2 p, float n, float s) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    #define H(o) h(mod(i + o, n) + s)
    return mix(mix(H(vec2(0, 0)), H(vec2(1, 0)), f.x), mix(H(vec2(0, 1)), H(vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 uv, float n, float s) {
    float a = 0.5, v = 0.0;
    for (int i = 0; i < 6; i++) { v += a * vn(uv * n, n, s); n *= 2.0; a *= 0.5; s += 7.3; }
    return v;
  }
  // Round heads of cauliflower: inverted distance to scattered points, in several sizes
  float cells(vec2 p, float n, float s) {
    vec2 i = floor(p), f = fract(p);
    float d = 2.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(x, y), c = mod(i + o, n) + s;
      vec2 q = o + 0.15 + 0.7 * vec2(h(c), h(c + 57.3)) - f;
      d = min(d, dot(q, q));
    }
    return 1.0 - min(d, 1.0);
  }
  float billow(vec2 uv, float n, float s) {
    float a = 0.52, v = 0.0;
    for (int i = 0; i < 5; i++) { v += a * cells(uv * n, n, s); n *= 2.0; a *= 0.48; s += 3.1; }
    return v;
  }
  void main() {
    gl_FragColor = vec4(billow(vUv, 8.0, 1.0), fbm(vUv, 5.0, 9.0), fbm(vUv, 14.0, 17.0), h(vUv * 917.0 + 0.3));
  }`;

const COPY_FS = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tSrc; uniform vec2 px; uniform float threshold;
  void main() {
    vec3 c = vec3(0.0);
    for (int i = 0; i < 4; i++) c += min(texture2D(tSrc, vUv + (vec2(i % 2, i / 2) - 0.5) * px).rgb, 6.0);
    c *= 0.25;
    float l = max(c.r, max(c.g, c.b));
    gl_FragColor = vec4(c * (threshold > 0.0 ? smoothstep(threshold, threshold * 2.2, l) : 1.0), 1.0);
  }`;

const BLUR_FS = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tSrc; uniform vec2 dir; uniform float radius, tilt;
  void main() {
    float r = radius * mix(1.0, smoothstep(0.15, 0.5, abs(vUv.y - 0.5)), tilt);
    vec3 c = vec3(0.0); float w = 0.0;
    for (int i = -4; i <= 4; i++) {
      float x = float(i) / 4.0, g = exp(-x * x * 2.5);
      c += texture2D(tSrc, vUv + dir * x * r).rgb * g; w += g;
    }
    gl_FragColor = vec4(c / w, 1.0);
  }`;

const FXAA_FS = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tSrc;
  uniform vec2 px;
  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
  void main() {
    vec3 rgbNW = texture2D(tSrc, vUv + vec2(-px.x, -px.y)).rgb;
    vec3 rgbNE = texture2D(tSrc, vUv + vec2( px.x, -px.y)).rgb;
    vec3 rgbSW = texture2D(tSrc, vUv + vec2(-px.x,  px.y)).rgb;
    vec3 rgbSE = texture2D(tSrc, vUv + vec2( px.x,  px.y)).rgb;
    vec3 rgbM  = texture2D(tSrc, vUv).rgb;
    float lNW = luma(rgbNW), lNE = luma(rgbNE), lSW = luma(rgbSW), lSE = luma(rgbSE), lM = luma(rgbM);
    float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
    float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
    vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
    float dirReduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
    float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
    dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * px;
    vec3 rgbA = 0.5 * (
      texture2D(tSrc, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
      texture2D(tSrc, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
    );
    vec3 rgbB = rgbA * 0.5 + 0.25 * (
      texture2D(tSrc, vUv + dir * -0.5).rgb +
      texture2D(tSrc, vUv + dir *  0.5).rgb
    );
    float lB = luma(rgbB);
    gl_FragColor = vec4((lB < lMin || lB > lMax) ? rgbA : rgbB, 1.0);
  }`;

const FINAL_FS = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tScene, tDepth, tBlur, tBloom, tNoise;
  uniform vec2 res, centre, right2, up2, halfSize, wind, sunShift;
  uniform float ppu, dpr, time, cosT, sinT, range;
  uniform float tiltOn, cloudOn, cover, night, rain, haar, exposure, inkAmount;
  uniform vec3 cloudLit, cloudShade, haze, grade;

  // Without perspective, depth is linear: flat surfaces have no second derivative, folds do
  float depthAt(vec2 uv) { return texture2D(tDepth, uv).x; }
  float groundDepth(vec2 uv) {
    // distance along the view ray to y = 0 for this pixel
    float v = (uv.y - 0.5) * 2.0 * halfSize.y;
    return (${DISTANCE.toFixed(1)} + v * sinT / cosT - 1.0) / range;
  }
  float surface(vec2 uv) { return min(depthAt(uv), groundDepth(uv)); }

  void cloudField(vec2 p, out float raw) {
    vec2 q = p + wind;
    float broad = texture2D(tNoise, q / 620.0).g * 0.6 + texture2D(tNoise, q / 270.0 + 0.37).g * 0.4;
    float puff = texture2D(tNoise, q / 240.0).r * 0.62 + texture2D(tNoise, q / 88.0 + 0.19).r * 0.38;
    raw = broad * 1.35 + (puff - 0.72) * 0.7;
    // Clouds thin out over the airport, so that it stays in view in any weather
    vec2 a = (p - vec2(45.0, 6.0)) / vec2(120.0, 85.0);
    raw -= 0.2 * exp(-dot(a, a));
  }
  float edgeOf(vec2 p) {
    vec2 e = abs(p - vec2(5.0, 0.0)) / vec2(478.0, 306.0);
    return max(max(e.x, e.y), length(e) * 0.86);
  }
  vec3 tone(vec3 c) { c *= exposure; return c / (1.0 + max(c - 0.72, 0.0) * 0.62); }

  void main() {
    vec2 off = (vUv - 0.5) * 2.0 * halfSize;
    vec2 ground = centre + right2 * off.x + up2 * off.y / cosT;
    vec4 paint = texture2D(tNoise, ground / 46.0);
    vec4 paint2 = texture2D(tNoise, ground / 9.0);
    float blurMask = tiltOn * smoothstep(0.2, 0.42, abs(vUv.y - 0.5));

    // Ink lines where the surface folds or steps (softened when zoomed out so mobile stays clean, not stippled)
    vec2 px = max(1.0, dpr * 0.75) / res;
    float d = surface(vUv);
    float lap = abs(surface(vUv + vec2(px.x, 0.0)) + surface(vUv - vec2(px.x, 0.0)) - 2.0 * d)
              + abs(surface(vUv + vec2(0.0, px.y)) + surface(vUv - vec2(0.0, px.y)) - 2.0 * d);
    float world = lap * range;
    float unit = 1.0 / ppu;
    float zoomFade = smoothstep(1.6, 5.2, ppu);
    float ink = smoothstep(0.65 * unit + 0.015, 2.8 * unit + 0.1, world) * inkAmount * (0.35 + 0.65 * zoomFade);

    vec3 sharp = texture2D(tScene, vUv).rgb;
    sharp *= mix(vec3(1.0), vec3(0.2, 0.27, 0.42), ink);
    vec3 col = blurMask > 0.001 ? mix(sharp, texture2D(tBlur, vUv).rgb, blurMask) : sharp;

    // Painted grain that sticks to the map
    float mottle = (paint.b - 0.5) * 0.3 + (paint2.b - 0.5) * 0.16;
    col *= 1.0 + mottle * (1.0 - 0.5 * night);

    // Cloud shadows
    float raw, h = (groundDepth(vUv) - depthAt(vUv)) * range * cosT;
    float edge = edgeOf(ground);
    float bank = smoothstep(0.74, 1.02, edge);
    float th = mix(0.93, 0.62, cover);
    float near = 1.0 - smoothstep(9.0, 26.0, ppu);
    if (cloudOn > 0.0) {
      cloudField(ground - sunShift, raw);
      float s = smoothstep(th - 0.06, th + 0.16, raw) * cloudOn;
      col *= mix(vec3(1.0), vec3(0.6, 0.69, 0.84), s * 0.75 * (1.0 - night));
    }

    col += texture2D(tBloom, vUv).rgb * (0.16 + 1.1 * night);
    col = tone(col);

    // Cool, slightly faded print colours
    float l = dot(col, vec3(0.25, 0.65, 0.1));
    col = mix(vec3(l), col, 1.1);
    col = mix(col * vec3(0.93, 1.0, 1.08) + vec3(0.004, 0.012, 0.03) * (1.0 - night), col, smoothstep(0.0, 0.75, l));
    col *= grade;

    // Clouds and the bank that closes off the edge of the map
    cloudField(ground, raw);
    float a = smoothstep(th, th + 0.13, raw) * cloudOn * near;
    float bankTh = mix(1.05, 0.2, bank);
    a = max(a, smoothstep(bankTh, bankTh + 0.2, raw));
    a = max(a, smoothstep(1.0, 1.14, edge));
    a *= 1.0 - smoothstep(11.0, 14.0, h);           // aircraft high up fly above the clouds
    if (a > 0.0) {
      float r1; cloudField(ground - sunShift * 0.55, r1);
      float r2; cloudField(ground - sunShift * 0.16, r2);
      float shade = clamp(0.62 + (raw - r1) * 1.3 + (raw - r2) * 1.9, 0.0, 1.0);
      col = mix(col, mix(cloudShade, cloudLit, shade), a * 0.96);
    }

    // Haar rolls in from the coast: patchy, denser away from the middle of the screen
    if (haar > 0.0) {
      float f = texture2D(tNoise, (ground + wind * 2.0) / 700.0).g * 0.7 + texture2D(tNoise, (ground + wind) / 260.0).g * 0.5;
      col = mix(col, haze, haar * clamp(0.32 + (f - 0.5) * 1.7, 0.0, 0.86));
    }
    if (rain > 0.0) {
      vec2 rp = vUv * res / dpr; rp.x += rp.y * 0.16;
      float streak = 0.0;
      for (int i = 0; i < 2; i++) {
        float s = 1.0 + float(i) * 0.6;
        vec2 cell = vec2(rp.x / (15.0 * s), (rp.y + time * 1150.0 / s) / (170.0 * s));
        vec2 id = floor(cell); cell.y += fract(sin(id.x * 91.7) * 437.5) * 7.0; id = floor(cell);
        float k = fract(sin(dot(id, vec2(12.98, 78.23))) * 43758.5);
        vec2 f = fract(cell);
        streak += step(0.72, k) * smoothstep(0.07, 0.0, abs(f.x - 0.5)) * smoothstep(0.0, 0.18, f.y) * smoothstep(0.36, 0.18, f.y);
      }
      col = mix(col, col * vec3(0.8, 0.86, 0.95), rain * 0.6) + streak * rain * 0.13 * (1.0 - 0.45 * night);
    }

    vec2 v = vUv - 0.5;
    col *= 1.0 - dot(v, v) * 0.42;
    // Explicitly encode Linear -> sRGB here so this.graded holds perceptual sRGB for FXAA
    vec3 lin = max(col, 0.0);
    vec3 srgb = mix(lin * 12.92, pow(lin, vec3(1.0 / 2.4)) * 1.055 - 0.055, step(vec3(0.0031308), lin));
    srgb += (paint2.a - 0.5) / 160.0;
    gl_FragColor = vec4(clamp(srgb, 0.0, 1.0), 1.0);
  }`;

export class Illustrator {
  constructor(renderer, { mobile = false } = {}) {
    this.renderer = renderer;
    this.mobile = mobile;
    this.scene = new THREE.Scene();
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    const target = (o) => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, ...o });
    // 2x MSAA keeps edges crisp on both desktop and high-DPI mobile screens at half the bandwidth of 4x
    this.main = target({
      samples: 2,
      depthBuffer: true,
      depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType),
    });
    this.half = [target({ type: THREE.UnsignedByteType }), target({ type: THREE.UnsignedByteType })];
    this.quarter = [target(), target()];
    this.graded = target({ type: THREE.UnsignedByteType });

    const pass = (fragmentShader, uniforms) => new THREE.ShaderMaterial({
      vertexShader: QUAD_VS, fragmentShader, uniforms, depthTest: false, depthWrite: false,
    });
    const u = (value) => ({ value });
    this.copy = pass(COPY_FS, { tSrc: u(null), px: u(new THREE.Vector2()), threshold: u(0) });
    this.blur = pass(BLUR_FS, { tSrc: u(null), dir: u(new THREE.Vector2()), radius: u(1), tilt: u(0) });
    this.fxaa = pass(FXAA_FS, { tSrc: u(this.graded.texture), px: u(new THREE.Vector2(1 / 4, 1 / 4)) });

    const noiseSize = mobile ? 512 : 1024;
    const noise = new THREE.WebGLRenderTarget(noiseSize, noiseSize, {
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, depthBuffer: false, type: THREE.UnsignedByteType,
    });
    this.draw(pass(NOISE_FS, {}), noise);

    this.final = pass(FINAL_FS, {
      tScene: u(this.main.texture), tDepth: u(this.main.depthTexture), tBlur: u(this.half[0].texture),
      tBloom: u(this.quarter[0].texture), tNoise: u(noise.texture),
      res: u(new THREE.Vector2()), centre: u(new THREE.Vector2()), halfSize: u(new THREE.Vector2()),
      right2: u(new THREE.Vector2(RIGHT.x, RIGHT.z)), up2: u(new THREE.Vector2(UP.x, UP.z)),
      wind: u(new THREE.Vector2()), sunShift: u(new THREE.Vector2(20, 12)),
      ppu: u(4), dpr: u(1), time: u(0), cosT: u(Math.cos(TILT)), sinT: u(Math.sin(TILT)), range: u(DISTANCE * 2 - 1),
      tiltOn: u(1), cloudOn: u(1), cover: u(0.4), night: u(0), rain: u(0), haar: u(0), exposure: u(1), inkAmount: u(0.8),
      cloudLit: u(new THREE.Color(0xffffff)), cloudShade: u(new THREE.Color(0x8fa9c8)), haze: u(new THREE.Color(0xc4d0da)),
      grade: u(new THREE.Color(1, 1, 1)),
    });
  }

  get uniforms() {
    return this.final.uniforms;
  }

  setSize(width, height, dpr) {
    const w = Math.round(width * dpr), h = Math.round(height * dpr);
    this.main.setSize(w, h);
    this.graded.setSize(w, h);
    for (const t of this.half) t.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    for (const t of this.quarter) t.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    this.uniforms.res.value.set(w, h);
    this.uniforms.dpr.value = dpr;
    this.fxaa.uniforms.px.value.set(1 / w, 1 / h);
  }

  draw(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.cam);
  }

  /** Gaussian blur of `pair[0]` in place; radius in pixels of that target. */
  gaussian(pair, radius, tilt) {
    const { uniforms: b } = this.blur;
    const { width, height } = pair[0];
    b.radius.value = radius;
    b.tilt.value = tilt;
    b.tSrc.value = pair[0].texture;
    b.dir.value.set(1 / width, 0);
    this.draw(this.blur, pair[1]);
    b.tSrc.value = pair[1].texture;
    b.dir.value.set(0, 1 / height);
    this.draw(this.blur, pair[0]);
  }

  render(scene, view, time) {
    const r = this.renderer, f = this.uniforms, dpr = f.dpr.value;
    r.setRenderTarget(this.main);
    r.render(scene, view.camera);

    const c = this.copy.uniforms;
    c.tSrc.value = this.main.texture;
    c.threshold.value = 0;
    c.px.value.set(1 / this.main.width, 1 / this.main.height);
    this.draw(this.copy, this.half[0]);
    c.tSrc.value = this.half[0].texture;
    c.threshold.value = 0.75;
    c.px.value.set(1 / this.half[0].width, 1 / this.half[0].height);
    this.draw(this.copy, this.quarter[0]);
    this.gaussian(this.quarter, 9 * dpr, 0);
    if (f.tiltOn.value > 0) this.gaussian(this.half, 5.5 * dpr, 1);

    f.time.value = time % 1000;
    f.ppu.value = view.ppu;
    f.centre.value.set(view.x, view.z);
    f.halfSize.value.set(view.width / 2 / view.ppu, view.height / 2 / view.ppu);
    this.draw(this.final, this.graded);
    this.draw(this.fxaa, null);
  }
}
