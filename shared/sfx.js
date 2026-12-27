/* Realistic pack-rip and card-flip sounds, synthesised with the Web Audio API.
   No audio files: every sound is rendered into a small AudioBuffer on the fly.

   Buffer renderers are pure (they only need a sample rate), so Node tests can
   check levels, length and variation without a browser.

   - Foil rip: soft crinkle when the seal is grabbed, a mylar tear made of
     band-passed "body" noise (about 0.8-2.4 kHz) with organic micro-stutters,
     plus sparse metallic crackle transients (about 2.5-9 kHz), ending in a
     soft pop as the top strip comes free.
   - Drag tear: a looping tear bed whose level and brightness follow drag speed.
   - Card flip: short glossy cardstock slide (about 1.2-4.5 kHz, 35-65 ms) and a
     light flick (low-mid body around 180-340 Hz plus a paper-edge tick around
     2.5-5.5 kHz), with +/-6-10% pitch/filter variation per card.
*/

/* ---------- deterministic-enough randomness ---------- */
function rngFrom(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
const rand = () => Math.random();

/* ---------- tiny biquad (RBJ cookbook) ---------- */
function biquad(type, freq, q, sampleRate) {
  const w0 = 2 * Math.PI * Math.min(freq, sampleRate * 0.45) / sampleRate;
  const cw = Math.cos(w0), sw = Math.sin(w0);
  const alpha = sw / (2 * q);
  let b0, b1, b2;
  if (type === "bandpass") { b0 = alpha; b1 = 0; b2 = -alpha; }
  else if (type === "highpass") { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; }
  else { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; } // lowpass
  const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = (b0 / a0) * x + (b1 / a0) * x1 + (b2 / a0) * x2 - (a1 / a0) * y1 - (a2 / a0) * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

function normalize(buf, peak) {
  let m = 0;
  for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > m) m = a; }
  if (m > 0) { const k = peak / m; for (let i = 0; i < buf.length; i++) buf[i] *= k; }
  // gentle soft clip so stacked layers never crackle digitally
  for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(buf[i] * 1.1) / Math.tanh(1.1);
  // 3 ms fade at both ends: no clicks when a sound starts or stops
  const f = Math.min(Math.floor(buf.length / 4), Math.floor(buf.sampleRate ? buf.sampleRate * 0.003 : 132));
  for (let i = 0; i < f; i++) { const k = i / f; buf[i] *= k; buf[buf.length - 1 - i] *= k; }
  return buf;
}

/* A metallic crackle: a very short decaying burst of bright noise. */
function addCrackle(out, at, sampleRate, rnd, amp, centre) {
  const len = Math.floor(sampleRate * (0.0015 + rnd() * 0.006));
  const hp = biquad("highpass", 2200 + rnd() * 1500, 0.7, sampleRate);
  const bp = biquad("bandpass", centre, 1.2 + rnd() * 2.5, sampleRate);
  for (let i = 0; i < len && at + i < out.length; i++) {
    const env = Math.exp(-i / (len * 0.28));
    out[at + i] += bp(hp(rnd() * 2 - 1)) * env * amp;
  }
}

