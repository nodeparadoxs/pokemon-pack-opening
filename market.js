"use strict";
/* Free Market — player-to-player card trading, MapleStory MTS homage.
   FOR SALE / WANTED / AUCTION / MY PAGE / GUIDE tabs over a blue retro
   board. Server (worker/market.js) escrows cards and cash; this client
   flushes the cloud save before every trade and refreshes it after, so
   local state can never overwrite a settled trade. */
const FM = {
  tab: "sale", q: "", setId: "", era: "", sort: "newest",
  rows: [], me: null, mine: null, loading: false, error: "",
  detail: null, busy: false,
  listQ: "", listUid: "", listKind: "sale", listPrice: "",
  wantQ: "", wantResults: [], wantCard: null, wantPrice: "", wantSearching: false,
  bidAmounts: {}, offerAmounts: {},
};
const fmRoot = () => document.getElementById("market-root");
const fmMoney = (n) => "$" + (Number(n) || 0).toFixed(2);
const fmSignedIn = () => !!(window.Cloud && Cloud.user);
function fmTimeLeft(ts) {
  const ms = ts - Date.now();
  if (ms <= 0) return "ended";
  const d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000),
    m = Math.floor(ms % 3600000 / 60000);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${Math.max(1, m)}m`;
}
function fmCardValue(c) {
  const set = typeof findSet === "function" ? findSet(c.setId) : null;
  let v = typeof cardValue === "function" ? cardValue(c.price, c.rarity, set && set.serie) : (c.price || 0);
  // mirror the server's low-rarity ceiling so the suggested band matches
  const r = String(c.rarity || "").toLowerCase();
  if (r === "common" || r === "uncommon") {
    const vint = /^(base|gym|neo|si|lc|ecard)\d*$/.test(c.setId || "");
    let cap = r === "common" ? (vint ? 8 : 3) : (vint ? 12 : 5);
    if (c.firstEdition) cap *= 3;
    v = Math.min(v, cap);
  }
  /* Slabbed copies value at raw × grade multiplier (server parity:
     worker marketCardValue recomputes the grade from uid+cardId). */
  const g = window.PPOGrading && c.grade ? PPOGrading.cleanGrade(c.grade) : null;
  if (g) v = PPOGrading.gradedValue(v, g.overall);
  return Math.round(v * 100) / 100;
}
const fmSlabBadge = (c) => {
  const g = window.PPOGrading && c && c.grade ? PPOGrading.cleanGrade(c.grade) : null;
  return g ? ` <span class="fm-slab" title="RipBooster Grading ${g.overall} ${esc(g.label)}">♛ ${g.overall}${g.pristine ? " PRISTINE" : ""}</span>` : "";
};
async function fmApi(path, opts = {}) {
  const res = await fetch(path, { credentials: "same-origin",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = {};
  try { data = await res.json(); } catch { data = {}; }
  return { ok: res.ok, status: res.status, data };
}
/* Every trade: flush local save up first (server must see your latest
   cards/cash), trade, then pull the server save back down. */
async function fmTrade(path, body, confirmText) {
  if (FM.busy) return null;
  if (confirmText && typeof appConfirm === "function") {
    if (!(await appConfirm(confirmText, "Confirm trade", "Cancel"))) return null;
  }
  FM.busy = true; renderMarket();
  try {
    if (window.Cloud && Cloud.flushSave) {
      const flushed = await Cloud.flushSave();
      if (!flushed) { toast("Cloud save hasn't synced yet — wait a moment and try again."); return null; }
    }
    const r = await fmApi(path, { method: "POST", body: body || {} });
    if (!r.ok) { toast(r.data.error || "Trade failed — try again."); return null; }
    if (window.trackEvent && window.PPOAnalyticsRules) {
      const kind = PPOAnalyticsRules.tradeKindFromPath(path);
      if (kind) trackEvent("market_trade", { kind });
    }
    if (window.Cloud && Cloud.refreshSave) await Cloud.refreshSave();
    return r.data;
  } catch { toast("Network hiccup — check the market before retrying."); return null; }
  finally { FM.busy = false; }
}
async function fmLoad() {
  FM.loading = true; FM.error = "";
  renderMarket();
  try {
    if (FM.tab === "mine") {
      const r = await fmApi("/api/market/mine");
      if (!r.ok) { FM.error = r.data.error || "Couldn't load your market page."; FM.mine = null; }
      else { FM.mine = r.data; FM.me = r.data.me; }
    } else if (FM.tab !== "guide") {
      const qs = new URLSearchParams({ kind: FM.tab, q: FM.q, set: FM.setId, era: FM.era, sort: FM.sort });
      const r = await fmApi("/api/market?" + qs.toString());
      if (!r.ok) { FM.error = r.data.error || "Couldn't load the market."; FM.rows = []; }
      else { FM.rows = r.data.listings || []; FM.me = r.data.me; }
    }
  } catch { FM.error = "Couldn't reach the market — check your connection."; }
  FM.loading = false;
  renderMarket();
  FM.focusTab = false; // keyboard tab switch: focus was restored by fmWire
}
function renderMarket() {
  const root = fmRoot();
  if (!root) return;
  const tabs = [["sale", "FOR SALE"], ["want", "WANTED"], ["auction", "AUCTION"],
    ["mine", "MY PAGE"], ["guide", "GUIDE"]];
  let body = "";
  if (FM.tab === "guide") body = fmGuideHTML();
  else if (FM.tab === "mine") body = fmMineHTML();
  else body = fmBoardHTML();
  root.innerHTML = `<div class="fm-wrap">
    <div class="fm-tabs" role="tablist" aria-label="Free Market sections">
      ${tabs.map(([id, label]) => `<button type="button" role="tab" id="fm-tab-${id}" aria-controls="fm-panel"
        aria-selected="${FM.tab === id}" tabindex="${FM.tab === id ? 0 : -1}"
        class="fm-tab${FM.tab === id ? " active" : ""}" data-fm-tab="${id}">${label}</button>`).join("")}
    </div>
    ${!fmSignedIn() && FM.tab !== "guide" ? `<p class="fm-note">Browsing is public — <button type="button" class="fm-link" id="fm-signin">sign in</button> to buy, sell, bid and post wants. Trades use Adventure cash and cards.</p>` : ""}
    <div role="tabpanel" id="fm-panel" aria-labelledby="fm-tab-${FM.tab}" tabindex="0">${body}</div>
    <div class="fm-statusbar">
      <span class="fm-cash">ADVENTURE CASH <b>${FM.me ? fmMoney(FM.me.balance) : fmSignedIn() ? "…" : "sign in"}</b></span>
      <span class="fm-tax-note">5% market tax · prices 50–250% of value</span>
    </div>
    ${FM.detail ? fmDetailHTML(FM.detail) : ""}
  </div>`;
  fmWire(root);
}
function fmFiltersHTML() {
  const sets = (typeof SETS !== "undefined" ? SETS : []).filter((s) => s.serie !== "tcgp");
  return `<div class="fm-filters">
    <label class="fm-search"><span>Item</span>
      <input type="search" id="fm-q" value="${esc(FM.q)}" placeholder="Search cards…" autocomplete="off" aria-label="Search market cards"></label>
    <select id="fm-era" aria-label="Filter by era">
      <option value="">ALL eras</option>
      ${ERAS.filter(([id]) => id !== "tcgp").map(([id, name]) =>
        `<option value="${id}"${FM.era === id ? " selected" : ""}>${esc(name)}</option>`).join("")}
    </select>
    <select id="fm-set" aria-label="Filter by set">
      <option value="">ALL sets</option>
      ${sets.map((s) => `<option value="${esc(s.id)}"${FM.setId === s.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}
    </select>
    <select id="fm-sort" aria-label="Sort listings">
      ${[["newest", "Newest"], ["ending", "Ending soon"], ["price-asc", "Price ↑"],
         ["price-desc", "Price ↓"], ["deal", "Best deal"]]
        .map(([v, l]) => `<option value="${v}"${FM.sort === v ? " selected" : ""}>${l}</option>`).join("")}
    </select>
  </div>`;
}
function fmRowHTML(r) {
  const c = r.card;
  const thumb = typeof cardFrontHTML === "function"
    ? cardFrontHTML({ ...c }, "low") : "";
  let action = "";
  if (FM.tab === "sale") {
    action = r.mine ? `<span class="fm-yours">YOURS${r.offerCount ? `<br>${r.offerCount} offer${r.offerCount === 1 ? "" : "s"}` : ""}</span>`
      : `<button type="button" class="fm-buy" data-fm-buy="${r.id}" ${FM.busy ? "disabled" : ""}>BUY NOW</button>
         ${r.myOffer != null
           ? `<span class="fm-leading">your offer ${fmMoney(r.myOffer)}</span>`
           : `<button type="button" class="fm-offer-btn" data-fm-offer-open="${r.id}" ${FM.busy ? "disabled" : ""}>MAKE OFFER</button>`}`;
  } else if (FM.tab === "auction") {
    const cur = r.currentBid != null ? r.currentBid : r.price;
    action = r.mine ? `<span class="fm-yours">YOURS</span>` : `
      <span class="fm-bidbox">
        <input type="number" min="0" step="0.01" inputmode="decimal" placeholder="${r.nextBid != null ? r.nextBid.toFixed(2) : ""}"
          value="${esc(FM.bidAmounts[r.id] || "")}" data-fm-bid-input="${r.id}" aria-label="Your bid for ${esc(c.name)}">
        <button type="button" class="fm-buy" data-fm-bid="${r.id}" ${FM.busy ? "disabled" : ""}>BID</button>
      </span>${r.leading ? `<span class="fm-leading">★ leading</span>` : ""}`;
    return `<div class="fm-row" data-fm-row="${r.id}">
      <button type="button" class="fm-item" data-fm-detail="${r.id}">
        <span class="fm-thumb">${thumb}</span>
        <span class="fm-item-text"><b>${esc(c.name)}${fmSlabBadge(c)}</b><small>${esc(r.setName)} · ${esc(c.rarity || "")}${c.firstEdition ? " · 1st Ed" : ""}</small></span>
      </button>
      <span class="fm-seller">${esc(r.seller)}${r.sellerBot ? " 🤖" : ""}</span>
      <span class="fm-price">${fmMoney(cur)}<small>${r.currentBid != null ? "current bid" : "starting bid"} · value ${fmMoney(r.value)}</small></span>
      <span class="fm-ends">${fmTimeLeft(r.expiresAt)}<small>left</small></span>
      <span class="fm-action">${action}</span>
    </div>`;
  } else if (FM.tab === "want") {
    const owned = fmOwnedCopies(r);
    action = r.mine ? `<span class="fm-yours">YOURS</span>`
      : owned.length
        ? `<button type="button" class="fm-buy" data-fm-fulfill="${r.id}" ${FM.busy ? "disabled" : ""}>SELL YOURS</button>`
        : `<span class="fm-none">not owned</span>`;
  }
  return `<div class="fm-row" data-fm-row="${r.id}">
    <button type="button" class="fm-item" data-fm-detail="${r.id}">
      <span class="fm-thumb">${thumb}</span>
      <span class="fm-item-text"><b>${esc(c.name)}${fmSlabBadge(c)}</b><small>${esc(r.setName)} · ${esc(c.rarity || "")}${c.firstEdition ? " · 1st Ed" : ""}${c.finish && c.finish !== "normal" ? " · " + esc(c.finish) : ""}</small></span>
    </button>
    <span class="fm-seller">${esc(r.seller)}${r.sellerBot ? " 🤖" : ""}</span>
    <span class="fm-price">${fmMoney(r.price)}<small>value ${fmMoney(r.value)}</small></span>
    <span class="fm-ends">${fmTimeLeft(r.expiresAt)}<small>left</small></span>
    <span class="fm-action">${action}</span>
  </div>`;
}
function fmOwnedCopies(want) {
  if (typeof adventure === "undefined" || !adventure.cards) return [];
  return adventure.cards.filter((c) => c.id === want.card.id &&
    (c.finish || "normal") === (want.card.finish || "normal") &&
    !!c.firstEdition === !!want.card.firstEdition && !c.grade && // slabs are worth more than a raw want
    !(adventure.favs && adventure.favs[c.id]));
}
function fmBoardHTML() {
  const head = FM.tab === "want"
    ? `<div class="fm-row fm-head"><span>Item Name</span><span>Buyer</span><span>Offer</span><span>Ends</span><span></span></div>`
    : `<div class="fm-row fm-head"><span>Item Name</span><span>Seller</span><span>Price</span><span>Sold Until</span><span></span></div>`;
  let rows;
  if (FM.loading) rows = `<p class="fm-empty">Loading the board…</p>`;
  else if (FM.error) rows = `<p class="fm-empty">${esc(FM.error)}</p>`;
  else if (!FM.rows.length) rows = `<p class="fm-empty">${FM.tab === "want"
    ? "No wanted posts yet. Post one from MY PAGE and escrow your offer."
    : FM.tab === "auction"
    ? "No auctions running. Start one from MY PAGE — 24 hours, escrowed card."
    : "Nothing for sale yet. List a card from MY PAGE and it shows up here."}</p>`;
  else rows = FM.rows.map(fmRowHTML).join("");
  return `${fmFiltersHTML()}<div class="fm-board">${head}${rows}</div>`;
}
function fmDetailHTML(r) {
  const c = r.card;
  const img = typeof cardFrontHTML === "function" ? cardFrontHTML({ ...c }, "high", true) : "";
  const priceLabel = r.kind === "auction"
    ? `Current bid : ${fmMoney(r.currentBid != null ? r.currentBid : r.price)}`
    : r.kind === "want" ? `Offer : ${fmMoney(r.price)}` : `Listing Price : ${fmMoney(r.price)}`;
  return `<div class="fm-tip-backdrop" data-fm-close-detail>
    <div class="fm-tip" role="dialog" aria-label="${esc(c.name)} details">
      <button type="button" class="fm-tip-x" data-fm-close-detail aria-label="Close">×</button>
      <h3>• ${esc(c.name)}${c.firstEdition ? " (1st Edition)" : ""}${fmSlabBadge(c)}</h3>
      <div class="fm-tip-main">
        <div class="fm-tip-img">${img}</div>
        <dl>
          <div><dt>SET</dt><dd>${esc(r.setName)}</dd></div>
          <div><dt>NUMBER</dt><dd>#${esc(c.localId || "?")}</dd></div>
          <div><dt>RARITY</dt><dd>${esc(c.rarity || "—")}</dd></div>
          <div><dt>FINISH</dt><dd>${esc(c.finish || "normal")}</dd></div>
          ${c.grade ? `<div><dt>PPO GRADE</dt><dd>${c.grade.overall} ${esc(c.grade.label || "")} — slabbed value</dd></div>` : ""}
          <div><dt>MARKET VALUE</dt><dd>${fmMoney(r.value)}</dd></div>
          <div><dt>${r.kind === "want" ? "BUYER" : "SELLER"}</dt><dd>${esc(r.seller)}${r.sellerBot ? " 🤖" : ""}</dd></div>
          <div><dt>ENDS IN</dt><dd>${fmTimeLeft(r.expiresAt)}</dd></div>
        </dl>
      </div>
      <p class="fm-tip-price">${priceLabel}</p>
      ${r.kind === "sale" && !r.mine ? (r.myOffer != null
        ? `<p class="fm-hint">Your offer of <b>${fmMoney(r.myOffer)}</b> is escrowed — the seller has 24h to accept. Cancel it from MY PAGE.</p>`
        : `<div class="fm-offer-form">
            <label>Request to buy — your offer (escrowed, 24h for the seller to accept)
              <input type="number" id="fm-offer-amount" min="0" step="0.01" inputmode="decimal"
                value="${esc(FM.offerAmounts[r.id] || "")}" placeholder="${(r.price * 0.9).toFixed(2)}"
                aria-label="Your offer for ${esc(c.name)}"></label>
            <button type="button" class="fm-buy fm-wide" data-fm-offer="${r.id}" ${FM.busy ? "disabled" : ""}>MAKE OFFER</button>
            <p class="fm-hint">Offers run 50–100% of the ask${r.offerCount ? ` · ${r.offerCount} offer${r.offerCount === 1 ? "" : "s"} already in` : ""}. Declined/expired offers refund automatically.</p>
          </div>`) : ""}
      ${r.kind === "sale" && r.mine && r.offerCount
        ? `<p class="fm-hint">${r.offerCount} open offer${r.offerCount === 1 ? "" : "s"} on this listing — accept or decline in MY PAGE.</p>` : ""}
    </div>
  </div>`;
}
function fmMyCards() {
  if (typeof adventure === "undefined" || !adventure.cards) return [];
  const q = FM.listQ.trim().toLowerCase();
  return adventure.cards
    .filter((c) => !q || c.name.toLowerCase().includes(q))
    .map((c) => ({ c, v: fmCardValue(c), locked: !!(adventure.favs && adventure.favs[c.id]),
      grading: Array.isArray(adventure.gradingQueue) && adventure.gradingQueue.some((q) => q && q.uid === c.uid) }))
    .sort((a, b) => b.v - a.v)
    .slice(0, 60);
}
function fmMineHTML() {
  if (!fmSignedIn())
    return `<p class="fm-empty">Sign in to list cards, post wants and see your bids.</p>`;
  if (FM.loading && !FM.mine) return `<p class="fm-empty">Loading your page…</p>`;
  if (FM.error) return `<p class="fm-empty">${esc(FM.error)}</p>`;
  const m = FM.mine || { listings: [], wants: [], bids: [] };
  const cards = fmMyCards();
  const selected = cards.find((x) => x.c.uid === FM.listUid) ||
    (typeof adventure !== "undefined" ? (() => {
      const c = adventure.cards.find((x) => x.uid === FM.listUid);
      return c ? { c, v: fmCardValue(c), locked: !!(adventure.favs && adventure.favs[c.id]) } : null;
    })() : null);
  const band = selected && window.PPOMarket ? PPOMarket.priceBand(selected.v) : null;
  const listForm = `<section class="fm-panel">
    <h3>List a card</h3>
    <input type="search" id="fm-list-q" value="${esc(FM.listQ)}" placeholder="Search your Adventure cards…" autocomplete="off" aria-label="Search your cards">
    <div class="fm-picker">
      ${cards.length ? cards.map(({ c, v, locked, grading }) => `
        <button type="button" class="fm-pick${FM.listUid === c.uid ? " selected" : ""}" data-fm-pick="${esc(c.uid)}" ${locked || grading ? "disabled" : ""}>
          <span class="fm-thumb">${cardFrontHTML({ ...c }, "low")}</span>
          <span class="fm-pick-text"><b>${esc(c.name)}${fmSlabBadge(c)}</b><small>${esc((findSet(c.setId) || {}).name || c.setId)} · ${fmMoney(v)}${locked ? " · 🔒 locked" : grading ? " · 🔍 at grading" : ""}</small></span>
        </button>`).join("")
      : `<p class="fm-empty">No Adventure cards match. Rip some packs first!</p>`}
    </div>
    ${selected ? `<div class="fm-list-form">
      <div class="fm-kind-toggle" role="group" aria-label="Listing type">
        <button type="button" data-fm-kind="sale" class="${FM.listKind === "sale" ? "active" : ""}">FOR SALE · 7 days</button>
        <button type="button" data-fm-kind="auction" class="${FM.listKind === "auction" ? "active" : ""}">AUCTION · 24h</button>
      </div>
      <label>${FM.listKind === "auction" ? "Starting bid" : "Price"} (value ${fmMoney(selected.v)} · allowed ${fmMoney(band.min)}–${fmMoney(band.max)})
        <input type="number" id="fm-list-price" min="0" step="0.01" inputmode="decimal"
          value="${esc(FM.listPrice || selected.v.toFixed(2))}"></label>
      <button type="button" class="fm-buy fm-wide" id="fm-list-go" ${FM.busy ? "disabled" : ""}>
        ${FM.listKind === "auction" ? "START AUCTION" : "LIST FOR SALE"}</button>
      <p class="fm-hint">The card leaves your collection into escrow until it sells, expires or you cancel. 5% tax on sale.</p>
    </div>` : `<p class="fm-hint">Pick a card above to list it.</p>`}
  </section>`;
  const wantForm = `<section class="fm-panel">
    <h3>Post a want</h3>
    <div class="fm-want-search">
      <input type="search" id="fm-want-q" value="${esc(FM.wantQ)}" placeholder="Card name… (e.g. Charizard)" autocomplete="off" aria-label="Search cards to want">
      <button type="button" class="fm-buy" id="fm-want-search" ${FM.wantSearching ? "disabled" : ""}>SEARCH</button>
    </div>
    ${FM.wantSearching ? `<p class="fm-hint">Searching the catalog…</p>` : ""}
    <div class="fm-picker">
      ${FM.wantResults.map((c) => `
        <button type="button" class="fm-pick${FM.wantCard && FM.wantCard.id === c.id ? " selected" : ""}" data-fm-want-pick="${esc(c.id)}">
          <span class="fm-thumb">${cardFrontHTML({ ...c }, "low")}</span>
          <span class="fm-pick-text"><b>${esc(c.name)}</b><small>${esc(c.setName)} · ${esc(c.rarity || "")} · #${esc(c.localId || "")}</small></span>
        </button>`).join("")}
    </div>
    ${FM.wantCard ? `<div class="fm-list-form">
      <label>Your offer (escrowed now, refunded if it expires or you cancel)
        <input type="number" id="fm-want-price" min="0" step="0.01" inputmode="decimal" value="${esc(FM.wantPrice)}" placeholder="0.00"></label>
      <button type="button" class="fm-buy fm-wide" id="fm-want-go" ${FM.busy ? "disabled" : ""}>POST WANT</button>
      <p class="fm-hint">Offers must be 50–250% of market value; the server prices the card when you post.</p>
    </div>` : ""}
  </section>`;
  const myRows = (title, rows, kind) => `<section class="fm-panel"><h3>${title}</h3>
    ${rows.length ? rows.map((r) => `<div class="fm-myrow">
      <span class="fm-thumb">${cardFrontHTML({ ...r.card }, "low")}</span>
      <span class="fm-pick-text"><b>${esc(r.card.name)}</b>
        <small>${kind === "bid"
          ? `your bid ${fmMoney(r.amount)} · current ${fmMoney(r.currentBid != null ? r.currentBid : r.amount)} · ${r.leading ? "★ leading" : "pending"}`
          : `${r.kind === "auction" ? "auction" : kind} · ${fmMoney(r.kind === "auction" && r.currentBid != null ? r.currentBid : r.price)}`} · ${fmTimeLeft(r.expiresAt)} left</small></span>
      ${kind !== "bid" ? `<button type="button" class="fm-cancel" data-fm-cancel-${kind}="${r.id}" ${FM.busy ? "disabled" : ""}>CANCEL</button>` : ""}
    </div>`).join("") : `<p class="fm-empty">Nothing here yet.</p>`}
  </section>`;
  const offerStatus = (o) => ({
    pending: "⏳ Pending", open: "⏳ Pending", accepting: "⏳ Settling",
    refunding: "⏳ Refunding", accepted: "✅ Accepted", declined: "🚫 Declined",
    cancelled: "↩️ Cancelled", expired: "⌛ Expired", void: "↩️ Refunded",
  })[o.status] || o.status;
  const offerRows = (title, rows, received) => `<section class="fm-panel"><h3>${title}</h3>
    ${rows && rows.length ? rows.map((o) => {
      const open = o.status === "open" || o.status === "pending";
      return `<div class="fm-myrow">
      <span class="fm-thumb">${cardFrontHTML({ ...o.card }, "low")}</span>
      <span class="fm-pick-text"><b>${esc(o.card.name)}</b>
        <small>${received ? `${esc(o.buyer)}${o.buyerBot ? " 🤖" : ""} offers` : `you offer ${esc(o.seller)}${o.sellerBot ? " 🤖" : ""}`}
          <b>${fmMoney(o.amount)}</b>${o.ask != null ? ` · ask ${fmMoney(o.ask)}` : ""} · value ${fmMoney(o.value)}
          · ${o.source === "chat" ? "💬 chat request" : "🏷️ market offer"} · <b>${offerStatus(o)}</b>
          ${open ? `· ${fmTimeLeft(o.expiresAt)} left` : ""}</small></span>
      ${open && received
        ? `<button type="button" class="fm-buy" data-fm-offer-accept="${o.id}" ${FM.busy ? "disabled" : ""}>ACCEPT</button>
           <button type="button" class="fm-cancel" data-fm-offer-decline="${o.id}" ${FM.busy ? "disabled" : ""}>DECLINE</button>`
        : open
        ? `<button type="button" class="fm-cancel" data-fm-offer-cancel="${o.id}" ${FM.busy ? "disabled" : ""}>CANCEL</button>`
        : ""}
    </div>`; }).join("") : `<p class="fm-empty">Nothing yet — offers on listings and chat request-to-buys show here.</p>`}
  </section>`;
  return `<div class="fm-mine">${listForm}${wantForm}
    ${offerRows("Offers received", m.offersReceived, true)}
    ${offerRows("Offers sent", m.offersSent, false)}
    ${myRows("My listings", m.listings, "listing")}
    ${myRows("My wants", m.wants, "want")}
    ${myRows("My bids", m.bids, "bid")}
  </div>`;
}
function fmGuideHTML() {
  return `<section class="fm-panel fm-guide">
    <h3>Free Market guide</h3>
    <ul>
      <li><b>FOR SALE</b> — list an Adventure card at your price for 7 days. Buyers pay instantly; the card is escrowed while listed.</li>
      <li><b>REQUEST TO BUY (chat)</b> — big-hit announcements ($50+) and ♛ slab announcements (9.5+ grades) in trainer chat have a Request to buy button: name your price, escrow it, and the owner gets a pop-up to accept or decline within 24 hours. Same escrow/tax/refund rules as market offers.</li>
      <li><b>MAKE OFFER</b> — request to buy a FOR SALE card below its ask (50–100% of the ask). Your cash is escrowed for 24 hours; if the seller accepts you get the card at your offer price, and declined/expired offers refund automatically. Accept or decline offers in MY PAGE.</li>
      <li><b>WANTED</b> — post the card you want and escrow your offer for 7 days. Anyone holding that exact card (same finish/print) can sell it to you on the spot.</li>
      <li><b>AUCTION</b> — 24-hour auctions. Bids are escrowed; outbid cash is refunded automatically. Highest bid at the end wins the card.</li>
      <li><b>MY PAGE</b> — list cards, post wants, cancel open listings/wants (auctions with bids must run out).</li>
      <li><b>Price band:</b> every price, bid and offer must be 50–250% of the card's market value. No gifting value either way.</li>
      <li><b>♛ Graded slabs:</b> PPO-graded cards trade at slabbed value (a 10 is 2.5× raw, 9.5 is 1.8× — premium is real here, player-to-player). The ♛ badge shows the grade; bots pay a premium for 9.5/10 slabs.</li>
      <li><b>Tax:</b> 5% of every completed sale is burned. Sellers receive 95%.</li>
      <li><b>Escrow:</b> listed cards and offered/bid cash leave your Adventure save until the trade settles, expires or is cancelled — so they don't count toward net worth while escrowed.</li>
      <li><b>Expiry:</b> unsold cards and unfilled offers come home automatically.</li>
      <li><b>🤖 Bot trainers</b> keep the shelves stocked — they list cards, buy deals, bid and post wants, and they're marked with a robot. They don't rank on the leaderboard.</li>
      <li>Locked ♥ cards can't be listed until unlocked. Adventure dollars are in-game only.</li>
    </ul>
  </section>`;
}
function fmWire(root) {
  root.querySelectorAll("[data-fm-tab]").forEach((b) => b.addEventListener("click", () => {
    FM.tab = b.dataset.fmTab; FM.detail = null; fmLoad();
  }));
  /* Tablist keyboard nav (automatic activation): arrows/Home/End switch
     tabs; FM.focusTab makes each re-render restore focus to the new tab
     so it isn't dropped to <body> when the board reloads. */
  const tablist = root.querySelector(".fm-tabs");
  if (tablist) tablist.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const tabs = [...tablist.querySelectorAll("[data-fm-tab]")];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0 || !tabs.length) return;
    e.preventDefault();
    const next = e.key === "Home" ? tabs[0]
      : e.key === "End" ? tabs[tabs.length - 1]
      : tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    FM.tab = next.dataset.fmTab; FM.detail = null; FM.focusTab = true; fmLoad();
  });
  if (FM.focusTab) {
    const sel = root.querySelector(`[data-fm-tab="${FM.tab}"]`);
    if (sel) sel.focus();
  }
  const signin = root.querySelector("#fm-signin");
  if (signin) signin.addEventListener("click", () => { if (window.Cloud) Cloud.authForm("register"); });
  const q = root.querySelector("#fm-q");
  if (q) {
    let t = null;
    q.addEventListener("input", () => { FM.q = q.value; clearTimeout(t); t = setTimeout(fmLoad, 350); });
  }
  const era = root.querySelector("#fm-era");
  if (era) era.addEventListener("change", () => { FM.era = era.value; fmLoad(); });
  const set = root.querySelector("#fm-set");
  if (set) set.addEventListener("change", () => { FM.setId = set.value; fmLoad(); });
  const sort = root.querySelector("#fm-sort");
  if (sort) sort.addEventListener("change", () => { FM.sort = sort.value; fmLoad(); });
  root.querySelectorAll("[data-fm-detail]").forEach((b) => b.addEventListener("click", () => {
    FM.detail = FM.rows.find((r) => r.id === b.dataset.fmDetail) || null;
    renderMarket();
  }));
  root.querySelectorAll("[data-fm-close-detail]").forEach((b) => b.addEventListener("click", (e) => {
    if (e.target === b || b.classList.contains("fm-tip-x")) { FM.detail = null; renderMarket(); }
  }));
  root.querySelectorAll("[data-fm-buy]").forEach((b) => b.addEventListener("click", async () => {
    const r = FM.rows.find((x) => x.id === b.dataset.fmBuy);
    if (!r) return;
    if (!fmSignedIn()) { if (window.Cloud) Cloud.authForm("register"); return; }
    const out = await fmTrade(`/api/market/listings/${r.id}/buy`, {},
      `Buy ${r.card.name} from ${r.seller} for ${fmMoney(r.price)}?`);
    if (out) { toast(out.pending ? out.message : `Bought ${r.card.name} for ${fmMoney(r.price)} 🎉`); fmLoad(); }
    else renderMarket();
  }));
  root.querySelectorAll("[data-fm-offer-open]").forEach((b) => b.addEventListener("click", () => {
    if (!fmSignedIn()) { if (window.Cloud) Cloud.authForm("register"); return; }
    FM.detail = FM.rows.find((r) => r.id === b.dataset.fmOfferOpen) || null;
    renderMarket();
    const input = fmRoot().querySelector("#fm-offer-amount");
    if (input) input.focus();
  }));
  const offerAmount = root.querySelector("#fm-offer-amount");
  if (offerAmount && FM.detail) offerAmount.addEventListener("input", () => {
    FM.offerAmounts[FM.detail.id] = offerAmount.value;
  });
  root.querySelectorAll("[data-fm-offer]").forEach((b) => b.addEventListener("click", async () => {
    const r = FM.rows.find((x) => x.id === b.dataset.fmOffer) || FM.detail;
    if (!r) return;
    const amount = Number((root.querySelector("#fm-offer-amount") || {}).value);
    if (!amount) { toast("Enter an offer amount."); return; }
    const out = await fmTrade(`/api/market/listings/${r.id}/offer`, { amount },
      `Offer ${fmMoney(amount)} for ${r.card.name} (ask ${fmMoney(r.price)})? The cash is escrowed for 24h and refunded if ${r.seller} declines or it expires.`);
    if (out) { toast(`Offer sent — ${r.seller} has 24h to accept 🤝`); FM.detail = null; fmLoad(); }
    else renderMarket();
  }));
  root.querySelectorAll("[data-fm-offer-accept]").forEach((b) => b.addEventListener("click", async () => {
    const o = (FM.mine.offersReceived || []).find((x) => x.id === b.dataset.fmOfferAccept);
    if (!o) return;
    const out = await fmTrade(`/api/market/offers/${o.id}/accept`, {},
      `Accept ${o.buyer}'s ${fmMoney(o.amount)} offer for ${o.card.name}? You receive ${fmMoney(o.amount * 0.95)} after 5% tax.`);
    if (out) { toast(out.pending ? out.message : `Sold ${o.card.name} — ${fmMoney(out.received)} landed 🎉`); fmLoad(); }
    else renderMarket();
  }));
  root.querySelectorAll("[data-fm-offer-decline]").forEach((b) => b.addEventListener("click", async () => {
    const out = await fmTrade(`/api/market/offers/${b.dataset.fmOfferDecline}/decline`, {},
      "Decline this offer? The buyer's escrow is refunded.");
    if (out) { toast("Offer declined — escrow refunded."); fmLoad(); } else renderMarket();
  }));
  root.querySelectorAll("[data-fm-offer-cancel]").forEach((b) => b.addEventListener("click", async () => {
    const out = await fmTrade(`/api/market/offers/${b.dataset.fmOfferCancel}/cancel`, {},
      "Cancel your offer? Your escrowed cash comes back.");
    if (out) { toast("Offer cancelled — escrow refunded."); fmLoad(); } else renderMarket();
  }));
  root.querySelectorAll("[data-fm-bid-input]").forEach((i) => i.addEventListener("input", () => {
    FM.bidAmounts[i.dataset.fmBidInput] = i.value;
  }));
  root.querySelectorAll("[data-fm-bid]").forEach((b) => b.addEventListener("click", async () => {
    const r = FM.rows.find((x) => x.id === b.dataset.fmBid);
    if (!r) return;
    if (!fmSignedIn()) { if (window.Cloud) Cloud.authForm("register"); return; }
    const amount = Number(FM.bidAmounts[r.id] || r.nextBid);
    if (!amount) { toast("Enter a bid amount."); return; }
    const out = await fmTrade(`/api/market/listings/${r.id}/bid`, { amount },
      `Bid ${fmMoney(amount)} on ${r.card.name}? The cash is escrowed and refunded if you're outbid.`);
    if (out) { toast(out.leading ? "You're the high bidder ★" : "Bid placed — someone is still ahead."); fmLoad(); }
    else renderMarket();
  }));
  root.querySelectorAll("[data-fm-fulfill]").forEach((b) => b.addEventListener("click", async () => {
    const r = FM.rows.find((x) => x.id === b.dataset.fmFulfill);
    if (!r) return;
    const owned = fmOwnedCopies(r);
    if (!owned.length) { toast("You don't hold that card anymore."); fmLoad(); return; }
    const out = await fmTrade(`/api/market/wants/${r.id}/fulfill`, { uid: owned[0].uid },
      `Sell your ${r.card.name} to ${r.seller} for ${fmMoney(r.price)} (you receive ${fmMoney(r.price * 0.95)} after 5% tax)?`);
    if (out) { toast(out.pending ? out.message : `Sold ${r.card.name} — ${fmMoney(out.received)} landed 🎉`); fmLoad(); }
    else renderMarket();
  }));
  /* MY PAGE wiring */
  const listQ = root.querySelector("#fm-list-q");
  if (listQ) listQ.addEventListener("input", () => {
    FM.listQ = listQ.value;
    const pos = listQ.selectionStart;
    renderMarket();
    const again = fmRoot().querySelector("#fm-list-q");
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  });
  root.querySelectorAll("[data-fm-pick]").forEach((b) => b.addEventListener("click", () => {
    FM.listUid = b.dataset.fmPick; FM.listPrice = ""; renderMarket();
  }));
  root.querySelectorAll("[data-fm-kind]").forEach((b) => b.addEventListener("click", () => {
    FM.listKind = b.dataset.fmKind; renderMarket();
  }));
  const listPrice = root.querySelector("#fm-list-price");
  if (listPrice) listPrice.addEventListener("input", () => { FM.listPrice = listPrice.value; });
  const listGo = root.querySelector("#fm-list-go");
  if (listGo) listGo.addEventListener("click", async () => {
    const price = Number((root.querySelector("#fm-list-price") || {}).value);
    const out = await fmTrade("/api/market/listings",
      { uid: FM.listUid, kind: FM.listKind, price },
      FM.listKind === "auction"
        ? `Start a 24h auction at ${fmMoney(price)}? The card is escrowed; with bids it can't be cancelled.`
        : `List this card for ${fmMoney(price)}? It moves into escrow until it sells, expires or you cancel.`);
    if (out) { toast(FM.listKind === "auction" ? "Auction started 🔨" : "Listed for sale 🏷️"); FM.listUid = ""; FM.listPrice = ""; fmLoad(); }
    else renderMarket();
  });
  const wantQ = root.querySelector("#fm-want-q");
  if (wantQ) wantQ.addEventListener("input", () => { FM.wantQ = wantQ.value; });
  const wantSearch = root.querySelector("#fm-want-search");
  const doWantSearch = async () => {
    const name = FM.wantQ.trim().replace(/["\\]/g, "");
    if (name.length < 2) { toast("Type at least 2 letters of the card name."); return; }
    FM.wantSearching = true; renderMarket();
    try {
      const data = await gql(`{ cards(filters:{name:"${name}"}, pagination:{page:1, itemsPerPage:40}) {
        id name rarity localId image set { id name } } }`);
      FM.wantResults = (data.cards || [])
        .filter((c) => { const s = findSet(c.set && c.set.id); return s && s.serie !== "tcgp"; })
        .slice(0, 24)
        .map((c) => ({ id: c.id, name: c.name, rarity: c.rarity, localId: c.localId,
          image: c.image || null, setId: c.set.id, setName: c.set.name }));
      if (!FM.wantResults.length) toast("No tradable cards match that name.");
    } catch { toast("Card search hiccup — try again."); }
    FM.wantSearching = false; renderMarket();
  };
  if (wantSearch) wantSearch.addEventListener("click", doWantSearch);
  if (wantQ) wantQ.addEventListener("keydown", (e) => { if (e.key === "Enter") doWantSearch(); });
  root.querySelectorAll("[data-fm-want-pick]").forEach((b) => b.addEventListener("click", () => {
    FM.wantCard = FM.wantResults.find((c) => c.id === b.dataset.fmWantPick) || null;
    renderMarket();
  }));
  const wantPrice = root.querySelector("#fm-want-price");
  if (wantPrice) wantPrice.addEventListener("input", () => { FM.wantPrice = wantPrice.value; });
  const wantGo = root.querySelector("#fm-want-go");
  if (wantGo) wantGo.addEventListener("click", async () => {
    const price = Number((root.querySelector("#fm-want-price") || {}).value);
    const out = await fmTrade("/api/market/wants", { cardId: FM.wantCard.id, price },
      `Post a want for ${FM.wantCard.name} at ${fmMoney(price)}? The cash is escrowed now and refunded if nobody fills it in 7 days.`);
    if (out) { toast("Want posted 📌"); FM.wantCard = null; FM.wantPrice = ""; fmLoad(); }
    else renderMarket();
  });
  root.querySelectorAll("[data-fm-cancel-listing]").forEach((b) => b.addEventListener("click", async () => {
    const out = await fmTrade(`/api/market/listings/${b.dataset.fmCancelListing}/cancel`, {},
      "Cancel this listing? The card comes back to your collection.");
    if (out) { toast("Listing cancelled — card returned."); fmLoad(); } else renderMarket();
  }));
  root.querySelectorAll("[data-fm-cancel-want]").forEach((b) => b.addEventListener("click", async () => {
    const out = await fmTrade(`/api/market/wants/${b.dataset.fmCancelWant}/cancel`, {},
      "Cancel this want? Your escrowed offer is refunded.");
    if (out) { toast("Want cancelled — offer refunded."); fmLoad(); } else renderMarket();
  }));
}
function initMarket() { /* view loads on switchView("market") */ }
/* Wishlist deep-link (app.js postWant): land on MY PAGE with the Post-a-want
   form prefilled — card picked, offer seeded at market price (the 50–250%
   band is enforced server-side at post time). fmLoad() only refreshes rows,
   so the prefill survives the tab load; guests see the sign-in prompt with
   the form ready behind it. */
function fmPostWant(entry) {
  if (!entry || !entry.id) return;
  FM.tab = "mine"; FM.detail = null;
  FM.wantQ = entry.name || "";
  FM.wantCard = { id: entry.id, name: entry.name || entry.id, rarity: entry.rarity || "",
    localId: entry.localId || "", image: entry.image || null,
    setId: entry.setId || "", setName: entry.setName || entry.setId || "" };
  FM.wantResults = [FM.wantCard];
  FM.wantPrice = entry.price != null && entry.price > 0 ? Number(entry.price).toFixed(2) : "";
}
function fmEnterMarket() { FM.detail = null; fmLoad(); }

/* ---------- request to buy from a chat big-hit announcement ----------
   Buyer names their price; cash escrows server-side and the owner gets
   the offer pop-up below (plus MY PAGE). */
function fmCloseModal() {
  const old = document.getElementById("fm-offer-modal");
  if (old) old.remove();
}
function fmShowModal(html) {
  fmCloseModal();
  const wrap = document.createElement("div");
  wrap.id = "fm-offer-modal";
  wrap.className = "fm-tip-backdrop";
  wrap.innerHTML = html;
  wrap.addEventListener("click", (e) => { if (e.target === wrap) fmCloseModal(); });
  document.body.append(wrap);
  return wrap;
}
function fmRequestToBuy(m) {
  if (!fmSignedIn()) { if (window.Cloud) Cloud.authForm("register"); return; }
  const meta = m.meta || {};
  const price = Number(meta.price) || 0;
  const wrap = fmShowModal(`<div class="fm-tip" role="dialog" aria-label="Request to buy ${esc(meta.card || "card")}">
    <button type="button" class="fm-tip-x" data-fm-modal-x aria-label="Close">×</button>
    <h3>💰 Request to buy</h3>
    <div class="fm-tip-main">
      ${meta.image ? `<div class="fm-tip-img"><img src="${esc(meta.image)}" alt=""></div>` : ""}
      <dl>
        <div><dt>CARD</dt><dd>${esc(meta.card || "")}${meta.firstEdition ? " (1st Edition)" : ""}</dd></div>
        <div><dt>SET</dt><dd>${esc(meta.set || "")}</dd></div>
        <div><dt>OWNER</dt><dd>${esc(m.user || "")}</dd></div>
        <div><dt>VALUE</dt><dd>${fmMoney(price)}</dd></div>
      </dl>
    </div>
    <div class="fm-offer-form">
      <label>Your price (escrowed now, refunded if declined or it expires in 24h)
        <input type="number" id="fm-chat-offer-amount" min="0" step="0.01" inputmode="decimal"
          value="${price ? price.toFixed(2) : ""}" aria-label="Your offer price"></label>
      <button type="button" class="fm-buy fm-wide" id="fm-chat-offer-go">SEND REQUEST</button>
      <p class="fm-hint">${esc(m.user || "The owner")} gets a pop-up to accept or decline at your price. Offers run 50–250% of market value; 5% tax on a completed sale. Escrow auto-refunds in 24h if declined or expired.</p>
    </div>
  </div>`);
  wrap.querySelector("[data-fm-modal-x]").addEventListener("click", fmCloseModal);
  const input = wrap.querySelector("#fm-chat-offer-amount");
  if (input) { input.focus(); input.select(); }
  wrap.querySelector("#fm-chat-offer-go").addEventListener("click", async () => {
    const amount = Number(input && input.value);
    if (!amount) { toast("Enter your price."); return; }
    const out = await fmTrade("/api/market/chat-offers", { chatId: m.id, amount },
      `Offer ${fmMoney(amount)} to ${m.user} for ${meta.card}? The cash is escrowed for 24h and refunded if they decline or it expires.`);
    if (out) {
      fmCloseModal();
      toast(`Request sent — ${m.user} gets a pop-up to accept or decline 🤝`);
      if (FM.tab === "mine") fmLoad();
    }
  });
}

/* ---------- owner offer pop-up ----------
   Poll pending received offers while signed in; each new one pops a
   modal with Accept / Decline. "Later" snoozes it for this session —
   it stays in MY PAGE either way. */
FM.offerDismissed = new Set();
FM.offerShowing = null;
async function fmPollOffers() {
  if (!fmSignedIn() || FM.offerShowing || document.visibilityState === "hidden") return;
  let data = null;
  try {
    const r = await fmApi("/api/market/offers/pending");
    if (!r.ok) return;
    data = r.data;
  } catch { return; }
  const next = (data.offers || []).find((o) => !FM.offerDismissed.has(o.id));
  if (next) fmShowOfferPopup(next);
}
function fmShowOfferPopup(o) {
  FM.offerShowing = o.id;
  const wrap = fmShowModal(`<div class="fm-tip" role="dialog" aria-label="Offer received for ${esc(o.card.name)}">
    <button type="button" class="fm-tip-x" data-fm-modal-x aria-label="Later">×</button>
    <h3>💰 Offer received!</h3>
    <div class="fm-tip-main">
      <div class="fm-tip-img">${cardFrontHTML({ ...o.card }, "high", true)}</div>
      <dl>
        <div><dt>CARD</dt><dd>${esc(o.card.name)}${o.card.firstEdition ? " (1st Edition)" : ""}</dd></div>
        <div><dt>SET</dt><dd>${esc(o.setName)}</dd></div>
        <div><dt>BUYER</dt><dd>${esc(o.buyer)}${o.buyerBot ? " 🤖" : ""}</dd></div>
        <div><dt>VALUE</dt><dd>${fmMoney(o.value)}</dd></div>
        ${o.ask != null ? `<div><dt>YOUR ASK</dt><dd>${fmMoney(o.ask)}</dd></div>` : ""}
        <div><dt>EXPIRES</dt><dd>${fmTimeLeft(o.expiresAt)} (24h window)</dd></div>
      </dl>
    </div>
    <p class="fm-tip-price">${esc(o.buyer)} offers ${fmMoney(o.amount)} — you receive ${fmMoney(o.amount * 0.95)} after 5% tax</p>
    <div class="fm-offer-form">
      <button type="button" class="fm-buy fm-wide" id="fm-popup-accept">ACCEPT ${fmMoney(o.amount)}</button>
      <button type="button" class="fm-cancel fm-wide" id="fm-popup-decline">DECLINE</button>
      <button type="button" class="fm-offer-btn fm-wide" id="fm-popup-later">LATER — decide in MY PAGE</button>
    </div>
  </div>`);
  const done = () => { FM.offerShowing = null; fmCloseModal(); fmPollOffers(); };
  const later = () => { FM.offerDismissed.add(o.id); done(); };
  wrap.querySelector("[data-fm-modal-x]").addEventListener("click", later);
  wrap.querySelector("#fm-popup-later").addEventListener("click", later);
  wrap.querySelector("#fm-popup-accept").addEventListener("click", async () => {
    const out = await fmTrade(`/api/market/offers/${o.id}/accept`, {},
      `Accept ${o.buyer}'s ${fmMoney(o.amount)} for ${o.card.name}? You receive ${fmMoney(o.amount * 0.95)} after 5% tax.`);
    if (out) toast(out.pending ? out.message : `Sold ${o.card.name} — ${fmMoney(out.received)} landed 🎉`);
    FM.offerDismissed.add(o.id); done(); if (FM.tab === "mine") fmLoad();
  });
  wrap.querySelector("#fm-popup-decline").addEventListener("click", async () => {
    const out = await fmTrade(`/api/market/offers/${o.id}/decline`, {},
      "Decline this offer? The buyer's escrow is refunded.");
    if (out) toast("Offer declined — escrow refunded.");
    FM.offerDismissed.add(o.id); done();
    if (FM.tab === "mine") fmLoad();
  });
}
if (typeof window !== "undefined") {
  setTimeout(fmPollOffers, 4000);
  setInterval(fmPollOffers, 15000);
}
/* Central balance path (app.js renderBalance): local mutations — wheel,
   calendar, quests — repaint the market cash bar in place without a
   full renderMarket() that would wipe search/bid inputs. fmLoad()
   still overwrites FM.me with the server balance after trades. */
function fmSyncBalance(balance) {
  if (!FM.me || typeof balance !== "number" || !Number.isFinite(balance)) return;
  FM.me.balance = balance;
  const el = document.querySelector(".fm-cash b");
  if (el) el.textContent = fmMoney(balance);
}
if (typeof window !== "undefined") { window.renderMarket = renderMarket; window.initMarket = initMarket; window.fmEnterMarket = fmEnterMarket; window.fmSyncBalance = fmSyncBalance; window.fmPostWant = fmPostWant; window.fmRequestToBuy = fmRequestToBuy; window.fmPollOffers = fmPollOffers; }
