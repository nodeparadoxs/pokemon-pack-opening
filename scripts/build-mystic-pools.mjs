/* Build data/mystic-pools.json: the shared priced-card pool for Mystic
   mystery packs (pass 1, 2027-01-02). One pool serves all value tiers.

   Metadata from TCGdex GraphQL (per set, same query shape as app.js);
   prices from TCGdex REST card details, valued with the site's own logic
   (shared/market.js priceFromCardDetail + shared/pricing.js capLowRarity).
   TCG Pocket (digital) sets are excluded — their values are invented
   rarity floors, not markets. Plain modern commons are skipped as pricing
   candidates (bulk, capped at $3 by rarityCeiling anyway); everything else
   is priced. Entries under $0.40 raw are dropped (below the cheapest
   band's floor).

   Usage: node scripts/build-mystic-pools.mjs [--limit N] */
import fs from "node:fs";
import { priceFromCardDetail } from "../shared/market.js";
import { capLowRarity } from "../shared/pricing.js";

const GQL = "https://api.tcgdex.net/v2/graphql";
const REST = "https://api.tcgdex.net/v2/en";
const sets = JSON.parse(fs.readFileSync(new URL("../data/sets.json", import.meta.url), "utf8"));
const limitArg = process.argv.indexOf("--limit");
const LIMIT = limitArg > -1 ? Number(process.argv[limitArg + 1]) : Infinity;

/* Iconic promos TCGdex has no price for; baked estimates already used by
   the live site (VAULT_VALUES in app.js). */
const VALUE_OVERRIDES = {
  "miscp-001": 75, "basep-24": 70, "basep-28": 40,
  "basep-9": 30, "basep-25": 25, "basep-15": 15,
};

async function gql(query) {
  const r = await fetch(GQL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }) });
  const j = await r.json();
  return j.data?.cards || [];
}

const setIds = [];
for (const s of sets) {
  if (s.serie === "tcgp") continue;
  if (s.id === "promovault") setIds.push(...(s.subs || []));
  else setIds.push(s.id);
}
const serieOf = new Map(sets.map((s) => [s.id, s.serie]));
for (const sub of ["miscp", "basep", "np", "dpp", "bwp", "xyp", "smp", "swshp", "svp", "mep"]) serieOf.set(sub, "promo");

console.log("fetching metadata for", setIds.length, "sets…");
const meta = [];
for (const id of setIds) {
  const cards = await gql(`{ cards(filters:{id:"${id}-"}, pagination:{page:1, itemsPerPage:500}) {
    id name rarity image variants { holo normal reverse firstEdition } set { id } } }`);
  for (const c of cards) if (c.set?.id === id) meta.push({ ...c, setId: id, serie: serieOf.get(id) || "" });
}
console.log("cards:", meta.length);

const VINTAGE = new Set(["base", "gym", "neo", "ecard", "lc", "promo"]);
const candidates = meta.filter((c) => {
  const r = String(c.rarity || "").toLowerCase();
  if (VALUE_OVERRIDES[c.id]) return true;
  if (VINTAGE.has(c.serie)) return true;
  if (/shiny|radiant/.test(String(c.name).toLowerCase())) return true;
  return r !== "common"; // modern uncommons and up can fill low bands
}).slice(0, LIMIT);
console.log("pricing candidates:", candidates.length);

const entries = [];
let done = 0, failed = 0;
const CONCURRENCY = 24;
let cursor = 0;
async function worker() {
  while (cursor < candidates.length) {
    const c = candidates[cursor++];
    try {
      const r = await fetch(`${REST}/cards/${encodeURIComponent(c.id)}`);
      if (!r.ok) { failed++; continue; }
      const detail = await r.json();
      const v = c.variants || {};
      const combos = [];
      if (v.normal) combos.push(["normal", false]);
      if (v.holo) combos.push(["holo", false]);
      if (v.reverse) combos.push(["reverse", false]);
      if (v.firstEdition && v.holo) combos.push(["holo", true]);
      if (v.firstEdition && v.normal) combos.push(["normal", true]);
      if (!combos.length) combos.push(["normal", false]);
      for (const [finish, firstEdition] of combos) {
        let value = priceFromCardDetail(detail, finish, firstEdition);
        if (value == null && VALUE_OVERRIDES[c.id] && finish === "normal" && !firstEdition) value = VALUE_OVERRIDES[c.id];
        if (value == null) continue;
        value = capLowRarity(value, c.rarity, c.setId, firstEdition, finish, false);
        if (!(value >= 0.4)) continue;
        entries.push({
          id: c.id, name: c.name, setId: c.setId, serie: c.serie,
          rarity: c.rarity || null, finish, firstEdition,
          value: Math.round(value * 100) / 100, image: c.image || null,
        });
      }
    } catch { failed++; }
    if (++done % 1000 === 0) console.log(done, "/", candidates.length, "entries", entries.length, "failed", failed);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

entries.sort((a, b) => a.value - b.value);
const out = {
  generated: new Date().toISOString(),
  source: "TCGdex GraphQL metadata + REST pricing via shared/market.js priceFromCardDetail, shared/pricing.js capLowRarity",
  cardsConsidered: meta.length, candidatesPriced: candidates.length, failed,
  entries,
};
fs.writeFileSync(new URL("../data/mystic-pools.json", import.meta.url), JSON.stringify(out));
console.log("entries:", entries.length, "failed:", failed);
console.log("value range: $" + entries[0]?.value, "– $" + entries[entries.length - 1]?.value);
console.log("top 10:", entries.slice(-10).map((e) => `${e.name} ${e.id} ${e.finish}${e.firstEdition ? " 1st" : ""} $${e.value}`).join("\n"));