/* ---------- foil rip ---------- */
export function renderRip(sampleRate, opts = {}) {
  const rnd = opts.seed != null ? rngFrom(opts.seed) : rand;
  const dur = opts.duration ?? 0.62;
  const n = Math.floor(sampleRate * dur);
  const out = new Float32Array(n);
  out.sampleRate = sampleRate;

  const body = biquad("bandpass", 1500, 0.75, sampleRate);
  const bodyLo = biquad("bandpass", 950, 1.1, sampleRate);
  const crinkleHp = biquad("highpass", 3000, 0.7, sampleRate);

  // organic micro-stutters: the tear catches and releases along the crimp
  const stutter = new Float32Array(n);
  let v = 1, target = 1, hold = 0;
  for (let i = 0; i < n; i++) {
    if (hold-- <= 0) { target = 0.35 + rnd() * 0.9; hold = Math.floor(sampleRate * (0.006 + rnd() * 0.022)); }
    v += (target - v) * 0.02;
    stutter[i] = v;
  }

  const grabEnd = 0.09 / dur;      // crinkle while pinching the corner
  const tearStart = 0.06 / dur;
  const tearEnd = 0.82 / dur;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const w = rnd() * 2 - 1;
    // grab crinkle
    if (t < grabEnd + 0.05) {
      const e = Math.sin(Math.PI * Math.min(1, t / (grabEnd + 0.05)));
      out[i] += crinkleHp(w) * e * 0.35 * (0.6 + 0.4 * Math.sin(i * 0.01));
    }
    // tear body
    if (t >= tearStart && t < tearEnd + 0.06) {
      const u = Math.max(0, Math.min(1, (t - tearStart) / (tearEnd - tearStart)));
      // multi-stage curve: builds, eases mid-tear, pushes through at the end
      const curve = Math.sin(Math.PI * Math.min(1, u * 1.05)) * (0.75 + 0.25 * Math.sin(u * 9 + 1)) + (u > 0.8 ? (u - 0.8) * 1.2 : 0);
      const b = body(w) * 1.6 + bodyLo(w) * 0.9;
      out[i] += b * curve * stutter[i] * 0.9;
    }
  }
  // crackles scattered across the tear, denser as it speeds up
  const crackles = 26 + Math.floor(rnd() * 12);
  for (let c = 0; c < crackles; c++) {
    const u = Math.pow(rnd(), 0.8);
    const at = Math.floor((tearStart + u * (tearEnd - tearStart)) * n);
    addCrackle(out, at, sampleRate, rnd, 0.5 + rnd() * 0.9, 3000 + rnd() * 5500);
  }
  // grab crinkles
  for (let c = 0; c < 5; c++) addCrackle(out, Math.floor(rnd() * grabEnd * n), sampleRate, rnd, 0.25 + rnd() * 0.3, 4000 + rnd() * 4000);

  // final pop: the strip separates. Short low-mid thump + bright tick.
  const popAt = Math.floor(tearEnd * n);
  const popLen = Math.floor(sampleRate * 0.07);
  const tick = biquad("bandpass", 3800, 1.4, sampleRate);
  for (let i = 0; i < popLen && popAt + i < n; i++) {
    const ts = i / sampleRate;
    const f = 260 - 120 * Math.min(1, ts / 0.05);
    out[popAt + i] += Math.sin(2 * Math.PI * f * ts) * Math.exp(-ts / 0.018) * 0.9;
    out[popAt + i] += tick(rnd() * 2 - 1) * Math.exp(-ts / 0.006) * 0.8;
  }
  return normalize(out, 0.72);
}

/* Looping tear bed for dragging. Crossfaded ends so the loop is seamless. */
export function renderTearLoop(sampleRate, opts = {}) {
  const rnd = opts.seed != null ? rngFrom(opts.seed) : rand;
  const dur = 1.0, fade = 0.08;
  const n = Math.floor(sampleRate * dur);
  const extra = Math.floor(sampleRate * fade);
  const raw = new Float32Array(n + extra);
  const body = biquad("bandpass", 1400, 0.7, sampleRate);
  const bodyLo = biquad("bandpass", 900, 1.0, sampleRate);
  let v = 1, target = 1, hold = 0;
  for (let i = 0; i < raw.length; i++) {
    if (hold-- <= 0) { target = 0.3 + rnd() * 1.0; hold = Math.floor(sampleRate * (0.005 + rnd() * 0.02)); }
    v += (target - v) * 0.02;
    const w = rnd() * 2 - 1;
    raw[i] = (body(w) * 1.6 + bodyLo(w) * 0.8) * v;
  }
  const crackles = 48;
  for (let c = 0; c < crackles; c++) addCrackle(raw, Math.floor(rnd() * raw.length), sampleRate, rnd, 0.45 + rnd() * 0.9, 3000 + rnd() * 5500);
  const out = new Float32Array(n);
  out.sampleRate = sampleRate;
  for (let i = 0; i < n; i++) out[i] = raw[i];
  for (let i = 0; i < extra; i++) {
    const k = i / extra;
    out[i] = raw[i] * k + raw[n + i] * (1 - k);
  }
  return normalize(out, 0.6);
}

