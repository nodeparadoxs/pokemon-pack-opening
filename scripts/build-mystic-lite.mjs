/* Trim data/mystic-pools.json (2.93MB) to the lite wire format the shop
   lazy-loads. Run after scripts/build-mystic-pools.mjs. */
import fs from "node:fs";
const data = JSON.parse(fs.readFileSync(new URL("../data/mystic-pools.json", import.meta.url), "utf8"));
const rows = data.entries.map((e) => [e.id, e.name, e.setId, e.rarity, e.finish, e.firstEdition ? 1 : 0, e.value, e.image]);
const out = { generated: data.generated, rows };
fs.writeFileSync(new URL("../data/mystic-pools-lite.json", import.meta.url), JSON.stringify(out));
console.log("mystic-pools-lite.json:", rows.length, "rows");
