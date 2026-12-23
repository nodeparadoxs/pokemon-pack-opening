# Pack Economy Audit — 2026-12-14

Method: every set's real card pool (23,165 cards) priced from TCGdex/TCGplayer
(19,418 REST lookups), then 3,000 packs/set simulated with the site's exact
`drawPack` composition. Pocket (priceless, $2) and Promo Vault ($15, 1/day,
already tuned) unchanged.

## What was broken

1. **McDonald's money printer (owner's report, confirmed):** TCGdex lists only
   the holo variant for McDonald's cards, and the site marked all 4 pulls
   holo + let normal finishes inherit holofoil prices. On top of that,
   TCGplayer `marketPrice` for scarce McDonald's holos is a listing blowout
   (2016 Scraggy: market $199.99, mid $89.99, Cardmarket trend €7.82).
   Result: 2016 pack EV $432 at a $4 price, 100% profit rate. 2014/2015/
   2017/2018/2019 all EV $35-121 at $4.
2. **POP Series / Dragon Vault / Southern Islands / 30th:** same class —
   tiny pools of high-value holos at $12-28 (POP4 EV $237, Dragon Vault
   EV $384, 30th EV $178 with placeholder Mew prices in the thousands).
3. **Money pits from missing price data:** TCGdex has NO prices for DP,
   most XY, late EX (ex11-16), most SM. Those packs returned only rarity
   floors (~$2.35-3) while priced $22-62 — 0% profit rate, guaranteed loss.
4. **Vintage underpriced vs card values:** Gym/Neo/e-Card/EX packs had
   EV 2-5x price; Base Set was the reverse (EV $74 at $200).

## Fixes shipped

- **Finish-strict pricing:** normal pulls never inherit holofoil prices.
- **Outlier-robust values:** marketPrice capped vs its own mid price;
  Cardmarket trend caps scarce-listing blowouts (>4x) and fills gaps.
- **McDonald's composition:** 3 normal + 1 holo (real pack structure).
  POP: first card normal.
- **Per-set prices** (148 of 152 changed) targeting EV/price ~1.05-1.35,
  vintage ~1.0, Base Set $150 mountain-top premium (matches ERA/override values in app.js). Unpriced-data eras
  (DP/XY/late EX) drop to $3 bargain packs — honest to what pulls sell for.

## Philosophy change (same day, owner): real-life odds

Owner: "It's still always a net gain... You should mostly always be even
or loss like real life." Prices re-targeted to EV/price ~0.70-0.90
(vintage ~0.65, Base Set $150 mountain premium); the daily wheel is the
income engine. Promo Vault stays $15/1-day as the one generous ritual
(mean ~$23.41 by its own tuning sim; flag: ~$25 would make it ~0.94).

Re-simulation after: EV/price p10 0.64, median 0.79, p90 0.87;
114/153 sets in 0.70-0.90; median profit rate 17.4%; only Promo Vault
above 1.0 ratio after nudging five borderline sets. McDonald's:
2016 $4 EV $3.33 profit 25%, 2021 $15 EV $12.22 profit 20%,
2014/2015/2017 $10, 2022/2023 $1 (no price data, known pits).

## After fix10 (superseded by philosophy change above)

- EV/price ratio: p10 0.86, median 1.16, p90 1.28; 114/153 sets in 1.05-1.35.
- No set above 1.62 ratio (30th, since raised to $110 -> ~1.33).
- McDonald's now $1-10 by year (2021 $10 EV $12.28; 2016 $3 EV $3.29).
- Remaining known pits: 2022/2023 McDonald's (no price data anywhere,
  $1 packs, EV ~$0.40) and late-EX $3 packs (EV $2.35, floor-only).

## Full table (EV/median/profit from post-fix simulation)