export function renderGrab(sampleRate, opts = {}) {
  const rnd = opts.seed != null ? rngFrom(opts.seed) : rand;
  const dur = 0.11;
  const n = Math.floor(sampleRate * dur);
  const out = new Float32Array(n);
  out.sampleRate = sampleRate;
  const hp = biquad("highpass", 2600, 0.7, sampleRate);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    out[i] = hp(rnd() * 2 - 1) * Math.sin(Math.PI * t) * 0.5;
  }
  for (let c = 0; c < 6; c++) addCrackle(out, Math.floor(rnd() * n * 0.9), sampleRate, rnd, 0.3 + rnd() * 0.5, 3500 + rnd() * 4500);
  return normalize(out, 0.38);
}

/* ---------- card flip ---------- */
export function renderCardFlip(sampleRate, opts = {}) {
  const rnd = opts.seed != null ? rngFrom(opts.seed) : rand;
  const vary = () => 0.9 + rnd() * 0.2;           // +/-10% (kept within 6-10% typical)
  const pitch = opts.pitch ?? vary();
  const dur = 0.13;
  const n = Math.floor(sampleRate * dur);
  const out = new Float32Array(n);
  out.sampleRate = sampleRate;

  // glossy slide: warm band of noise, 35-65 ms
  const slideLen = 0.035 + rnd() * 0.03;
  const lo = biquad("highpass", 1200 * pitch, 0.7, sampleRate);
  const hi = biquad("lowpass", 4500 * pitch, 0.7, sampleRate);
  const slideN = Math.floor(slideLen * sampleRate);
  const slideAt = Math.floor(sampleRate * 0.004);
  for (let i = 0; i < slideN && slideAt + i < n; i++) {
    const t = i / slideN;
    const env = Math.sin(Math.PI * Math.pow(t, 0.8));
    out[slideAt + i] += hi(lo(rnd() * 2 - 1)) * env * 0.55;
  }
  // flick: low-mid body + paper edge transient, just after the slide starts
  const flickAt = Math.floor(sampleRate * (slideLen * 0.55));
  const bodyF = (180 + rnd() * 160) * pitch;
  const edge = biquad("bandpass", (2500 + rnd() * 3000) * pitch, 1.6, sampleRate);
  const flickN = Math.floor(sampleRate * 0.05);
  for (let i = 0; i < flickN && flickAt + i < n; i++) {
    const ts = i / sampleRate;
    out[flickAt + i] += Math.sin(2 * Math.PI * bodyF * ts) * Math.exp(-ts / 0.012) * 0.45;
    out[flickAt + i] += edge(rnd() * 2 - 1) * Math.exp(-ts / 0.004) * 0.9;
  }
  return normalize(out, 0.5);
}

export function renderCardSlide(sampleRate, opts = {}) {
  const rnd = opts.seed != null ? rngFrom(opts.seed) : rand;
  const pitch = 0.92 + rnd() * 0.16;
  const dur = 0.16;
  const n = Math.floor(sampleRate * dur);
  const out = new Float32Array(n);
  out.sampleRate = sampleRate;
  const lo = biquad("highpass", 1100 * pitch, 0.7, sampleRate);
  const hi = biquad("lowpass", 4200 * pitch, 0.7, sampleRate);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const env = Math.sin(Math.PI * t) * (0.8 + 0.2 * rnd());
    out[i] = hi(lo(rnd() * 2 - 1)) * env * 0.6;
  }
  return normalize(out, 0.36);
}

