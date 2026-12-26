/**
 * Procedural Web Audio API Ambient Airport Soundscape (Mini Schiphol inspired).
 * Zero external audio assets needed: synthesizes gentle Scottish airfield breeze,
 * zoom-reactive distant jet turbine hum near active planes/runways, and subtle
 * rain patter when Edinburgh Rain Mode is active.
 */

export class AirportAudio {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.volume = 0.6;
    this.masterGain = null;
    this.windGain = null;
    this.jetGain = null;
    this.jetFilter = null;
    this.rainGain = null;
  }

  _init() {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.0001;
    this.masterGain.connect(this.ctx.destination);

    // Reusable 3-second pink-ish noise buffer
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, sr * 3, sr);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.015) * 0.65;
    }

    // 1. Airfield Scottish breeze
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = buf;
    windSrc.loop = true;
    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 340;
    windFilter.Q.value = 0.7;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.14;
    windSrc.connect(windFilter).connect(this.windGain).connect(this.masterGain);
    windSrc.start();

    // 2. Jet engine turbine wash (zoom-reactive!)
    const jetSrc = this.ctx.createBufferSource();
    jetSrc.buffer = buf;
    jetSrc.loop = true;
    this.jetFilter = this.ctx.createBiquadFilter();
    this.jetFilter.type = "lowpass";
    this.jetFilter.frequency.value = 260;
    this.jetGain = this.ctx.createGain();
    this.jetGain.gain.value = 0.02;
    jetSrc.connect(this.jetFilter).connect(this.jetGain).connect(this.masterGain);
    jetSrc.start();

    // Subtle turbine whine harmonic
    const whineOsc = this.ctx.createOscillator();
    whineOsc.type = "sine";
    whineOsc.frequency.value = 185;
    const whineGain = this.ctx.createGain();
    whineGain.gain.value = 0.03;
    whineOsc.connect(whineGain).connect(this.jetGain);
    whineOsc.start();

    // 3. Rain patter layer (higher filtered noise)
    const rainSrc = this.ctx.createBufferSource();
    rainSrc.buffer = buf;
    rainSrc.loop = true;
    const rainFilter = this.ctx.createBiquadFilter();
    rainFilter.type = "highpass";
    rainFilter.frequency.value = 1400;
    this.rainGain = this.ctx.createGain();
    this.rainGain.gain.value = 0.0001;
    rainSrc.connect(rainFilter).connect(this.rainGain).connect(this.masterGain);
    rainSrc.start();
  }

  toggle() {
    this._init();
    if (!this.ctx) return false;
    this.enabled = !this.enabled;
    if (this.enabled && this.ctx.state === "suspended") {
      this.ctx.resume();
    }
    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(this.enabled ? this.volume * 0.75 : 0.0001, now, 0.25);
    return this.enabled;
  }

  /** @param volume 0..1 */
  setVolume(volume) {
    this.volume = volume;
    if (this.enabled) this.masterGain.gain.setTargetAtTime(Math.max(0.0001, volume * 0.75), this.ctx.currentTime, 0.1);
  }

  update({ closeness, nearestMovingJetDist, rainIntensity, windKt }) {
    if (!this.enabled || !this.ctx) return;
    const now = this.ctx.currentTime;

    // Closer zoom = richer ambient presence
    const zoomProximity = closeness;
    const jetProximity = nearestMovingJetDist < 120
      ? Math.pow(1 - nearestMovingJetDist / 120, 2)
      : 0;

    const targetWind = 0.08 + Math.min(0.18, (windKt || 10) * 0.007) + zoomProximity * 0.06;
    const targetJet = 0.015 + jetProximity * 0.34 + zoomProximity * 0.05;
    const targetRain = (rainIntensity || 0) * (0.14 + zoomProximity * 0.14);

    this.windGain.gain.setTargetAtTime(targetWind, now, 0.25);
    this.jetGain.gain.setTargetAtTime(targetJet, now, 0.2);
    this.jetFilter.frequency.setTargetAtTime(190 + jetProximity * 580, now, 0.2);
    this.rainGain.gain.setTargetAtTime(targetRain, now, 0.3);
  }
}
