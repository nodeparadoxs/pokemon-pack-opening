// Realistic rip / card-flip sound synthesis and wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderRip, renderTearLoop, renderGrab, renderCardFlip, renderCardSlide } from "../shared/sfx.js";

const sr = 48000;
const peak = (b) => b.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
const rms = (b) => Math.sqrt(b.reduce((s, x) => s + x * x, 0) / b.length);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("rip, grab, loop and card sounds are finite, audible and never clip", () => {
  for (const [name, fn] of Object.entries({ renderRip, renderTearLoop, renderGrab, renderCardFlip, renderCardSlide })) {
    const b = fn(sr, { seed: 11 });
    assert.ok(b.length > 0, name);
    for (const x of b) assert.ok(Number.isFinite(x), name + " finite");
    assert.ok(peak(b) <= 0.9, name + " peak " + peak(b));
    assert.ok(rms(b) > 0.01, name + " audible");
    assert.ok(Math.abs(b[0]) < 1e-6 && Math.abs(b[b.length - 1]) < 1e-6, name + " faded edges");
  }
});

test("rip is a multi-stage foil tear of about half a second; card flip is a short flick", () => {
  const rip = renderRip(sr, { seed: 3 });
  assert.ok(rip.length / sr > 0.45 && rip.length / sr < 0.8);
  const flip = renderCardFlip(sr, { seed: 3 });
  assert.ok(flip.length / sr >= 0.1 && flip.length / sr <= 0.16);
});

test("card flips vary from card to card so a pack never sounds repetitive", () => {
  const a = renderCardFlip(sr, { seed: 1 });
  const b = renderCardFlip(sr, { seed: 2 });
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
  assert.ok(diff > 1, "different seeds give different flicks");
});

test("tear loop joins seamlessly", () => {
  const b = renderTearLoop(sr, { seed: 5 });
  // sample-to-sample jump at the loop point stays small relative to the signal
  const jump = Math.abs(b[0] - b[b.length - 1]);
  assert.ok(jump < 0.05, "loop jump " + jump);
});

test("sfx module is loaded by the page and shipped in the Cloudflare build", () => {
  assert.match(read("../index.html"), /shared\/sfx\.js\?v=/);
  assert.match(read("../scripts/build-cf.mjs"), /"shared\/sfx\.js"/);
});

test("pack rip and card flips use the realistic sounds, with the old crinkle as fallback", () => {
  const app = read("../app.js");
  assert.match(app, /window\.ppoSoundOn = \(\) => soundOn;/);
  assert.match(app, /S\.grab\(\)/);
  assert.match(app, /S\.dragStart\(\)/);
  assert.match(app, /S\.dragMove\(/);
  assert.match(app, /S\.rip\(fromDrag\)/);
  assert.match(app, /S\.cardFlip\(\)/);
  assert.match(app, /S\.cardSlide\(\)/);
  const battle = read("../battle.js");
  assert.match(battle, /window\.PPOSfx\.cardFlip\(\)/);
  assert.match(battle, /window\.PPOSfx\.rip\(\)/);
  const sfx = read("../shared/sfx.js");
  assert.match(sfx, /pointerdown/);
  assert.match(sfx, /touchstart/);
});

test("tap on the pack rips it, and drag tear uses tension easing", () => {
  const app = read("../app.js");
  assert.match(app, /function tearEase\(/);
  assert.match(app, /a tap on the pack rips it/);
  assert.match(app, /tear-seam/);
});