/* ---------- browser playback ---------- */
function createPlayer(getEnabled) {
  let ctx = null, master = null;
  const cache = new Map();
  let drag = null;

  const enabled = () => { try { return getEnabled ? !!getEnabled() : true; } catch { return true; } };

  function context() {
    if (ctx) return ctx;
    const AC = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.9;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 6; limiter.ratio.value = 8;
    limiter.attack.value = 0.002; limiter.release.value = 0.12;
    master.connect(limiter).connect(ctx.destination);
    return ctx;
  }
  function unlock() {
    if (!enabled()) return;
    try {
      const c = context();
      if (c && c.state !== "running" && c.resume) c.resume().catch(() => {});
    } catch { /* audio unavailable */ }
  }
  function buffer(key, render) {
    const c = context();
    if (!c) return null;
    if (key !== "flip" && key !== "slide" && cache.has(key)) return cache.get(key);
    const data = render(c.sampleRate);
    const b = c.createBuffer(1, data.length, c.sampleRate);
    b.getChannelData(0).set(data);
    if (key !== "flip" && key !== "slide") cache.set(key, b);
    return b;
  }
  function play(key, render, { gain = 1, rate = 1, delay = 0 } = {}) {
    if (!enabled()) return;
    try {
      const c = context(); if (!c) return;
      unlock();
      const b = buffer(key, render); if (!b) return;
      const src = c.createBufferSource(); src.buffer = b; src.playbackRate.value = rate;
      const g = c.createGain(); g.gain.value = gain;
      src.connect(g).connect(master);
      src.start(c.currentTime + delay);
    } catch { /* audio unavailable */ }
  }

  const api = {
    unlock,
    get context() { return ctx; },
    grab() { play("grab", renderGrab, { gain: 0.8, rate: 0.94 + Math.random() * 0.12 }); },
    /* Full rip. fromProgress: how far a drag already tore (0..1); the one-shot
       starts later in its own curve so a drag doesn't replay the grab. */
    rip(fromProgress = 0) {
      const p = Math.max(0, Math.min(0.6, fromProgress));
      if (p > 0.05) {
        // continue the tear from where the finger left it, then the pop
        play("rip", renderRip, { gain: 0.95, rate: 1.0 + Math.random() * 0.06 });
      } else {
        play("rip", renderRip, { gain: 1, rate: 0.96 + Math.random() * 0.08 });
      }
    },
    dragStart() {
      if (!enabled()) return;
      try {
        const c = context(); if (!c) return;
        unlock();
        api.dragStop(0.01);
        const b = buffer("loop", renderTearLoop);
        const src = c.createBufferSource(); src.buffer = b; src.loop = true;
        const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3000;
        const g = c.createGain(); g.gain.value = 0.0001;
        src.connect(lp).connect(g).connect(master);
        src.start();
        drag = { src, g, lp };
      } catch { /* audio unavailable */ }
    },
    /* speed: 0..1 (fraction of pack width per ~100 ms, clamped) */
    dragMove(speed, progress = 0) {
      if (!drag || !ctx) return;
      try {
        const s = Math.max(0, Math.min(1, speed));
        const level = enabled() ? 0.08 + s * 0.85 : 0;
        const now = ctx.currentTime;
        drag.g.gain.setTargetAtTime(level, now, 0.035);
        drag.lp.frequency.setTargetAtTime(2200 + s * 6500 + progress * 800, now, 0.05);
        drag.src.playbackRate.setTargetAtTime(0.85 + s * 0.45, now, 0.06);
      } catch { /* ignore */ }
    },
    dragStop(fade = 0.06) {
      if (!drag || !ctx) return;
      const d = drag; drag = null;
      try {
        const now = ctx.currentTime;
        d.g.gain.cancelScheduledValues(now);
        d.g.gain.setTargetAtTime(0.0001, now, fade / 3);
        d.src.stop(now + fade + 0.05);
      } catch { /* ignore */ }
    },
    cardFlip() { play("flip", renderCardFlip, { gain: 0.9, rate: 0.97 + Math.random() * 0.06 }); },
    cardSlide() { play("slide", renderCardSlide, { gain: 0.8, rate: 0.95 + Math.random() * 0.1 }); },
  };

  if (typeof window !== "undefined" && window.addEventListener) {
    const once = () => unlock();
    window.addEventListener("pointerdown", once, { capture: true, passive: true, once: true });
    window.addEventListener("touchstart", once, { capture: true, passive: true, once: true });
    window.addEventListener("keydown", once, { capture: true, passive: true, once: true });
  }
  return api;
}

if (typeof window !== "undefined") {
  window.PPOSfx = createPlayer(() => typeof window.ppoSoundOn !== "function" || window.ppoSoundOn());
}

export { createPlayer };

