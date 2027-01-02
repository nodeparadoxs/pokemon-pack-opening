import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import PackArt from "../pack-art.js";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const sets = JSON.parse(read("data/sets.json"));

test("every catalog set gets a distinct simulated wrapper with its own chase art and colors", () => {
  assert.equal(sets.length, 167);
  const colors = new Set();
  for (const set of sets) {
    const markup = PackArt.html(set);
    assert.match(markup, new RegExp(`data-pack-set="${set.id.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}"`), set.name);
    assert.match(markup, /DIGITAL PACK SIMULATION/, set.name);
    assert.match(markup, /--rb-foil1:hsl\(/, set.name);
    const chaseName = String(set.chase.name).replaceAll("&", "&amp;").replaceAll("'", "&#39;");
    assert.ok(markup.includes(chaseName), `missing chase name for ${set.name}`);
    colors.add(PackArt.palette(set).foil1);
  }
  assert.ok(colors.size > 120, `expected broad palette variation, got ${colors.size} distinct colors`);
});

test("extensionless TCGdex chase and logo URLs normalize to image files", () => {
  const markup = PackArt.html({
    id: "sv1", name: "Scarlet & Violet", serie: "sv",
    logo: "https://assets.tcgdex.net/en/sv/sv1/logo",
    chase: { name: "Special Illustration Rare", image: "https://assets.tcgdex.net/en/sv/sv1/198" },
  });
  assert.match(markup, /https:\/\/assets\.tcgdex\.net\/en\/sv\/sv1\/logo\.webp/);
  assert.match(markup, /https:\/\/assets\.tcgdex\.net\/en\/sv\/sv1\/198\/low\.webp/);
  assert.match(markup, /Simulated Scarlet &amp; Violet booster pack featuring Special Illustration Rare/);
});

test("per-set wrappers, crowned RB identity, skip flow, and PSA-style grading are wired in", () => {
  const app = read("app.js");
  const html = read("index.html");
  const mysticShop = read("mystic-shop.js");
  const grading = read("psa-style.css");
  assert.match(app, /return window\.PackArt\.html\(displaySet/);
  assert.ok(app.indexOf("commitPack(set, pulls, mode, price)") < app.indexOf("if (skipRequested) revealAll()"));
  assert.match(app, /id="skip-opening"/);
  assert.match(app, /PSA-style simulation only — not PSA grading or certification/);
  assert.match(mysticShop, /psa-style-slab/);
  assert.match(mysticShop, /SIMULATED · NOT PSA CERTIFIED/);
  assert.match(grading, /#c91f2b/);
  assert.match(html, /ripbooster-theme\.css\?v=20270102/);
  assert.match(html, /<script src="pack-art\.js\?v=20270102"><\/script>/);
  assert.match(read("favicon.svg"), /RB/);
});
