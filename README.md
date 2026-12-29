# RipBooster

A fan-made booster pack opening simulator. Rip packs from **Base Set (1999) through Mega Evolution** —
167 booster sets, ~21,800 cards, including TCG Pocket, POP, and McDonald's packs — swipe to tear the foil,
flip your cards one by one with the hit saved for last, and build a binder.

**Every visitor gets their own binder**: pulls, duplicates, completion %, collection value, and best pulls
are saved in the visitor's browser via `localStorage`. No account, no tracking. The one optional
backend is the leaderboard (a Vercel serverless function + Upstash Redis, see below).

Two ways to play: **Free play** (unlimited rips of every set) and **Adventure mode** (a daily-wheel
economy: spin, buy packs, sell hits, climb to vintage). Plus a **Showcase Binder** — your 32 best
cards on one shareable link — and a **Leaderboard** with a Christmas giveaway for the top verified
Adventure player.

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
- **Boosters page** — bigger pack thumbnails for all 167 sets.
- **Promo Vault** — a fantasy 5-card promo pack (gold/black wrapper, first in the selector, or search
  "promo"): 3 regular promos + 1 holo promo + 1 chase slot drawn from every Black Star promo era
  (Wizards through Mega Evolution, 1,367 cards). The movie-theater **Ancient Mew** is the chase at
  ~1 in 20 packs, with Surfing/Birthday/Flying Pikachu and other WOTC icons in the same slot.
  Adventure price $15, **limit 1 purchase per day** in Adventure (free play unlimited). Odds are
  value-gated (baked price snapshot in `app.js`): early slots cap at $10, the regular modern chase
  caps at $60, and jackpot promos over $100 (Paradise Resort-class) appear only in a ~1.25%
  chase tier — simulated mean pack value ~$23, median ~$12. TCGdex has no prices for vintage promos, so iconic unpriced cards carry a
  "vault estimate" for display/selling; the rest use the rarity floor.
- **Best Hits** — the selected set's top 5 chase cards by market price (fronts, prices, owned status),
  plus your own top 5 pulls in the binder.
- **Per-set binder** — owned/missing slots, duplicate counts, completion %, collection value, packs opened,
  best pull, and reset options.