| Set | Era | Old | New | EV | Median | Profit% | EV/price |
|---|---|---:|---:|---:|---:|---:|---:|
| Base Set | base | $200 | $100 | $78.25 | $25.87 | 11% | 0.78 |
| Jungle | base | $110 | $45 | $45.45 | $42.21 | 43% | 1.01 |
| Fossil | base | $100 | $35 | $34.82 | $36.45 | 56% | 0.99 |
| Base Set 2 | base | $85 | $35 | $39.94 | $18.69 | 33% | 1.14 |
| Team Rocket | base | $95 | $75 | $79.10 | $58.08 | 20% | 1.05 |
| Gym Heroes | gym | $90 | $115 | $116.25 | $113.14 | 48% | 1.01 |
| Gym Challenge | gym | $100 | $100 | $104.98 | $93.62 | 45% | 1.05 |
| Neo Genesis | neo | $130 | $25 | $19.52 | $16.85 | 20% | 0.78 |
| Neo Discovery | neo | $85 | $40 | $41.89 | $27.13 | 27% | 1.05 |
| Southern Islands | neo | $100 | $115 | $120.76 | $123.42 | 56% | 1.05 |
| Neo Revelation | neo | $95 | $60 | $62.99 | $30.81 | 45% | 1.05 |
| Neo Destiny | neo | $140 | $70 | $77.09 | $49.75 | 21% | 1.10 |
| Legendary Collection | lc | $115 | $95 | $101.14 | $39.28 | 28% | 1.06 |
| Expedition Base Set | ecard | $105 | $175 | $180.25 | $152.88 | 39% | 1.03 |
| Aquapolis | ecard | $135 | $265 | $255.50 | $159.80 | 21% | 0.96 |
| Skyridge | ecard | $175 | $310 | $332.74 | $241.92 | 30% | 1.07 |
| Ruby & Sapphire | ex | $75 | $30 | $34.49 | $27.85 | 46% | 1.15 |
| Sandstorm | ex | $70 | $50 | $62.10 | $46.97 | 45% | 1.24 |
| Dragon | ex | $80 | $55 | $67.61 | $42.39 | 35% | 1.23 |
| Team Magma vs Team Aqua | ex | $70 | $120 | $140.37 | $42.03 | 14% | 1.17 |
| Hidden Legends | ex | $70 | $40 | $48.64 | $44.63 | 55% | 1.22 |
| FireRed & LeafGreen | ex | $70 | $75 | $94.16 | $77.01 | 52% | 1.26 |
| POP Series 1 | pop | $12 | $60 | $72.43 | $33.94 | 18% | 1.21 |
| Team Rocket Returns | ex | $80 | $195 | $227.67 | $119.92 | 21% | 1.17 |
| Deoxys | ex | $62 | $75 | $92.38 | $42.76 | 26% | 1.23 |
| Emerald | ex | $62 | $50 | $58.64 | $37.42 | 32% | 1.17 |
| POP Series 2 | pop | $12 | $60 | $69.07 | $61.24 | 52% | 1.15 |
| Unseen Forces | ex | $75 | $90 | $113.53 | $51.12 | 21% | 1.26 |
| Delta Species | ex | $62 | $3 | $2.35 | $2.35 | 0% | 0.78 |
| Legend Maker | ex | $55 | $3 | $2.35 | $2.35 | 0% | 0.78 |
| POP Series 3 | pop | $12 | $65 | $79.27 | $64.49 | 47% | 1.22 |
| Holon Phantoms | ex | $55 | $3 | $2.35 | $2.35 | 0% | 0.78 |
| POP Series 4 | pop | $12 | $200 | $234.09 | $119.08 | 35% | 1.17 |
| Crystal Guardians | ex | $55 | $3 | $2.35 | $2.35 | 0% | 0.78 |
| Dragon Frontiers | ex | $55 | $3 | $2.35 | $2.35 | 0% | 0.78 |
| Power Keepers | ex | $55 | $3 | $2.35 | $2.35 | 0% | 0.78 |
| POP Series 5 | pop | $12 | $140 | $158.84 | $99.07 | 31% | 1.13 |
| Diamond & Pearl | dp | $50 | $3 | $2.97 | $2.35 | 16% | 0.99 |
| Mysterious Treasures | dp | $40 | $3 | $2.95 | $2.35 | 15% | 0.98 |
| POP Series 6 | pop | $12 | $25 | $28.81 | $24.32 | 48% | 1.15 |
| Secret Wonders | dp | $40 | $3 | $2.96 | $2.35 | 15% | 0.99 |
| Great Encounters | dp | $40 | $3 | $2.98 | $2.35 | 16% | 0.99 |
| POP Series 7 | pop | $12 | $20 | $23.26 | $20.16 | 52% | 1.16 |
| Majestic Dawn | dp | $40 | $3 | $2.96 | $2.35 | 15% | 0.99 |
| Legends Awakened | dp | $40 | $3 | $2.94 | $2.35 | 15% | 0.98 |
| POP Series 8 | pop | $12 | $15 | $19.53 | $19.10 | 53% | 1.30 |
| Stormfront | dp | $40 | $3 | $2.95 | $2.35 | 15% | 0.98 |
| Platinum | pl | $42 | $20 | $27.65 | $19.65 | 49% | 1.38 |
| POP Series 9 | pop | $12 | $20 | $21.72 | $17.07 | 44% | 1.09 |
| Rising Rivals | pl | $42 | $35 | $39.77 | $20.20 | 27% | 1.14 |
| Supreme Victors | pl | $42 | $35 | $43.81 | $20.36 | 24% | 1.25 |
| Arceus | pl | $42 | $45 | $51.05 | $17.53 | 18% | 1.13 |
| HeartGold SoulSilver | hgss | $50 | $55 | $65.90 | $55.68 | 51% | 1.20 |
| Unleashed | hgss | $45 | $20 | $25.69 | $15.22 | 34% | 1.28 |
| Undaunted | hgss | $45 | $45 | $54.11 | $22.25 | 23% | 1.20 |
| Triumphant | hgss | $45 | $16 | $19.84 | $16.33 | 51% | 1.24 |
| Call of Legends | col | $45 | $110 | $133.55 | $123.91 | 54% | 1.21 |
| Black & White | bw | $35 | $10 | $12.64 | $9.58 | 47% | 1.26 |
| McDonald's Collection 2011 | mc | $4 | $2 | $1.43 | $1.37 | 17% | 0.71 |
| Emerging Powers | bw | $28 | $7 | $8.61 | $4.78 | 21% | 1.23 |
| Noble Victories | bw | $28 | $9 | $11.14 | $8.04 | 44% | 1.24 |
| Next Destinies | bw | $28 | $13 | $16.15 | $9.79 | 38% | 1.24 |
| Dark Explorers | bw | $28 | $25 | $30.47 | $24.23 | 47% | 1.22 |
| McDonald's Collection 2012 | mc | $4 | $10 | $10.86 | $11.45 | 66% | 1.09 |
| Dragons Exalted | bw | $28 | $16 | $19.33 | $9.63 | 29% | 1.21 |
| Dragon Vault | bw | $28 | $360 | $384.55 | $378.45 | 100% | 1.07 |
| Boundaries Crossed | bw | $28 | $20 | $24.53 | $15.00 | 40% | 1.23 |
| Plasma Storm | bw | $28 | $30 | $35.69 | $10.68 | 17% | 1.19 |
| Plasma Freeze | bw | $28 | $20 | $26.49 | $16.01 | 40% | 1.32 |
| Plasma Blast | bw | $28 | $17 | $19.77 | $8.06 | 33% | 1.16 |
| Legendary Treasures | bw | $28 | $45 | $54.69 | $31.19 | 35% | 1.22 |
| XY | xy | $22 | $3 | $3.09 | $2.35 | 18% | 1.03 |
| Flashfire | xy | $22 | $3 | $3.41 | $2.35 | 20% | 1.14 |
| McDonald's Collection 2014 | mc | $4 | $7 | $8.32 | $3.46 | 24% | 1.19 |
| Furious Fists | xy | $22 | $3 | $3.38 | $2.35 | 20% | 1.13 |
| Phantom Forces | xy | $22 | $3 | $3.31 | $2.35 | 17% | 1.10 |
| Primal Clash | xy | $22 | $3 | $3.31 | $2.35 | 18% | 1.10 |
| Double Crisis | xy | $22 | $3 | $3.00 | $1.75 | 31% | 1.00 |
| Roaring Skies | xy | $30 | $3 | $3.27 | $2.35 | 19% | 1.09 |
| Ancient Origins | xy | $22 | $3 | $3.45 | $2.35 | 19% | 1.15 |
| BREAKthrough | xy | $22 | $3 | $3.20 | $2.35 | 18% | 1.07 |
| McDonald's Collection 2015 | mc | $4 | $6 | $7.82 | $7.06 | 59% | 1.30 |
| BREAKpoint | xy | $22 | $3 | $3.19 | $2.35 | 19% | 1.06 |
| Generations | xy | $22 | $3 | $2.59 | $1.45 | 29% | 0.86 |
| Fates Collide | xy | $22 | $3 | $3.15 | $2.35 | 18% | 1.05 |
| Steam Siege | xy | $22 | $3 | $3.26 | $2.35 | 18% | 1.09 |
| McDonald's Collection 2016 | mc | $4 | $3 | $3.27 | $2.13 | 41% | 1.09 |
| Evolutions | xy | $25 | $10 | $11.16 | $7.00 | 18% | 1.12 |
| Sun & Moon | sm | $18 | $4 | $4.72 | $2.35 | 31% | 1.18 |
| Guardians Rising | sm | $18 | $4 | $5.07 | $2.35 | 31% | 1.27 |
| McDonald's Collection 2017 | mc | $4 | $6 | $7.63 | $5.58 | 41% | 1.27 |
| Burning Shadows | sm | $18 | $12 | $11.95 | $2.87 | 16% | 1.00 |
| Shining Legends | sm | $12 | $4 | $4.54 | $2.35 | 30% | 1.14 |
| Crimson Invasion | sm | $18 | $4 | $4.82 | $2.35 | 30% | 1.21 |
| Ultra Prism | sm | $15 | $4 | $4.88 | $2.35 | 32% | 1.22 |
| Forbidden Light | sm | $15 | $4 | $5.15 | $2.35 | 33% | 1.29 |
| Celestial Storm | sm | $15 | $4 | $4.72 | $2.35 | 30% | 1.18 |
| Dragon Majesty | sm | $10 | $4 | $4.75 | $2.35 | 31% | 1.19 |
| McDonald's Collection 2018 | mc | $4 | $3 | $3.57 | $2.94 | 44% | 1.19 |
| Lost Thunder | sm | $15 | $4 | $4.78 | $2.35 | 31% | 1.20 |
| Team Up | sm | $14 | $4 | $4.61 | $2.35 | 32% | 1.15 |
| Detective Pikachu | sm | $13 | $3 | $2.49 | $1.30 | 30% | 0.83 |
| Unbroken Bonds | sm | $12 | $4 | $4.70 | $2.35 | 32% | 1.18 |
| Unified Minds | sm | $13 | $4 | $4.72 | $2.35 | 32% | 1.18 |
| Hidden Fates | sm | $15 | $3 | $3.85 | $2.35 | 31% | 1.28 |
| McDonald's Collection 2019 | mc | $4 | $5 | $5.83 | $4.12 | 40% | 1.17 |
| Cosmic Eclipse | sm | $13 | $4 | $4.93 | $2.35 | 31% | 1.23 |
| Sword & Shield | swsh | $14 | $3 | $3.96 | $2.35 | 24% | 1.32 |
| Rebel Clash | swsh | $14 | $3 | $3.93 | $2.09 | 30% | 1.31 |
| Darkness Ablaze | swsh | $14 | $3 | $2.70 | $1.68 | 18% | 0.90 |
| Champion's Path | swsh | $11 | $5 | $6.06 | $6.35 | 57% | 1.21 |
| Vivid Voltage | swsh | $14 | $3 | $3.51 | $1.65 | 20% | 1.17 |
| McDonald's Collection 2021 | mc | $4 | $10 | $12.50 | $10.42 | 55% | 1.25 |
| Shining Fates | swsh | $15 | $3 | $3.81 | $1.47 | 22% | 1.27 |
| Battle Styles | swsh | $12 | $4 | $5.07 | $1.63 | 17% | 1.27 |
| Chilling Reign | swsh | $18 | $4 | $5.59 | $1.58 | 16% | 1.40 |
| Evolving Skies | swsh | $28 | $16 | $16.76 | $1.42 | 8% | 1.05 |
| Celebrations | swsh | $12 | $12 | $14.30 | $6.98 | 21% | 1.19 |
| Fusion Strike | swsh | $12 | $8 | $6.87 | $1.53 | 5% | 0.86 |
| Brilliant Stars | swsh | $10 | $4 | $3.28 | $1.44 | 11% | 0.82 |
| Astral Radiance | swsh | $10 | $3 | $3.49 | $1.62 | 17% | 1.16 |
| Pokémon GO | swsh | $10 | $7 | $7.85 | $3.10 | 31% | 1.12 |
| McDonald's Collection 2022 | mc | $4 | $1 | $0.40 | $0.40 | 0% | 0.40 |
| Lost Origin | swsh | $15 | $4 | $5.62 | $1.59 | 14% | 1.41 |
| Silver Tempest | swsh | $13 | $3 | $3.33 | $1.37 | 18% | 1.11 |
| Crown Zenith | swsh | $14 | $3 | $2.87 | $2.03 | 21% | 0.96 |
| Scarlet & Violet | sv | $6 | $5 | $6.27 | $2.35 | 41% | 1.25 |
| Paldea Evolved | sv | $6 | $6 | $7.71 | $1.48 | 25% | 1.28 |
| McDonald's Collection 2023 | mc | $4 | $1 | $0.34 | $0.34 | 0% | 0.34 |
| Obsidian Flames | sv | $6 | $3 | $3.85 | $1.50 | 18% | 1.28 |
| 151 | sv | $10 | $11 | $13.60 | $2.39 | 22% | 1.24 |
| Paradox Rift | sv | $6 | $4 | $5.13 | $1.39 | 23% | 1.28 |
| Paldean Fates | sv | $7 | $5 | $5.54 | $1.49 | 22% | 1.11 |
| Temporal Forces | sv | $5 | $8 | $10.24 | $2.75 | 36% | 1.28 |
| Twilight Masquerade | sv | $5 | $7 | $8.06 | $2.16 | 18% | 1.15 |
| Shrouded Fable | sv | $5 | $7 | $7.70 | $1.51 | 26% | 1.10 |
| Stellar Crown | sv | $5 | $6 | $7.04 | $1.97 | 26% | 1.17 |
| Surging Sparks | sv | $7 | $5 | $5.70 | $1.59 | 24% | 1.14 |
| McDonald's Collection 2024 | mc | $4 | $1 | $0.93 | $0.65 | 20% | 0.93 |
| Prismatic Evolutions | sv | $12 | $16 | $16.32 | $1.55 | 13% | 1.02 |
| Journey Together | sv | $5 | $6 | $7.06 | $1.74 | 15% | 1.18 |
| Destined Rivals | sv | $8 | $16 | $18.95 | $2.00 | 18% | 1.18 |
| Black Bolt | sv | $5 | $11 | $12.52 | $1.60 | 20% | 1.14 |
| White Flare | sv | $5 | $9 | $12.08 | $1.72 | 31% | 1.34 |
| Mega Evolution | me | $5 | $8 | $9.99 | $1.94 | 23% | 1.25 |
| Phantasmal Flames | me | $6 | $9 | $10.64 | $1.72 | 20% | 1.18 |
| Ascended Heroes | me | $5 | $11 | $14.27 | $1.78 | 10% | 1.30 |
| Perfect Order | me | $5 | $15 | $18.42 | $2.35 | 22% | 1.23 |
| Chaos Rising | me | $5 | $6 | $6.95 | $1.97 | 11% | 1.16 |
| Pitch Black | me | $5 | $6 | $6.65 | $2.30 | 15% | 1.11 |
| 30th Celebration | me | $15 | $110 | $145.86 | $32.84 | 22% | 1.33 |
| Delta Reign | me | $5 | $6 | $8.16 | $1.23 | 12% | 1.36 |


