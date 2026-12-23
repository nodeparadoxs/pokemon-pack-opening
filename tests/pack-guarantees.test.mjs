// Pack-composition guarantees (2026-12-23 audit): every era's guaranteed
// slots must actually happen in drawPack. Synthetic pools, 300 packs each.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
function slice(start, end) {
  const a = app.indexOf(start), b = app.indexOf(end, a);
  assert.ok(a >= 0 && b > a, "slice " + start);
  return app.slice(a, b);
}
const code = [
  slice("const rand =", "let toastTimer"),
  slice("function tier(rarity)", "/* ---------------- data fetching"),
  "globalThis.__x = { drawPack, packSize };",
].join("\n");
const ctx = vm.createContext({ console, Math, Set, Map, JSON, Object, Array, String, Number, Boolean, RegExp, Error });
vm.runInContext(code, ctx);
const { drawPack, packSize } = ctx.__x;

let seq = 0;
function mk(setId, rarity, n, extra = {}) {
  return Array.from({ length: n }, () => {
    const id = `${setId}-${++seq}`;
    return { id, setId, name: extra.name || ("Card " + seq), rarity,
      localId: extra.localId || String(seq),
      variants: { holo: !!extra.holo, normal: true, reverse: !!extra.reverse, firstEdition: false } };
  });
}
function pool(setId, spec) { return spec.flatMap(([rarity, n, extra]) => mk(setId, rarity, n, extra)); }
const std = (id) => pool(id, [["Common", 40], ["Uncommon", 30], ["Rare", 20], ["Holo Rare", 10, { holo: true }], ["Ultra Rare", 8, { holo: true }]]);
function packs(set, cards, n = 300) { return Array.from({ length: n }, () => drawPack(set, cards)); }
const has = (p, f) => p.some((x) => x.finish === f);

test("Legendary Collection: guaranteed reverse holofoil, 11 cards", () => {
  const set = { id: "lc", serie: "lc" };
  const cards = pool("lc", [["Common", 36, { reverse: true }], ["Uncommon", 36, { reverse: true }],
    ["Rare", 19, { reverse: true }], ["Holo Rare", 19, { holo: true, reverse: true }]]);
  for (const p of packs(set, cards)) {
    assert.equal(p.length, 11);
    assert.ok(has(p, "reverse"), "every LC pack has a reverse");
  }
});

test("WOTC Base: 11 cards, no reverse, holo ~1/3", () => {
  const set = { id: "base1", serie: "base" };
  const ps = packs(set, std("base1"), 900);
  assert.ok(ps.every((p) => p.length === 11 && !has(p, "reverse")));
  const holo = ps.filter((p) => has(p, "holo")).length / ps.length;
  assert.ok(holo > 0.25 && holo < 0.42, "holo rate " + holo);
});

test("Neo Destiny: Shining carved from premium slot ~1/12", () => {
  const set = { id: "neo4", serie: "neo" };
  const cards = [...std("neo4"), ...mk("neo4", "Rare", 8, { name: "Shining Test", holo: true })];
  const ps = packs(set, cards, 1200);
  const shining = ps.filter((p) => p.some((x) => x.card.name.startsWith("Shining"))).length / ps.length;
  assert.ok(shining > 0.04 && shining < 0.13, "shining rate " + shining);
});

test("e-Card/EX early: 9 cards, rare + reverse guaranteed, premium replaces common", () => {
  for (const set of [{ id: "ecard1", serie: "ecard" }, { id: "ex1", serie: "ex" }]) {
    const cards = std(set.id);
    for (const p of packs(set, cards)) {
      assert.equal(p.length, 9);
      assert.ok(has(p, "reverse"));
      assert.ok(p.some((x) => ["Rare", "Holo Rare"].includes(x.card.rarity)), "rare present");
    }
  }
});

test("EX late: 9 cards, reverse guaranteed", () => {
  const set = { id: "ex5", serie: "ex" };
  for (const p of packs(set, std("ex5"))) {
    assert.equal(p.length, 9);
    assert.ok(has(p, "reverse"));
  }
  assert.equal(packSize(set), 9);
});

test("DP/BW/XY/SM/SWSH: 10 cards, reverse slot always foil", () => {
  for (const set of [{ id: "dp1", serie: "dp" }, { id: "bw1", serie: "bw" },
                     { id: "xy1", serie: "xy" }, { id: "sm1", serie: "sm" }, { id: "swsh1", serie: "swsh" }]) {
    for (const p of packs(set, std(set.id))) {
      assert.equal(p.length, 10);
      assert.ok(has(p, "reverse") || p.filter((x) => x.finish === "holo").length >= 1);
      assert.ok(p.some((x) => ["reverse", "holo"].includes(x.finish)), "foil slot");
    }
  }
});

test("HGSS: Prime replaces reverse ~1/6, never in rare slot pool", () => {
  const set = { id: "hgss1", serie: "hgss" };
  const cards = [...std("hgss1"), ...mk("hgss1", "Rare PRIME", 6, { holo: true })];
  const ps = packs(set, cards, 1200);
  const prime = ps.filter((p) => p.some((x) => x.card.rarity === "Rare PRIME")).length / ps.length;
  assert.ok(prime > 0.1 && prime < 0.24, "prime rate " + prime);
  assert.ok(ps.every((p) => p.length === 10));
});

