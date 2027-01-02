/* Mystic-style mystery pack shop (pass 2 UI, 2027-01-02 — local build,
   not pushed). Spec: workspace/goals/pok-mon-pack-opening-site/files/
   mystic-pack-shop-spec.md (tight bands, slab pulls, no themes).
   Engine: shared/mystic-packs.js (window.PPOMystic). This file is the
   only UI; it injects its section into the Adventure view and wraps
   three app.js valuation functions so mystery slabs count at slabbed
   value (sell-back 90%, leaderboard/net worth slabbed) while paid
   binder grading keeps the old 88%-of-raw split. app.js itself is
   untouched. */
(function () {
  "use strict";
  const M = window.PPOMystic;
  if (!M) return;

  /* ---- valuation hooks (wrap, never edit app.js) ---- */
  const isMystic = (c) => !!(c && c.mystic && Number(c.mystic.slabValue) > 0);
  const _rawCardValue = rawCardValue;
  rawCardValue = function (c) { return isMystic(c) ? c.mystic.slabValue : _rawCardValue(c); };
  const _sellPayout = sellPayout;
  sellPayout = function (c) { return isMystic(c) ? M.mysticSellBack(c.mystic.slabValue) : _sellPayout(c); };
  const _cardSell = cardSell;
  cardSell = function (c) { return isMystic(c) ? c.mystic.slabValue : _cardSell(c); };
  const _sellAll = adventureSellAllValue;
  adventureSellAllValue = function () {
    return Math.round(adventure.cards.reduce((a, c) => a + sellPayout(c), 0) * 100) / 100;
  };
  const _slabHTML = slabHTML;
  slabHTML = function (c, opts) {
    if (!isMystic(c)) return _slabHTML(c, opts);
    return mysticSlabHTML(c, opts && opts.mini);
  };
  const _gradeBtnHTML = gradeBtnHTML;
  gradeBtnHTML = function (c) {
    if (!isMystic(c)) return _gradeBtnHTML(c);
    return `<span class="grade-btn slabbed" title="Mystery pack slab — already graded">♛ ${esc(c.mystic.grade)} · ${money(c.mystic.slabValue)}</span>`;
  };

  function mysticSlabHTML(c, mini) {
    const g = c.mystic.grade;
    const set = typeof findSet === "function" ? findSet(c.setId) : null;
    return `<div class="slab mystic-slab psa-style-slab${g === "PRISTINE" ? " pristine" : ""}${mini ? " mini" : ""}" title="PSA-style simulated grade ${esc(g)} — mystery pack pull; not PSA certified">
      <div class="slab-label psa-style-label${g === "PRISTINE" ? " pristine" : ""}">
        <div class="slab-brand"><span class="slab-mark" aria-hidden="true">♛</span><span>RB<br>PSA-STYLE</span></div>
        <div class="slab-meta"><b>${esc((set ? set.name : c.setId || "").toUpperCase())}</b>
        <span>${esc((c.name || "").toUpperCase())}${c.firstEdition ? " · 1ST ED" : ""}</span>
        <span class="slab-subs">MYSTERY PACK · ${esc(c.mystic.band || "")}</span></div>
        <div class="slab-grade"><b>${esc(g)}</b><span>${g === "PRISTINE" ? "PRISTINE" : g === "10" ? "GEM MINT" : g === "9.5" ? "GEM MINT+" : g === "9" ? "MINT" : "NM-MT"}</span></div>
        <span class="psa-disclaimer">SIMULATED · NOT PSA CERTIFIED</span>
      </div>
      <div class="slab-card">${cardFrontHTML(c, "low")}</div></div>`;
  }

  /* ---- state ---- */
  let style = "normal";
  let pool = null, poolPromise = null;
  let ripping = false;

  function loadPool() {
    if (pool) return Promise.resolve(pool);
    if (!poolPromise) {
      poolPromise = fetch("data/mystic-pools-lite.json")
        .then((r) => { if (!r.ok) throw new Error("pool " + r.status); return r.json(); })
        .then((d) => { pool = M.preparePool(M.decodeLitePool(d.rows)); return pool; })
        .catch((e) => { poolPromise = null; throw e; });
    }
    return poolPromise;
  }

  /* ---- shop section ---- */
  function tileHTML(p) {
    const ev = M.tierEV(p, style);
    const floor = M.packFloor(p, style);
    const ceil = M.packCeiling(p, style, pool);
    const afford = canAfford(p.price);
    return `<article class="ms-tile${p.id === "god" ? " god" : ""}" data-pack="${p.id}">
      <h4>${esc(p.name)}</h4>
      <div class="ms-price">${kingTest() ? "FREE" : money0(p.price)}</div>
      <p class="ms-facts">Floor <b>${money0(floor)}</b> · chase up to <b>${money0(ceil)}</b><br>
      Avg value <b>${ev != null ? ev.toFixed(1) + "%" : "—"}</b> · sell-back <b>90%</b></p>
      <div class="ms-tile-btns">
        <button type="button" class="btn ms-rip" data-ms-rip="${p.id}" ${afford ? "" : "disabled"}>
          ${afford ? "Rip · " + money0(p.price) : "Need " + money0(p.price - adventure.balance) + " more"}</button>
        <button type="button" class="btn secondary ms-odds" data-ms-odds="${p.id}">Odds</button>
      </div></article>`;
  }

  function renderTiles() {
    const grid = document.getElementById("ms-grid");
    if (!grid) return;
    grid.innerHTML = M.MYSTIC_PACKS.map(tileHTML).join("");
    grid.querySelectorAll("[data-ms-rip]").forEach((b) =>
      b.addEventListener("click", () => rip(b.dataset.msRip)));
    grid.querySelectorAll("[data-ms-odds]").forEach((b) =>
      b.addEventListener("click", () => openOdds(b.dataset.msOdds)));
  }

  function inject() {
    const adv = document.getElementById("view-adventure");
    const shopPanel = document.getElementById("adv-shop-panel");
    if (!adv || document.getElementById("ms-panel")) return;
    const sec = document.createElement("section");
    sec.className = "panel ms-panel";
    sec.id = "ms-panel";
    sec.setAttribute("aria-label", "Mystery pack shop");
    sec.innerHTML = `
      <div class="section-head ms-head">
        <h3>♛ Mystery packs</h3>
        <span class="ms-bal">Balance <b data-balance-live>${esc(balanceLabel())}</b></span>
      </div>
      <p class="ms-sub">One graded slab per pack. Tight bands, published odds — most rips land near the price, the chase is real. Sell back instantly at <b>90%</b> of slab value, or keep it. No real money, ever.</p>
      <div class="segmented ms-style" role="group" aria-label="Pack style">
        <button type="button" class="seg active" data-ms-style="normal" aria-pressed="true">Normal · floor 65%</button>
        <button type="button" class="seg" data-ms-style="high" aria-pressed="false">High volatility · bigger chase</button>
      </div>
      <div class="ms-grid" id="ms-grid"></div>
      <div class="ms-feed-wrap">
        <h4 class="ms-feed-title">All rips</h4>
        <ul class="ms-feed" id="ms-feed" aria-live="polite"><li class="ms-feed-empty">Loading recent rips…</li></ul>
      </div>`;
    if (shopPanel) adv.insertBefore(sec, shopPanel); else adv.appendChild(sec);
    sec.querySelectorAll("[data-ms-style]").forEach((b) =>
      b.addEventListener("click", () => {
        style = b.dataset.msStyle;
        sec.querySelectorAll("[data-ms-style]").forEach((x) => {
          x.classList.toggle("active", x === b);
          x.setAttribute("aria-pressed", x === b ? "true" : "false");
        });
        renderTiles();
      }));
    renderTiles();
    loadFeed();
    /* Warm the pool when the shop first scrolls into view, not on load. */
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => {
        if (es.some((e) => e.isIntersecting)) { io.disconnect(); loadPool().then(renderTiles).catch(() => {}); }
      }, { rootMargin: "400px" });
      io.observe(sec);
    }
  }

  /* ---- odds sheet ---- */
  function modal(html, label) {
    const old = document.getElementById("ms-modal");
    if (old) old.remove();
    const m = document.createElement("div");
    m.id = "ms-modal"; m.className = "lc-modal ms-modal";
    m.innerHTML = `<div class="lc-card ms-card" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</div>`;
    m.addEventListener("click", (e) => { if (e.target === m) m.remove(); });
    document.body.appendChild(m);
    return m;
  }

  async function openOdds(packId) {
    const p = M.MYSTIC_PACKS.find((x) => x.id === packId);
    if (!p) return;
    const ev = M.tierEV(p, style);
    const rows = M.MYSTIC_BANDS[style].bands.map((b) => `<tr>
      <td>${esc(b.name)}</td><td>${(b.chance * 100).toFixed(b.chance < 0.01 ? 2 : 1)}%</td>
      <td>${money0(b.lo * p.price)} – ${money0(b.hi * p.price)}</td></tr>`).join("");
    const m = modal(`
      <div class="ms-sheet-head"><h3>${esc(p.name)} · ${money0(p.price)}</h3>
      <button type="button" class="btn secondary small" data-ms-close>Close</button></div>
      <p class="ms-facts">Style <b>${style === "high" ? "High volatility" : "Normal"}</b> ·
      average value <b>${ev != null ? ev.toFixed(1) + "%" : "—"} (${ev != null ? money0(p.price * ev / 100) : "—"})</b> ·
      floor <b>${money0(M.packFloor(p, style))}</b> · sell-back <b>90%</b> of slab value</p>
      <table class="ms-odds-table"><thead><tr><th>Band</th><th>Chance</th><th>Slab value</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p class="ms-sub">Every pull is an RB Grading slab (8 / 9 / 9.5 / 10 / PRISTINE). Band % is the real probability; values are real market prices × grade.</p>
      <h4 class="ms-feed-title">Chase cards in this pack</h4>
      <div class="ms-chase" id="ms-chase"><span class="ms-sub">Loading pool…</span></div>
      <button type="button" class="btn ms-rip-big" data-ms-rip2="${p.id}" ${canAfford(p.price) ? "" : "disabled"}>
        Rip ${esc(p.name)} · ${kingTest() ? "FREE" : money0(p.price)}</button>`, p.name + " odds");
    m.querySelector("[data-ms-close]").addEventListener("click", () => m.remove());
    const ripBtn = m.querySelector("[data-ms-rip2]");
    if (ripBtn) ripBtn.addEventListener("click", () => { m.remove(); rip(p.id); });
    try {
      const pl = await loadPool();
      const chase = M.chaseCards(pl, p, style, 4);
      const el = document.getElementById("ms-chase");
      if (el) el.innerHTML = chase.length ? chase.map((c) => `
        <figure class="ms-chase-card">${cardFrontHTML(c, "low")}
        <figcaption><b>${esc(c.name)}</b><span>RB 10 · ${money0(c.slabValue)}</span></figcaption></figure>`).join("")
        : `<span class="ms-sub">Chase pool unavailable.</span>`;
    } catch {
      const el = document.getElementById("ms-chase");
      if (el) el.innerHTML = `<span class="ms-sub">Couldn't load the card pool — check your connection.</span>`;
    }
  }

  /* ---- rip flow ---- */
  async function rip(packId) {
    if (ripping) return;
    const p = M.MYSTIC_PACKS.find((x) => x.id === packId);
    if (!p) return;
    if (!canAfford(p.price)) { toast(`Need ${money(p.price - adventure.balance)} more for the ${p.name}.`); return; }
    ripping = true;
    try {
      const pl = await loadPool();
      if (!canAfford(p.price)) { toast("Balance changed — not enough for that pack."); return; }
      const d = M.drawMysticPack(p, style, pl);
      const uid = "ms" + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
      const localId = String(d.card.id).split("-").slice(1).join("-") || "";
      const held = {
        uid, id: d.card.id, setId: d.card.setId, name: d.card.name,
        image: d.card.image, localId, rarity: d.card.rarity,
        price: d.rawValue, finish: d.card.finish, firstEdition: !!d.card.firstEdition,
        ts: Date.now(),
        mystic: { pack: p.id, packName: p.name, style, band: d.band, grade: d.grade,
          mult: d.gradeMult, slabValue: d.slabValue, paid: kingTest() ? 0 : p.price },
      };
      /* Credit first, reveal second: closing mid-reveal never loses the
         pull — it is already in the Adventure collection. */
      if (!kingTest()) {
        adventure.balance = Math.round((adventure.balance - p.price) * 100) / 100;
        adventure.totalSpent = Math.round(((Number(adventure.totalSpent) || 0) + p.price) * 100) / 100;
      }
      adventure.packsOpened = (Number(adventure.packsOpened) || 0) + 1;
      adventure.cards.push(held);
      if (!adventure.bestPull || d.slabValue > adventure.bestPull.price) {
        adventure.bestPull = { name: d.card.name, price: d.slabValue, setId: d.card.setId };
      }
      saveAdventure();
      if (window.Cloud && Cloud.uploadSave) Cloud.uploadSave(true).catch(() => {});
      if (window.trackEvent) trackEvent("mystic_rip", { pack: p.id, style, band: d.band });
      postRip(held, d);
      reveal(held, d, p);
      renderTiles();
    } catch (e) {
      toast("Couldn't load the card pool — check your connection and try again.");
    } finally { ripping = false; }
  }

  function reveal(held, d, p) {
    const sell = M.mysticSellBack(d.slabValue);
    const m = modal(`
      <p class="ms-reveal-pack">${esc(p.name)} · ${money0(p.price)} · ${esc(d.band)}</p>
      <div class="ms-reveal-stage" id="ms-stage">
        <div class="ms-flip" id="ms-flip">
          <div class="ms-flip-inner">
            <div class="ms-flip-back" aria-hidden="true"><span>♛</span></div>
            <div class="ms-flip-front">${cardFrontHTML(held, "high")}</div>
          </div>
        </div>
        <p class="ms-reveal-name" id="ms-rname" hidden><b>${esc(held.name)}</b> · raw ${money(d.rawValue)}</p>
        <div class="ms-slab-slot" id="ms-slab-slot" hidden>${mysticSlabHTML(held, false)}</div>
        <p class="ms-reveal-value" id="ms-rvalue" hidden>${money(d.slabValue)}</p>
      </div>
      <div class="ms-reveal-btns">
        <button type="button" class="btn ms-rip-big" id="ms-next">Flip the card</button>
        <button type="button" class="btn secondary" id="ms-keep" hidden>Keep in binder</button>
        <button type="button" class="btn" id="ms-sell" hidden>Sell back · ${money(sell)}</button>
      </div>`, "Mystery pack reveal");
    let stage = 0;
    const next = m.querySelector("#ms-next");
    next.addEventListener("click", () => {
      stage += 1;
      if (stage === 1) {
        m.querySelector("#ms-flip").classList.add("flipped");
        m.querySelector("#ms-rname").hidden = false;
        next.textContent = "Reveal the grade ♛";
        if (typeof crinkle === "function") crinkle(0.5, 0.12);
      } else if (stage === 2) {
        m.querySelector("#ms-flip").hidden = true;
        const slot = m.querySelector("#ms-slab-slot");
        slot.hidden = false; slot.classList.add("stamp");
        m.querySelector("#ms-rvalue").hidden = false;
        next.hidden = true;
        m.querySelector("#ms-keep").hidden = false;
        m.querySelector("#ms-sell").hidden = false;
        if (typeof buzz === "function") buzz(d.band === "Stock" ? 10 : 40);
      }
    });
    m.querySelector("#ms-keep").addEventListener("click", () => {
      m.remove(); toast(`${held.name} RB ${held.mystic.grade} kept — ${money(d.slabValue)} in your collection.`);
      if (typeof renderAdventure === "function") renderAdventure(false);
    });
    m.querySelector("#ms-sell").addEventListener("click", () => {
      const i = adventure.cards.findIndex((c) => c.uid === held.uid);
      if (i >= 0) {
        adventure.cards.splice(i, 1);
        adventure.balance = Math.round((adventure.balance + sell) * 100) / 100;
        adventure.totalSold = Math.round(((Number(adventure.totalSold) || 0) + sell) * 100) / 100;
        saveAdventure();
        if (window.Cloud && Cloud.uploadSave) Cloud.uploadSave(true).catch(() => {});
      }
      m.remove();
      toast(`Sold back for ${money(sell)} (90% of ${money(d.slabValue)}).`);
      renderTiles();
      if (typeof renderAdventure === "function") renderAdventure(false);
    });
  }

  /* ---- all-rips feed (degrades gracefully pre-deploy) ---- */
  const LS_FEED = "ppo-mystic-rips-local";
  function localRips() {
    try { return JSON.parse(localStorage.getItem(LS_FEED) || "[]"); } catch { return []; }
  }
  function feedRow(r) {
    return `<li class="ms-feed-row band-${esc(String(r.band || "").toLowerCase().replace(/\s+/g, "-"))}">
      <span class="ms-feed-who">${esc(r.player || "A trainer")}</span>
      <span class="ms-feed-what">${esc(r.cardName || "")} <b>RB ${esc(r.grade || "")}</b></span>
      <span class="ms-feed-val">${money(r.slabValue)}</span>
      <span class="ms-feed-pack">${esc(r.packName || "")} · ${esc(r.band || "")}</span></li>`;
  }
  function renderFeed(rows, note) {
    const el = document.getElementById("ms-feed");
    if (!el) return;
    el.innerHTML = (rows.length ? rows.map(feedRow).join("")
      : `<li class="ms-feed-empty">No rips yet — be the first.</li>`)
      + (note ? `<li class="ms-feed-empty">${esc(note)}</li>` : "");
  }
  async function loadFeed() {
    try {
      const r = await fetch("/api/mystic-rips?limit=20");
      if (!r.ok) throw new Error("feed " + r.status);
      const d = await r.json();
      renderFeed(Array.isArray(d.rips) ? d.rips : []);
    } catch {
      renderFeed(localRips(), "Live feed not available yet — showing your rips on this device.");
    }
  }
  function postRip(held, d) {
    const rec = { player: (window.Cloud && Cloud.user && Cloud.user.username) || "You",
      pack: held.mystic.pack, packName: held.mystic.packName, style: held.mystic.style,
      band: d.band, grade: d.grade, cardId: held.id, cardName: held.name,
      slabValue: d.slabValue, ts: Date.now() };
    try {
      const rows = [rec, ...localRips()].slice(0, 20);
      localStorage.setItem(LS_FEED, JSON.stringify(rows));
    } catch { /* ignore */ }
    fetch("/api/mystic-rips", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(rec) })
      .then((r) => { if (r.ok) loadFeed(); })
      .catch(() => { /* pre-deploy: local feed already updated */ });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", inject);
  else inject();
})();