## 2026-12-14 (evening) — Scarlet & Violet / Mega Evolution pull rates

**Problem:** a 20k-pack simulation on Surging Sparks showed Illustration Rare 1 in 9.4,
Ultra Rare 1 in 10.5, Special Illustration Rare 1 in 19.5 and Hyper Rare 1 in 38.5, versus
real-world ~1/13, ~1/15, ~1/87 and ~1/189. Cause: the "holo rare" group was empty for SV
sets (its weight silently dropped out) and every Double-Rare-and-up card was pooled into one
uniform "hit" group, so rarer tiers were drawn in proportion to how many cards the set
printed rather than how often they print.

**Fix:** SV/ME packs now use the real slot layout (4 C, 3 U, 1 reverse holo, 1 "reverse slot"
that upgrades to IR/SIR/HR, 1 rare slot) and roll the rarity first, then a card within it
(`SV_ODDS` in `app.js`). Re-simulated at 20,000 packs: Surging Sparks IR 1 in 13.2, SIR 1 in 80.6,
HR 1 in 202; SV base set SIR 1 in 37, HR 1 in 65. Reverse holo slots in the other modern
eras also drew only commons (the `fallback()` helper returns the first non-empty group); they now draw
C/U/R (50/35/15). Net EV change for non-SV eras is under 6%, so their prices are unchanged.