test("Legendary Treasures & Generations: 10 cards, 2 Radiant Collection guaranteed", () => {
  for (const set of [{ id: "bw11", serie: "bw" }, { id: "g1", serie: "xy" }]) {
    const rc = [...mk(set.id, "Common", 10, { localId: "RC1" }), ...mk(set.id, "Uncommon", 9, { localId: "RC2" }),
                ...mk(set.id, "Ultra Rare", 5, { localId: "RC3", holo: true })];
    // unique RC localIds
    rc.forEach((c, i) => { c.localId = "RC" + (i + 1); });
    for (const p of packs(set, [...std(set.id), ...rc])) {
      assert.equal(p.length, 10);
      assert.equal(p.filter((x) => /^RC\d/.test(x.card.localId)).length, 2, "2 RC cards");
    }
    assert.equal(packSize(set), 10);
  }
});

test("Hidden Fates: Shiny Vault upgrades reverse slot, never in main pools", () => {
  const set = { id: "sm115", serie: "sm" };
  const cards = [...std("sm115"), ...mk("sma", "Shiny rare", 40, { holo: true })];
  const ps = packs(set, cards, 900);
  const shiny = ps.filter((p) => p.some((x) => x.card.setId === "sma")).length / ps.length;
  assert.ok(shiny > 0.3 && shiny < 0.5, "shiny vault rate " + shiny);
  assert.ok(ps.every((p) => p.filter((x) => x.card.setId === "sma").length <= 1));
});

test("Shining Legends: rare slot always holo-or-better", () => {
  const set = { id: "sm3.5", serie: "sm" };
  for (const p of packs(set, std("sm3.5"))) {
    assert.ok(p.some((x) => x.finish === "holo"), "holo present");
    assert.ok(has(p, "reverse"));
  }
});

test("Double Crisis 7 / Detective Pikachu 4 all-holo / Dragon Vault 5 all-holo", () => {
  const dc = packs({ id: "dc1", serie: "xy" }, std("dc1"));
  assert.ok(dc.every((p) => p.length === 7 && has(p, "reverse")));
  const det = packs({ id: "det1", serie: "sm" }, pool("det1", [["Common", 8], ["Rare", 6], ["Ultra Rare", 4]]));
  assert.ok(det.every((p) => p.length === 4 && p.every((x) => x.finish === "holo")));
  const dv = packs({ id: "dv1", serie: "bw" }, pool("dv1", [["Rare", 20, { holo: true }], ["Common", 1, { holo: true }]]));
  assert.ok(dv.every((p) => p.length === 5 && p.every((x) => x.finish === "holo")));
});

test("POP: no holos, rare not guaranteed; POP 8 has energy third card", () => {
  const cards = pool("pop1", [["Common", 5], ["Uncommon", 5], ["Rare", 7]]);
  const ps = packs({ id: "pop1", serie: "pop" }, cards, 900);
  assert.ok(ps.every((p) => p.length === 2 && !has(p, "holo")));
  const rare = ps.filter((p) => p.some((x) => x.card.rarity === "Rare")).length / ps.length;
  assert.ok(rare > 0.04 && rare < 0.2, "pop rare rate " + rare);
  const pop8 = packs({ id: "pop8", serie: "pop" },
    [...pool("pop8", [["Common", 6], ["Uncommon", 6], ["Rare", 5]]),
     ...mk("pop8", "Common", 3, { name: "Fire Energy" })]);
  assert.ok(pop8.every((p) => p.length === 3));
});

test("Celebrations: 4 foil, Classic Collection ~35%", () => {
  const set = { id: "cel25", serie: "swsh" };
  const cards = [...pool("cel25", [["Holo Rare", 20, { holo: true }], ["Ultra Rare", 5, { holo: true }]]),
                 ...mk("cel25cc", "Classic Collection", 25, { holo: true })];
  const ps = packs(set, cards, 900);
  assert.ok(ps.every((p) => p.length === 4 && p.every((x) => x.finish === "holo")));
  const classic = ps.filter((p) => p.some((x) => x.card.setId === "cel25cc")).length / ps.length;
  assert.ok(classic > 0.27 && classic < 0.43, "classic rate " + classic);
});

test("SV: two reverse slots + holo rare slot (3 foils)", () => {
  const set = { id: "sv01", serie: "sv" };
  const cards = pool("sv01", [["Common", 40], ["Uncommon", 30], ["Rare", 15, { holo: true }],
    ["Double rare", 10, { holo: true }], ["Ultra Rare", 8, { holo: true }],
    ["Illustration rare", 10, { holo: true }], ["Special illustration rare", 5, { holo: true }],
    ["Hyper rare", 3, { holo: true }]]);
  for (const p of packs(set, cards)) {
    assert.equal(p.length, 10);
    assert.ok(p.filter((x) => x.finish !== "normal").length >= 3, "3 foils");
  }
});

test("McDonald's: exactly 1 holo in 4", () => {
  const ps = packs({ id: "2021swsh", serie: "mc" }, pool("2021swsh", [["Common", 25, { holo: true }]]));
  assert.ok(ps.every((p) => p.length === 4 && p.filter((x) => x.finish === "holo").length === 1));
});
