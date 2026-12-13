# Pokémon Pack Opening

A fan-made booster pack opening simulator. Rip packs from **Base Set (1999) through Mega Evolution** —
166 booster sets, ~21,800 cards, including TCG Pocket, POP, and McDonald's packs — swipe to tear the foil,
flip your cards one by one with the hit saved for last, and build a binder.

**Every visitor gets their own binder**: pulls, duplicates, completion %, collection value, and best pulls
are saved in the visitor's browser via `localStorage`. No account, no backend, no tracking.

## Features

- **Swipe-to-rip pack stage** — a full-foil booster on a dark game stage: full-bleed chase artwork,
  silver crimped seals, the set's real logo, pointer-reactive foil sheen and tilt, and (for Base Set)
  your choice of Charizard, Blastoise, or Venusaur wrapper art, like the 1999 print run. The tear follows
  your finger in any direction (right-to-left and angled swipes included), with a jagged tear edge,
  WebAudio crinkle sounds, haptic ticks (`navigator.vibrate`), and the flap flying off the way you swiped.
  A "RIP IT OPEN" button is there as a fallback.
- **Card-by-card reveal** — era-correct card backs (classic blue English back; silver TCG Pocket back),
  tap/swipe to flip, holo shine, NEW badges for first-time pulls, live TCGplayer market price on each pull,
  and a full-pack summary grid.
- **Bottom booster selector** — horizontally scrolling, each booster shown by its chase-card front,
  with search and era filter.
- **Boosters page** — bigger pack thumbnails for all 166 sets.
- **Best Hits** — the selected set's top 5 chase cards by market price (fronts, prices, owned status),
  plus your own top 5 pulls in the binder.
- **Per-set binder** — owned/missing slots, duplicate counts, completion %, collection value, packs opened,
  best pull, and reset options.

## How pack composition is approximated

Real booster makeup varies by set and print run; this simulator uses era-level approximations:

| Era | Pack | Makeup |
| --- | --- | --- |
| WOTC (Base, Gym, Neo, Legendary Collection) | 11 | 7 commons, 3 uncommons, 1 rare — holo rare about 1 pack in 3. ~3% of packs are 1st Edition packs. Machamp (Base Set 8/102) is excluded; it was starter-deck only. |
| EX → XY | 10 | 5 commons, 3 uncommons, 1 reverse holo, 1 rare/hit slot (weighted toward plain rares). |
| Sun & Moon, Sword & Shield | 10 | 5 commons, 3 uncommons, 1 reverse holo, 1 rare/hit slot. |
| Scarlet & Violet, Mega Evolution | 10 | 4 commons, 3 uncommons, 2 reverse holos, 1 rare/hit slot. |
| TCG Pocket | 5 | 3 one-diamond, 1 two-diamond, 1 weighted top slot (three/four-diamond, star, crown). |
| POP | 2 | 1 common/uncommon, 1 rare (sometimes holo). |
| McDonald's | 4 | 4 cards, last one holo. |
| Celebrations | 4 | 3 main-set holos + a Classic Collection card about half the time. |
| Special sets | varies | Detective Pikachu 4, Dragon Vault 5, Double Crisis 7, Generations 4, Southern Islands 3. |

Subset cards (Trainer Galleries, Shiny Vault, Galarian Gallery, Classic Collection, Radiant Collection,
Unown Collection) are merged into their parent set's pool and binder. Promo-only sets and trainer kits
are excluded. Hit-slot odds are weighted approximations, not official pull rates.

## Data source

Card/set data, scans, and pricing come from **[TCGdex](https://tcgdex.dev)**:

- The booster catalog (`data/sets.json`) is baked at build time from the TCGdex GraphQL API
  (166 sets with logo, release date, era, card count, and chase card).
- Each set's card list is fetched live from TCGdex GraphQL when you select/rip it.
- Prices are TCGplayer market prices via the TCGdex REST API, fetched per pull and cached in the
  browser for 24 hours. TCG Pocket cards are digital and have no market price; a few modern cards
  have no listed price and simply show none. A few McDonald's cards have no scan in any database
  and render as name/number faces.

This is an unofficial fan project. Not affiliated with Nintendo, Creatures Inc., GAME FREAK inc.,
or The Pokémon Company. Pokémon and all card images are trademarks of their respective owners.

## Run locally

Zero build step — it's plain HTML/CSS/JS:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

(Any static server works; opening `index.html` via `file://` won't, because the catalog is fetched.)

## Deploy on Vercel

1. Go to [vercel.com/new](https://vercel.com/new) (or **Add New → Project** in your Vercel dashboard).
2. Import this GitHub repository (`pokemon-pack-opening`).
3. Leave every setting at its default — no framework preset, no build command, no output directory.
4. Click **Deploy**.

Vercel serves the static files as-is. The production URL will be based on the project name,
e.g. `https://pokemon-pack-opening.vercel.app` (exact subdomain depends on availability).
Every future push to `main` redeploys automatically.