**Repricing (SV/ME only, 6,000-pack sims on live TCGdex prices, target EV/price 0.72-0.89):**
see the table in the PR description; packs fall from $5-$24 to $3-$10 (30th Celebration $98,
Black Bolt $14). Cheaper packs are intentional: SV hit rarities are now realistically rare, so
the old prices were 2-6x EV.

## 2026-12-14 (night) — play-test fixes: vintage pricing + honest shop

**Play-test reports:** a plain non-holo Jungle Pidgeot priced $37.40; a free Base Set rip gave a
$234 Blastoise; Prismatic Evolutions at $6 returned $1.35 and $1.64; most packs came back far under price.

**Pricing causes / fixes (`priceFromVariants` in `app.js`, shared with the sim):**
- TCGdex keys WOTC prices as `unlimited` / `1st-edition` / `unlimited-holofoil` / `1st-edition-holofoil`.
  The old lookup only knew `normal` / `holofoil`, so vintage non-holos fell through to Cardmarket —
  and the Cardmarket value was taken from the *last* variant row, which can be another print
  (Pidgeot's last row carried the holo Pidgeot's EUR 34.63 → $37.40). Now each pull reads its own
  print + finish row (Pidgeot Unlimited $7.70, 1st Ed $19.19) and Cardmarket is read from the first row only.