- **Adventure mode** — separate wallet and collection (in-game dollars only, nothing real can be bought
  or cashed out):
  - **Daily wheel**: one free spin per calendar day. Prizes $25 (34%), $35 (20%), $50 (18%),
    $75 (12%), $100 (7%), $150 (4%), $250 (3%), $500 jackpot (2%).
  - **Trainer progression** (new, `game.js`): XP and levels (Rookie Trainer → Pokémon Master) from packs,
    new cards, holo+ pulls, big hits and selling; level-ups pay a small cash bonus and a Lucky Charm every 5 levels.
  - **Daily quests**: 3 per day (seeded by date, so everyone sees the same board) such as "open 3 packs",
    "rip 2 different sets", "pull a card worth $5+" or "pull an illustration rare or better". Clearing all three
    pays a bonus and a Lucky Charm. Cash rewards are deliberately tiny — the wheel stays the income engine.
  - **Wheel streak**: spin on consecutive days for bonus XP, $10 at 3 days and $25 + a Lucky Charm every 7.
  - **Random encounters**: after some packs a wild Pikachu, Team Rocket ambush, traveling merchant,
    Professor Oak, hidden item or rival battle appears with small risk/reward choices.
  - **Lucky Charms**: arm one on the Rip tab and the pack is rolled twice, keeping the better hit.
  - **Achievements** (30), an **Era passport** (stamp every era you rip), a **pack log** with profit/loss
    per pack, and **drought counters** ("packs since last holo / ultra rare"). All of it lives in the
    `adventure.game` object inside the existing `ppo-adventure-v1` save.
  - **Pack shop**: every pack is priced so the *average* pack returns about 85% of its price
    (`data/pack-stats.json`, rebuilt from 4,000 simulated packs per set — see `ECONOMY_AUDIT.md`).
    Each shop card shows the average and typical (median) pack value and the rarest hit odds; the
    Rip tab shows the full line ("Average pack value $X · typical pack $Y · N% of packs are worth
    more than the price · Odds: …"). The typical pack is well under the average because a few big
    hits carry it — the copy says so. Promo Vault stays the generous once-a-day treat. Packs you
    can't afford are locked with a "need $X more" label.
  - **Vintage pricing**: WOTC cards are priced by print — Unlimited and 1st Edition use their own
    TCGplayer rows, raw vintage uses the lower of market and mid, and 1st Edition only rolls (~3% of
    packs) in sets that had a 1st Edition run (not Base Set 2, Legendary Collection, Southern Islands).
  - **Favorites / locks**: tap ♡ on an Adventure card (or in the Binder) to lock it — locked cards
    never go in Sell duplicates / bulk / everything / sell pulls.
  - **Binder**: shows free-play *and* Adventure pulls (or either), with sort (number, value, rarity,
    name) and filters (owned, missing, holo & up, locked). Tap any card to zoom with a holo tilt.
  - **Selling**: Adventure pulls sell at 100% of TCGplayer market price — individually, duplicates-only,
    bulk (under $5), or everything. Cards with no market listing in the data source sell at a
    rarity-based floor ($0.10 common → $15 secret-tier), labeled "est. floor" in the UI.
  - Stats: balance, net worth, packs opened, spent, sold, best pull, and a broke-state rescue
    pointing at the next daily spin.
  - **Interrupted-pack recovery**: a pack is persisted the moment it is paid for and drawn.
    Closing or reloading mid-rip/mid-reveal resumes the same pack at the same card on next
    load; payment and crediting are idempotent, so a pack is never lost or double-counted.
    Money only moves once the cards are drawn — closing while a pack loads costs nothing.
- **Showcase Binder** — your 32 best cards across free play and Adventure, four binder pages of eight
  with rank, set, and price. **Share** copies (or native-shares) a link that encodes the 32 cards in
  the URL hash; anyone opening it sees that exact binder read-only, without touching their own
  collection.
- **Leaderboard + Christmas giveaway** — Adventure players post their net worth (balance + held cards at market
  value; selling pays 88%, so a sale dips the score by the shop cut) to a top-50 board, with a second board for best single pull. Entries carry a nickname,
  best pull, packs opened, and an optional Showcase link (required for prize eligibility — it's the
  verification artifact); an optional contact for prize delivery is stored server-side only and is
  never returned by the public API. Resubmitting keeps your highest net worth. The Christmas banner
  counts down to standings lock on Dec 25, 11:59pm ET; prize copy/rules live in one config spot
  (`LEADERBOARD_CONFIG` in `app.js`). US winners get prize cards shipped; winners outside the US
  get the equivalent via Cash App. Scores are client-reported, so the API sanity-checks values
  (caps, per-pack plausibility, rate limits) and the prize goes to the top *verified* player.

## How pack composition is approximated

Real booster makeup varies by set and print run; this simulator uses era-level approximations:

| Era | Pack | Makeup |
| --- | --- | --- |
| WOTC (Base, Gym, Neo, Legendary Collection) | 11 | 7 commons, 3 uncommons, 1 rare — holo rare about 1 pack in 3. ~3% of packs are 1st Edition packs. Machamp (Base Set 8/102) is excluded; it was starter-deck only. |
| EX → XY | 10 | 5 commons, 3 uncommons, 1 reverse holo, 1 rare/hit slot (weighted toward plain rares). |
| Sun & Moon, Sword & Shield | 10 | 5 commons, 3 uncommons, 1 reverse holo, 1 rare/hit slot. |
| Scarlet & Violet, Mega Evolution | 10 | 4 commons, 3 uncommons, 1 reverse holo (C/U/R), 1 reverse slot that upgrades to an Illustration Rare (~1 in 13 packs), Special Illustration Rare (~1 in 87) or Hyper Rare (~1 in 189), and 1 rare slot (Double Rare ~1 in 6, Ultra Rare ~1 in 15, ACE SPEC ~1 in 20). Rarity is rolled first, then a card within it. Rates sit in `SV_ODDS` in `app.js`. |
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
  (167 sets with logo, release date, era, card count, and chase card).
- Each set's card list is fetched live from TCGdex GraphQL when you select/rip it.
- Prices are TCGplayer market prices via the TCGdex REST API, fetched per pull and cached in the
  browser for 24 hours. TCG Pocket cards are digital and have no market price; a few modern cards
  have no listed price and simply show none. About 5% of cards (Classic Collection reprints, Trainer/Galarian Galleries, Shiny Vault,
  McDonald's, MEP promos…) have no scan listed in TCGdex; `data/image-fallbacks.json` maps each
  to a verified scan — the real asset under a variant path where one exists, else TCGplayer's
  product CDN, else the same card's original printing — so hits never render blank.

This is an unofficial fan project. Not affiliated with Nintendo, Creatures Inc., GAME FREAK inc.,
or The Pokémon Company. Pokémon and all card images are trademarks of their respective owners.

## Run locally

Zero build step — it's plain HTML/CSS/JS:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

(Any static server works; opening `index.html` via `file://` won't, because the catalog is fetched.)

## Leaderboard storage setup (owner, one time)

The leaderboard API (`api/leaderboard.js`) needs an Upstash Redis database. Until it's connected,
the site shows a friendly "Leaderboard warming up" state and no entries can be posted — nothing
breaks. To switch it on:

1. In the Vercel dashboard, open the **pokemon-pack-opening** project → **Storage** (or
   **Marketplace**) → **Upstash Redis** → create a database (free tier is plenty).
2. **Connect it to the project.** Vercel injects `KV_REST_API_URL` and `KV_REST_API_TOKEN`
   environment variables automatically (the API also accepts `UPSTASH_REDIS_REST_URL` /
   `UPSTASH_REDIS_REST_TOKEN`).
3. **Redeploy** (Deployments → ⋯ → Redeploy, or push any commit) so the function picks up the
   env vars.

That's it — the board starts accepting entries immediately. No secrets are stored in this repo.

## Deploy on Vercel

1. Go to [vercel.com/new](https://vercel.com/new) (or **Add New → Project** in your Vercel dashboard).
2. Import this GitHub repository (`pokemon-pack-opening`).
3. Leave every setting at its default — no framework preset, no build command, no output directory.
4. Click **Deploy**.

Vercel serves the static files as-is, plus `api/leaderboard.js` as a serverless function. The production URL will be based on the project name,
e.g. `https://pokemon-pack-opening.vercel.app` (exact subdomain depends on availability).
Every future push to `main` redeploys automatically.

## Bot trainers (chat + leaderboard)

A Cloudflare Cron Trigger runs the Worker every 5 minutes (`[triggers] crons = ["*/5 * * * *"]` in `wrangler.toml`).
Bot trainers live in the D1 `bots` table, have no login, and only post big-hit and badge announcements to chat.
Registration cannot take a bot username.

Bots also appear on the leaderboard with slowly growing earnings, **unless** `BOTS_ON_LEADERBOARD` is turned off.
The D1 setting wins over the Worker env var. If neither is set, bots are shown.

Drop all bots off the leaderboard (they keep posting to chat):

```sh
npx wrangler d1 execute ppo-db --remote --command "INSERT INTO bot_state (k, v) VALUES ('BOTS_ON_LEADERBOARD', '0') ON CONFLICT(k) DO UPDATE SET v = '0'"
```

Put them back:

```sh
npx wrangler d1 execute ppo-db --remote --command "INSERT INTO bot_state (k, v) VALUES ('BOTS_ON_LEADERBOARD', '1') ON CONFLICT(k) DO UPDATE SET v = '1'"
```

## Daily login calendar

The 7-day login calendar is for registered, signed-in players only. It opens as a popup on their first visit each US Eastern day and stays closed after that (reloads, tab switches and re-syncs included, whether it was claimed or just dismissed). Guests and signed-out visitors never get the popup, the red dot or a "See calendar" button; the sign-in dialog shows a short "register for the daily calendar" note instead. Signed-in players can reopen it any time from "See calendar" in the account panel. A red dot on the account button means today's reward is still unclaimed.

Rewards: Day 1 free wheel spin, Day 2 $100, Day 3 free wheel spin, Day 4 $200, Day 5 Lucky Charm, Day 6 two free wheel spins, Day 7 a free Base Set pack plus $300. After Day 7 it loops to Day 1. Missing a day resets to Day 1. Claimed spins are bonus spins.

Registered players claim through `/api/calendar/claim`, which allows one claim per Eastern day and applies the reward to the cloud save. The `login_calendar` table is in `worker/schema.sql`.

Testing dates: run `wrangler dev` with `CALENDAR_TEST = "1"` in `.dev.vars` (not set on the live Worker, so live ignores test dates). Then open the site with `?test`, and in the console call `PPOLogin.setDate("2027-01-05")`. The server accepts `testDate` on the calendar endpoints only when `CALENDAR_TEST` is `1`.

## Links in chat

Player chat messages can't contain links. `POST /api/chat` rejects them with "Links aren't allowed in chat.", and the browser runs the same check from `shared/filter.js` (`containsLink`) for instant feedback. It catches http/https/www links, bare domains (site.com, x.gg, discord.gg/abc, bit.ly), IP addresses, and obfuscations like "site dot com", "site(.)com", "site . com" and "h t t p". Normal chat such as "lol...ok", "3.5", "Pokemon.", "e.g." and "Mr. Mime" is allowed. Chat messages are rendered with `textContent`, so nothing is turned into a link. Hit and badge announcements are built by the server and aren't checked.

Unit tests: `node --test tests/links.test.mjs tests/economy.test.mjs tests/progress.test.mjs`

## Swipe mode, achievements, host test account (Dec 19, 2026)

- **Mode separation:** the Rip tab is always free play (no prices, wheel banner, Lucky Charm or
  balance gate). Adventure ripping is entered explicitly from the pack shop, the Swipe deck, or
  the Adventure segmented control, and a FREE PLAY / ADVENTURE · PAID pill sits by the set name.
- **Swipe tab:** dating-app deck over the Adventure shop — drag right to rip, left to skip
  (Undo restores), up for Best Hits/set progress; era + price filters; Skip/Hits/Rip buttons.
- **Achievements** sit at the top of the Adventure tab with a progress bar, current/target and %
  for every achievement, plus a set-completion bar per started set. Set progress counts cards
  **ever pulled** (`badges.pulled`), so selling never erases it. Progress math lives in
  `shared/progress.js` (shared by browser, Worker and tests); stats persist in `adventure.game`.
- **Host test account:** username `king` gets free Adventure packs through **2026-12-26 end of
  day ET** and is excluded from leaderboard standings while active. No D1 flag — the username +
  expiry in `shared/progress.js` are the whole mechanism, so deploying the Worker is the only
  live step that activates it. Balance is never topped up, so nothing fake persists after expiry.
  To remove after expiry, delete the `TEST_ACCOUNT` block and its call sites.
- **Sync fixes:** cloud uploads run through an ordered queue (each snapshots the latest state),
  saves land only on the exact revision they were based on (`force` only creates the first
  save), the calendar claim flushes the queue first and applies its reward with a conditional
  write + retry, registration honors the unchecked bring-progress opt-out end-to-end (fresh
  account + cleared browser save; checked moves save and login calendar together), and
  **Delete account** (password re-entry) wipes the account server-side and the local save.

### Opening experience regression check
The optional browser test exercises the sealed-to-reveal transition, touch drag/short-tear reset, card flip/rapid clicks, swipe, skip, and fast-open on mobile and desktop against mocked data. No account or live API is used. Run it from the repository root (Node 24):
```sh
npm install --no-save --no-package-lock playwright
npx playwright install chromium
node scripts/test-opening-browser.cjs
```
If Chromium is already available, set `RIP_CHROMIUM_EXECUTABLE` to its binary path.