- Raw vintage takes the lower of TCGplayer market and mid (Base Set Blastoise $234.04 → $194.83).
- Non-holo copies can't exceed the same card's holofoil price, and Cardmarket's plain trend is capped
  by its holo trend (a $3 McDonald's Pikachu trended at EUR 107).
- Saved games: a one-time background reprice (`repriceStoredCards`, flag `ppo-reprice-v3`) fixes
  stored vintage/promo-era card values.

**Retune:** every set re-simulated (4,000 packs, live TCGdex prices) and priced at average value / 0.85,
written to `data/pack-stats.json` with average, median, % of packs beating the price, and hit odds.
Examples: Base Set $150 → $39 (avg $33, typical $18), Jungle $70 → $32, Gym Heroes $180 → $55,
Prismatic Evolutions $6 → $3 (avg $2.89, typical $1.43), Surging Sparks $4. The median pack is
typically 40–60% of the average in modern sets — the shop and Rip tab now show both numbers instead
of promising "70–90% back".

## 2026-12-14 (late) — leaderboard exploit, thin-market caps, sell rate

- **Card-level prices.** TCGdex now returns many modern/EX/DP/XY/SM prices only at card level
  (variants_detailed has none), so those pulls had been valued at rarity floors. `fetchPrice` (cache key v5)
  and the bots now fall back to `detail.pricing`; the sim re-priced 6,775 cards and every pack was re-tuned.
  DP/XY/SM packs are now $10-45 instead of the old $3-6 "bargain" tier; Delta Species-era EX packs are $60-200.
- **Thin-market ceilings (`shared/pricing.js`).** Common / Uncommon (incl. reverse holo) are capped: $3 / $5, vintage sets
  $8 / $12, 1st Edition x3. Hidden Legends Plusle common $76.55 -> $3.00. Stored prices are capped on every load.
- **Selling pays 88%** of market (SELL_RATE). The leaderboard counts held cards at the same 88%, so selling never changes your score.
- **Packs:** every pack is EV/price <= 0.92 (target 0.85): McDonald's 2022 $1 -> $1.75 (EV $1.42), 2023 $1 -> $1.50 (EV $1.32),
  POP 2 $50 -> $37, Hidden Legends $80 -> $44, Promo Vault EV $42.66 -> $12.56 at $15 (cards capped at $4 / $6 / $25 by slot,
  Ancient Mew 1 in 40) — see `tests/economy.test.mjs`.
- **Leaderboard earnings = net gain** = cash + held card value (at the 88% sell price) - spent... computed as
  rewards + pulled value - spent with plausibility caps, so buying packs can never raise the score.
- **Bots** earn pack by pack (5-minute slots, real pack prices with cents, usually a small loss per pack, occasional hits)
  plus a daily wheel/quest payout; no bot label.

## 2026-12-23 — leaderboard valuation basis aligned to market

- **Decision (Michael): score = balance + held cards at full MARKET value, everywhere.**
  The board previously counted held cards at the 88% sell price while the copy (and the
  client's net worth) said market. Selling still pays 88%, so a sale now dips the score
  by the 12% house cut; binder/summary/collection show market value and sell-all
  proceeds (88%) as separate labelled numbers.
- **One shared implementation:** `shared/valuation.js` (browser + Worker + tests).
  The pulled-value plausibility cap is scaled by 1/0.88 so a legit held collection
  keeps exactly its previous headroom on the new basis. Free Market escrow is
  unchanged: listed cards leave the save and escrowed cash counts as spent, so
  neither counts toward earnings until refund/settlement.
