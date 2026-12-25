"use strict";
/* Rip Battle — 1v1 free-pack battles over a share link.
   Creator picks 1/2/3 packs, same booster for both or each their own;
   highest total value wins. Packs draw with the exact free-play odds and
   pricing (drawPack + pricePulls + cardValue from app.js), cost nothing,
   and never touch Adventure balance, binder, collection or leaderboard.
   Packs rip one at a time, cards flipping in order; revealed cards show to
   both players live (good hits announce in battle chat as they flip) while
   totals stay sealed until both players submit.
   Async by design: open whenever within 7 days, then watch the replay. */

const LS_BATTLE_TOKENS = "ppo-battle-tokens-v1";
const LS_BATTLE_NAME = "ppo-battle-name-v1";
const B = {
  id: null, data: null, error: null, busy: false,
  messages: [], lastMsg: 0, poll: 0, sig: "",
  create: { packCount: 3, mode: "same", setId: null },
  replay: { who: "opponent", idx: 0, playing: false, timer: 0 },
  pileOpen: {},      // side ("top"/"bottom") -> bulk pile expanded
  justKeys: null,    // ["pack:idx", ...] flipped this render, for land-on-pad animation
  oppSeen: null,     // opponent revealed-card count last render (live land animation)
};

const battleTokens = () => loadJSON(LS_BATTLE_TOKENS, {});
function saveBattleToken(id, token, role, name, meta = {}) {
  const all = battleTokens();
  all[id] = { token, role, name, at: Date.now(), ...meta };
  try { localStorage.setItem(LS_BATTLE_TOKENS, JSON.stringify(all)); } catch { /* ignore */ }
}
const battleToken = (id) => (battleTokens()[id] || {}).token || null;
function myBattleName() {
  try { if (window.Cloud && Cloud.user && Cloud.user.username) return Cloud.user.username; } catch { /* guest */ }
  try { return localStorage.getItem(LS_BATTLE_NAME) || ""; } catch { return ""; }
}
function rememberBattleName(name) {
  try { localStorage.setItem(LS_BATTLE_NAME, name); } catch { /* ignore */ }
}
const battleLink = (id) => location.origin + location.pathname + "?battle=" + id;
const battleSetName = (setId) => { const s = findSet(setId); return s ? s.name : setId; };

async function battleApi(path, opts = {}) {
  const headers = { "Content-Type": "application/json" };
  const tok = B.id && battleToken(B.id);
  if (tok) headers["X-Battle-Token"] = tok;
  const res = await fetch(path, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ("Request failed (" + res.status + ")"));
  return data;
}

/* ---------- booster picker (search + select over the full catalog) ---------- */
function battleSetOptions(selectedId, filter = "") {
  const q = filter.trim().toLowerCase();
  return [...SETS].reverse()
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    .map((s) => `<option value="${esc(s.id)}"${s.id === selectedId ? " selected" : ""}>${esc(s.name)} (${esc((s.release || "").slice(0, 4))})</option>`)
    .join("");
}
function battlePickerHTML(prefix, selectedId, label) {
  return `<label class="battle-field"><span>${esc(label)}</span>
    <input type="search" id="${prefix}-search" autocomplete="off" placeholder="Search boosters…" aria-label="Search boosters">
    <select id="${prefix}-set" aria-label="${esc(label)}">${battleSetOptions(selectedId)}</select></label>`;
}
function wireBattlePicker(prefix) {
  const search = $("#" + prefix + "-search"), sel = $("#" + prefix + "-set");
  if (!search || !sel) return;
  search.addEventListener("input", () => {
    const cur = sel.value;
    sel.innerHTML = battleSetOptions(cur, search.value);
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  });
}
const battlePickerValue = (prefix) => { const s = $("#" + prefix + "-set"); return s ? s.value : null; };

/* ---------- create ---------- */
function renderBattleCreate(root) {
  const recent = Object.entries(battleTokens()).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 6);
  if (!B.create.setId) B.create.setId = (currentSet && currentSet.id) || "base1";
  root.innerHTML = `
  <div class="battle-layout">
    <section class="panel battle-card">
      <div class="bp-hero"><span>⚔️ Rip Battle</span><small>good cards on the pad · bulk in the pile</small></div>
      <h3>Create a battle</h3>
      <p class="hint">Free boosters, highest total value wins. Send the link to a friend —
      you can open at different times — or hit <b>🎲 Vs Random</b> for an instant match
      against a bot. Cards are shown as they are revealed; totals stay sealed until both
      sides are done. Battles cost nothing and pay nothing.</p>
      <label class="battle-field"><span>Your name</span>
        <input id="battle-name" maxlength="20" autocomplete="off" placeholder="Your name" value="${esc(myBattleName())}"></label>
      <div class="battle-field"><span>Packs each (decks)</span>
        <div class="battle-pills" role="group" aria-label="Packs each">
          ${[1, 2, 3].map((n) => `<button type="button" class="battle-pill${B.create.packCount === n ? " on" : ""}" data-battle-count="${n}">${n} pack${n === 1 ? "" : "s"}</button>`).join("")}
        </div></div>
      <div class="battle-field"><span>Boosters</span>
        <div class="battle-pills" role="group" aria-label="Booster mode">
          <button type="button" class="battle-pill${B.create.mode === "same" ? " on" : ""}" data-battle-mode="same">Same booster</button>
          <button type="button" class="battle-pill${B.create.mode === "own" ? " on" : ""}" data-battle-mode="own">Pick your own</button>
        </div></div>
      ${battlePickerHTML("battle-create", B.create.setId, B.create.mode === "same" ? "Booster for both of you" : "Your booster")}
      <div class="battle-cta-row">
        <button class="btn battle-cta battle-random-cta" id="battle-random-btn" type="button" ${SETS.length ? "" : "disabled"}>🎲 Vs Random</button>
        <button class="btn secondary battle-cta" id="battle-create-btn" type="button" ${SETS.length ? "" : "disabled"}>Create battle link</button>
      </div>
      <p class="battle-error" id="battle-create-error" role="status"></p>
    </section>
    ${recent.length ? `<section class="panel battle-card"><h3>Your battles</h3>
      <div class="battle-recent">${recent.map(([id, t]) =>
        `<button type="button" class="battle-recent-row" data-battle-open="${esc(id)}"><span>${t.botName ? "🎲 Battle vs " + esc(t.botName) : "⚔️ Battle vs a friend"}</span><small>${esc(t.botName ? "vs random bot" : t.role === "creator" ? "you created it" : "you joined")} · ${new Date(t.at).toLocaleDateString()}</small></button>`).join("")}
      </div></section>` : ""}
  </div>`;
  wireBattlePicker("battle-create");
  root.querySelectorAll("[data-battle-count]").forEach((b) => b.addEventListener("click", () => {
    B.create.packCount = Number(b.dataset.battleCount); renderBattle();
  }));
  root.querySelectorAll("[data-battle-mode]").forEach((b) => b.addEventListener("click", () => {
    B.create.mode = b.dataset.battleMode;
    B.create.setId = battlePickerValue("battle-create") || B.create.setId;
    renderBattle();
  }));
  root.querySelectorAll("[data-battle-open]").forEach((b) =>
    b.addEventListener("click", () => loadBattle(b.dataset.battleOpen, true)));
  $("#battle-create-btn").addEventListener("click", async () => {
    const name = $("#battle-name").value.trim();
    const setId = battlePickerValue("battle-create");
    const errEl = $("#battle-create-error");
    errEl.textContent = "";
    if (!name) { errEl.textContent = "Enter your name first."; return; }
    B.busy = true;
    try {
      const r = await battleApi("/api/battles", { method: "POST",
        body: JSON.stringify({ name, packCount: B.create.packCount, mode: B.create.mode, setId }) });
      rememberBattleName(name);
      if (window.trackEvent) trackEvent("battle_create");
      saveBattleToken(r.battle.id, r.token, r.role, name);
      B.id = r.battle.id; B.data = r.battle; B.messages = []; B.lastMsg = 0; B.sig = "";
      history.replaceState(null, "", "?battle=" + B.id);
      renderBattle(); startBattlePoll();
      toast("Battle created — send your friend the link!");
    } catch (e) { errEl.textContent = e.message; }
    B.busy = false; renderBattle(); // the room was drawn while busy: redraw so "Open my packs" is enabled
  });
  $("#battle-random-btn").addEventListener("click", () => {
    const name = $("#battle-name").value.trim();
    const errEl = $("#battle-create-error");
    errEl.textContent = "";
    if (!name) { errEl.textContent = "Enter your name first."; return; }
    startVsRandom({ name, packCount: B.create.packCount, mode: B.create.mode,
      setId: battlePickerValue("battle-create") });
  });
}

/* ---------- battle room ---------- */
function battleTerms(d) {
  return `${d.packCount} pack${d.packCount === 1 ? "" : "s"} each · ` +
    (d.mode === "same" ? `both rip ${d.setName}` : "each picks their own booster") +
    " · highest total wins · free";
}
function battlePlayerCard(d, who) {
  const p = d[who];
  const label = who === "creator" ? "Creator" : "Challenger";
  if (!p) return `<div class="battle-player waiting"><span class="battle-player-label">${label}</span>
    <b>Waiting for opponent…</b><small>Send them the link below.</small></div>`;
  const state = p.state === "done" ? "✅ Done opening" : "🎴 Opening…";
  const total = p.total != null ? `<span class="battle-total">${money(p.total)}</span>`
    : `<span class="battle-sealed">🔒 total sealed</span>`;
  const won = d.status === "finished" && d.winner === who;
  return `<div class="battle-player${won ? " won" : ""}${d.you === who ? " you" : ""}">
    <span class="battle-player-label">${label}${d.you === who ? " · you" : ""}</span>
    <b>${esc(p.name)}${won ? " 🏆" : ""}</b>
    <small>${esc(p.setName)} · ${state}</small>${total}</div>`;
}
function battleShareHTML(d) {
  return `<div class="battle-share">
    <input id="battle-link" readonly value="${esc(battleLink(d.id))}" aria-label="Battle share link">
    <button class="btn secondary small" id="battle-copy" type="button">Copy link</button>
    ${navigator.share ? `<button class="btn small" id="battle-share-btn" type="button">Share</button>` : ""}
  </div>`;
}
function wireBattleShare(d) {
  const copy = $("#battle-copy");
  if (copy) copy.addEventListener("click", async () => {
    const link = battleLink(d.id);
    try { await navigator.clipboard.writeText(link); toast("Battle link copied!"); }
    catch { const i = $("#battle-link"); i.select(); document.execCommand("copy"); toast("Battle link copied!"); }
  });
  const share = $("#battle-share-btn");
  if (share) share.addEventListener("click", () =>
    navigator.share({ title: "Rip Battle", text: `Battle me: ${battleTerms(d)}`, url: battleLink(d.id) }).catch(() => {}));
}


/* ---------- battle card pad: packs rip one at a time, cards flip in order ----------
   All of a player's packs are drawn up front (persisted, so a reload can't reroll), then
   revealed one pack at a time like a normal pack opening: flip each card in order (or reveal
   the rest of the pack), tap "Next pack", repeat. State is {packs, pack, shown, sent} —
   pack = current pack index, shown = cards flipped in it, sent = revealed-card count already
   reported. Revealed cards go to the server as progress so the opponent sees them, good hits
   included, as they flip. Old row-by-row arena saves ({packs, row, flipped, sent}) migrate
   to the same revealed-card total mapped onto sequential reveal (see shared/battle.js). */
const battleArenaKey = (id) => "ppo-battle-arena-" + id;
function battleArena(id) {
  const raw = loadJSON(battleArenaKey(id), null);
  const lib = (typeof window !== "undefined" && window.PPOBattle) || null;
  // fallback mirrors shared/battle.js so saved packs survive even if the module failed to load
  const migrate = (lib && lib.battleMigrateArenaState) || ((st) => {
    if (!st || !Array.isArray(st.packs) || !st.packs.length) return null;
    const lengths = st.packs.map((p) => (p && Array.isArray(p.cards) ? p.cards.length : 0));
    if (typeof st.pack === "number" || typeof st.shown === "number") {
      const pack = Math.max(0, Math.min(st.packs.length - 1, st.pack | 0));
      return { packs: st.packs, pack, shown: Math.max(0, Math.min(lengths[pack] || 0, st.shown | 0)), sent: Math.max(0, st.sent | 0) };
    }
    let left = lengths.reduce((x, n) => x + Math.min(Math.max(0, (st.row | 0) + (st.flipped ? 1 : 0)), n), 0);
    for (let i = 0; i < lengths.length; i++) {
      if (left <= lengths[i]) return { packs: st.packs, pack: i, shown: left, sent: Math.max(0, st.sent | 0) };
      left -= lengths[i];
    }
    return { packs: st.packs, pack: lengths.length - 1, shown: lengths[lengths.length - 1] || 0, sent: Math.max(0, st.sent | 0) };
  });
  const a = migrate(raw);
  if (!a) return { packs: [], pack: 0, shown: 0, sent: 0 };
  if (!raw || raw.pack !== a.pack || raw.shown !== a.shown) saveBattleArena(id, a); // persist migration once
  return a;
}
function saveBattleArena(id, a) { try { localStorage.setItem(battleArenaKey(id), JSON.stringify(a)); } catch { /* ignore */ } }
const battleRevealedCount = (a) =>
  a.packs.reduce((s, p, i) => s + (i < a.pack ? p.cards.length : i === a.pack ? a.shown : 0), 0);
const battleAllRevealed = (a) =>
  a.packs.length > 0 && a.pack >= a.packs.length - 1 && a.shown >= a.packs[a.packs.length - 1].cards.length;
const battleCardRevealed = (a, i, j) => i < a.pack || (i === a.pack && j < a.shown);
function battleCardLevel(c) {
  const t = tier(c.rarity);
  if (t >= 96 || c.value >= 150) return 3;
  if (t >= 85 || c.value >= 25) return 2;
  if (t >= 78 || c.value >= 20) return 1;
  return 0;
}
const battleIsHit = (c) => c.value >= 20 || tier(c.rarity) >= 85;
function battleCardObj(c, setId) { return { id: c.id, name: c.name, image: c.image, rarity: c.rarity, setId, localId: c.localId }; }

/* ---------- the card pad ----------
   A physical playmat: opponent's half on top (crimson), yours below (blue),
   gold center line between. Good cards (battlePadSplit: $2+ or high rarity)
   lie face-up on the pad biggest-first; the rest stack in a bulk pile you
   can tap open. Both halves update live from the same progress data as
   before — no server change. */
const battleSetOf = (id) => findSet(id) || { id, serie: "" };
function battlePadSplitLocal(cards) {
  const lib = (typeof window !== "undefined" && window.PPOBattle) || null;
  if (lib && lib.battlePadSplit) return lib.battlePadSplit(cards, tier);
  const good = [], bulk = []; // fallback mirrors shared/battle.js
  for (const c of cards) (c.value >= 2 || tier(c.rarity) >= 85 ? good : bulk).push(c);
  good.sort((a, b) => b.value - a.value);
  const sum = (xs) => Math.round(xs.reduce((a, c) => a + c.value, 0) * 100) / 100;
  return { good, bulk, goodTotal: sum(good), bulkTotal: sum(bulk) };
}
/* Every card this player has revealed so far, in reveal order, tagged with
   pack/index so freshly flipped cards can animate onto the pad. */
function battleRevealedCards(d, who) {
  const p = d[who];
  if (!p) return [];
  const flat = (packs, full) => {
    const out = [];
    (packs || []).forEach((pack, i) => (pack.cards || []).forEach((c, j) =>
      out.push({ ...c, setId: pack.setId, _pack: i, _idx: j, _seq: out.length })));
    return out;
  };
  if (d.status === "finished" || p.packs) return flat(p.packs, true);
  if (d.you === who) {
    const a = battleArena(d.id);
    if (a.packs.length) {
      const out = [];
      a.packs.forEach((pack, i) => pack.cards.forEach((c, j) => {
        if (battleCardRevealed(a, i, j)) out.push({ ...c, setId: pack.setId, _pack: i, _idx: j, _seq: out.length });
      }));
      return out;
    }
    return flat(battleOpened(d.id).packs, true);
  }
  return flat(p.live && p.live.packs, false);
}
function battlePadCardHTML(c, justDelay) {
  const hit = battleIsHit(c), lvl = battleCardLevel(c);
  return '<figure class="bp-card' + (hit ? " hit" : "") + (lvl ? " bp-aura-" + lvl : "") +
    (justDelay != null ? " just" : "") + '"' +
    (justDelay != null ? ' style="animation-delay:' + justDelay + 'ms"' : "") + '>' +
    cardFrontHTML(battleCardObj(c, c.setId), "low", true) +
    '<figcaption><span class="bp-card-name">' + esc(c.name) + '</span>' +
    '<b class="bp-card-val' + (hit ? " hit" : "") + '">' + money(c.value) + (hit ? ' <em>HIT</em>' : "") + '</b></figcaption></figure>';
}
function battlePileHTML(side, split, ownerName) {
  const n = split.bulk.length;
  if (!n) return '<div class="bp-pile empty" aria-hidden="true"><span class="bp-pile-ghost"></span>' +
    '<span class="bp-pile-badge">Bulk pile · empty</span></div>';
  const open = !!B.pileOpen[side];
  const top = split.bulk[split.bulk.length - 1];
  return '<button type="button" class="bp-pile" data-bp-pile="' + side + '" aria-expanded="' + open + '"' +
    ' aria-label="' + (open ? "Hide" : "Show") + ' ' + esc(ownerName) + ' bulk pile, ' + n +
    ' card' + (n === 1 ? "" : "s") + ', ' + money(split.bulkTotal) + ' total">' +
    '<span class="bp-stack" aria-hidden="true"><i></i><i></i>' +
    cardFrontHTML(battleCardObj(top, top.setId), "low") + '</span>' +
    '<span class="bp-pile-badge">Bulk pile · ' + n + ' card' + (n === 1 ? "" : "s") +
    ' · <b>' + money(split.bulkTotal) + '</b> ' + (open ? "▾" : "▸") + '</span></button>';
}
function battleBulkSheetHTML(side, split, ownerName) {
  if (!B.pileOpen[side] || !split.bulk.length) return "";
  const tiles = split.bulk.slice().sort((a, b) => b.value - a.value).map((c) =>
    '<figure class="bp-bulk-tile">' + cardFrontHTML(battleCardObj(c, c.setId), "low") +
    '<figcaption><span>' + esc(c.name) + '</span><b>' + money(c.value) + '</b></figcaption></figure>').join("");
  return '<div class="bp-bulk-sheet"><div class="bp-bulk-head"><span>' + esc(ownerName) +
    ' bulk · ' + split.bulk.length + ' cards · ' + money(split.bulkTotal) + '</span>' +
    '<button type="button" class="bp-bulk-close" data-bp-pile="' + side +
    '" aria-label="Close bulk pile">×</button></div>' +
    '<div class="bp-bulk-grid">' + tiles + '</div></div>';
}
/* Face-down deck of unflipped cards on your half; tap to flip the next one. */
function battleDeckHTML(d) {
  const a = battleArena(d.id);
  const pack = a.packs[a.pack];
  if (!pack) return "";
  const packDone = a.shown >= pack.cards.length;
  const allDone = battleAllRevealed(a);
  const set = battleSetOf(pack.setId);
  const left = packDone ? (a.packs[a.pack + 1] ? a.packs[a.pack + 1].cards.length : 0)
    : pack.cards.length - a.shown;
  const label = allDone ? "All packs ripped" : packDone
    ? "Pack " + (a.pack + 2) + " sealed · tap for next pack"
    : left + " card" + (left === 1 ? "" : "s") + " to flip · tap deck";
  return '<button type="button" class="bp-deck' + (allDone ? " done" : "") + '" id="bp-deck"' +
    (allDone ? " disabled" : "") + ' aria-label="' + esc(label) + '">' +
    '<span class="bp-stack deck" aria-hidden="true"><i></i><i></i>' + cardBackHTML(set) + '</span>' +
    (left && !allDone ? '<span class="bp-deck-count">' + left + '</span>' : "") +
    '<span class="bp-deck-label">' + esc(label) + '</span></button>';
}
function battlePadControlsHTML(d) {
  const a = battleArena(d.id);
  const me = d[d.you];
  if (!a.packs.length) {
    const legacy = battleOpened(d.id);
    return '<div class="bp-start"><p>Open ' + d.packCount + ' free pack' + (d.packCount === 1 ? "" : "s") +
      ' of <b>' + esc(me.setName) + '</b>, one pack at a time. Good cards land on your pad; ' +
      'the rest stack in your bulk pile. ' + (d.opponent ? esc(d[d.you === "creator" ? "opponent" : "creator"].name) +
      ' sees your cards as they flip.' : "Your opponent sees your cards as they flip once they join.") +
      (legacy.packs.length && !legacy.submitted ? ' Packs you already opened in the old battle screen will be reused.' : "") +
      '</p><button class="btn bp-cta" id="battle-start" type="button"' + (B.busy ? " disabled" : "") + '>' +
      (B.busy ? "Opening…" : 'Open my ' + d.packCount + ' pack' + (d.packCount === 1 ? "" : "s") + ' · FREE') +
      '</button></div>';
  }
  const pack = a.packs[a.pack];
  const packDone = a.shown >= pack.cards.length;
  const allDone = battleAllRevealed(a);
  const label = allDone ? (B.busy ? "Locking in…" : "See results")
    : packDone ? "Next pack ›" : "Flip card";
  const chips = a.packs.slice(0, a.pack).map((p, i) =>
    '<span class="bp-done-chip">Pack ' + (i + 1) + ' ✓ <b>' + money(p.cards.reduce((x, c) => x + c.value, 0)) + '</b></span>').join("");
  return (chips ? '<div class="bp-done-row">' + chips + '</div>' : "") +
    '<div class="bp-actions">' +
    '<button class="btn bp-cta" id="battle-step" type="button">' + label + '</button>' +
    (!packDone ? '<button class="btn bp-ghost" id="battle-reveal-pack" type="button">Reveal pack</button>' : "") +
    '</div>';
}
function battlePadHalfHTML(d, who, side) {
  const finished = d.status === "finished";
  const p = who ? d[who] : null;
  const isMe = who && d.you === who;
  const won = finished && d.winner === who;
  if (!p) {
    return '<section class="bp-half top waiting" aria-label="Opponent half of the pad">' +
      '<div class="bp-head"><span class="bp-name">Waiting for opponent…</span>' +
      '<span class="bp-progress">send them the link</span></div>' +
      '<div class="bp-good"><div class="bp-empty-slot">Their good cards land here</div></div>' +
      '<div class="bp-row">' + battlePileHTML(side, { bulk: [], bulkTotal: 0 }, "Opponent") +
      '<p class="bp-status">Empty pad, for now. You can rip your packs below — totals stay sealed.</p></div>' +
      '</section>';
  }
  const cards = battleRevealedCards(d, who);
  const split = battlePadSplitLocal(cards);
  const revealedTotal = Math.round(cards.reduce((a, c) => a + c.value, 0) * 100) / 100;
  const hits = cards.filter(battleIsHit).length;
  // freshly flipped (mine) / newly arrived (opponent live) cards land with a flip-in
  let justDelay = () => null;
  if (isMe && B.justKeys && B.justKeys.length) {
    const order = new Map(B.justKeys.map((k, i) => [k, i * 90]));
    justDelay = (c) => (order.has(c._pack + ":" + c._idx) ? order.get(c._pack + ":" + c._idx) : null);
  } else if (!isMe && !finished && B.oppSeen != null && cards.length > B.oppSeen) {
    const from = B.oppSeen;
    justDelay = (c) => (c._seq >= from ? (c._seq - from) * 90 : null);
  }
  if (!isMe && !finished) B.oppSeen = cards.length;
  const best = cards.slice().sort((a, b) => b.value - a.value)[0];
  let progress;
  if (finished) progress = won ? "🏆 Winner" : d.winner === "draw" ? "🤝 Draw" : esc(p.setName);
  else if (isMe) {
    const a = battleArena(d.id);
    progress = p.state === "done" ? "✅ locked in"
      : a.packs.length ? "Pack " + (a.pack + 1) + " of " + a.packs.length + " · " +
          a.shown + "/" + a.packs[a.pack].cards.length + " flipped"
      : esc(p.setName) + " · not started";
  } else progress = p.state === "done" ? "✅ done opening"
    : p.isBot ? (p.persona || "bot") + " · " + cards.length + "/" + (p.totalCards || "?") + " revealed"
    : cards.length ? cards.length + " card" + (cards.length === 1 ? "" : "s") + " revealed"
    : "hasn't revealed yet";
  const total = finished || (isMe && p.total != null)
    ? '<span class="bp-total">' + money(p.total) + '</span>'
    : '<span class="bp-total revealed" title="Value of cards revealed so far; final total stays sealed until both finish">' +
      money(revealedTotal) + '<small> revealed</small></span>';
  const head = '<div class="bp-head"><span class="bp-name">' + (won ? "🏆 " : "") + esc(p.name) +
    (isMe ? ' <small>(you)</small>' : "") + '</span>' +
    '<span class="bp-progress">' + progress +
    (hits ? ' · <b class="bp-hitcount">' + hits + ' hit' + (hits === 1 ? "" : "s") + '</b>' : "") + '</span>' +
    total + '</div>';
  const good = '<div class="bp-good" aria-label="' + esc(p.name) + ' good cards on the pad">' +
    (split.good.length
      ? split.good.map((c) => battlePadCardHTML(c, justDelay(c))).join("")
      : '<div class="bp-empty-slot">' + (cards.length ? "No good cards yet — all bulk so far"
          : isMe ? "Your good cards land here" : "Their good cards land here") + '</div>') +
    '</div>';
  const pileJust = cards.some((c) => justDelay(c) != null && split.bulk.includes(c));
  let row;
  if (isMe && !finished && p.state !== "done") {
    const a = battleArena(d.id);
    row = '<div class="bp-row mine">' + battlePileHTML(side, split, p.name) +
      (a.packs.length ? battleDeckHTML(d) : "") + '</div>' + battlePadControlsHTML(d);
  } else {
    const status = finished
      ? (best ? 'Best hit <b>' + esc(best.name) + '</b> · ' + money(best.value) : "")
      : p.state === "done"
        ? (isMe ? "🔒 Locked in — waiting for your opponent to finish." : "Done — waiting on you.")
        : cards.length ? "Ripping live…"
        : p.isBot ? (d.creator.state === "done" ? "Shuffling up — reveal incoming…" : "Waiting for you to finish, then it rips.")
        : "Hasn't revealed any cards yet.";
    row = '<div class="bp-row">' + battlePileHTML(side, split, p.name) +
      (status ? '<p class="bp-status">' + status + '</p>' : "") + '</div>';
  }
  if (pileJust) row = row.replace('class="bp-pile"', 'class="bp-pile just"');
  const sheet = battleBulkSheetHTML(side, split, p.name);
  const inner = side === "top" ? head + good + row + sheet : good + row + sheet + head;
  return '<section class="bp-half ' + side + (won ? " winner" : "") + (isMe ? " mine" : "") +
    '" aria-label="' + esc(p.name) + ' half of the pad">' + inner + '</section>';
}
function battlePadHTML(d) {
  const finished = d.status === "finished";
  const topWho = d.you ? (d.you === "creator" ? "opponent" : "creator") : "creator";
  const bottomWho = d.you || "opponent";
  const center = finished
    ? (d.winner === "draw" ? "🤝" : "🏆")
    : "VS";
  const centerLabel = finished
    ? (d.winner === "draw"
        ? "Draw · " + money(d.creator.total) + " vs " + money(d.opponent.total)
        : esc(d[d.winner].name) + " wins · " + money(d[d.winner].total) + " to " +
          money(d[d.winner === "creator" ? "opponent" : "creator"].total))
    : battleTerms(d);
  return '<div class="bp-pad' + (finished ? " finished" : "") + '">' +
    battlePadHalfHTML(d, topWho, "top") +
    '<div class="bp-center" aria-hidden="true"><span class="bp-emblem"><i>' + center + '</i></span></div>' +
    '<p class="bp-center-label">' + centerLabel + '</p>' +
    battlePadHalfHTML(d, bottomWho, "bottom") +
    '</div>';
}

/* ---------- opening (local packs persisted per pack — no rerolls) ---------- */
const battleOpenKey = (id) => "ppo-battle-open-" + id;
const battleOpened = (id) => loadJSON(battleOpenKey(id), { packs: [], submitted: false });

/* Draw + price N packs of a set with the exact free-play odds (shared by
   your packs and the Vs Random bot's packs — pure luck, same pool). */
async function drawBattlePacks(set, count) {
  const cards = await fetchCardsForSet(set);
  const packs = [];
  for (let k = 0; k < count; k++) {
    const pulls = drawPack(set, cards);
    await pricePulls(pulls);
    if (set.id === "promovault") pulls.forEach((p, i) => { p.price = capVaultPrice(p.price, i, p.card); });
    packs.push({ setId: set.id, cards: pulls.map((p) => ({
      id: p.card.id, name: p.card.name, localId: p.card.localId || "",
      image: imgUrl(p.card, "low"), rarity: p.card.rarity || "",
      value: Math.round(cardValue(p.price, p.card.rarity, set.serie) * 100) / 100,
    })) });
  }
  return packs;
}

/* ---------- Vs Random: instant bot match ----------
   Bot packs draw here with the same odds, then seal server-side at creation;
   the bot's cards/total never come back until the paced reveal after you
   finish your packs (server slices its sealed copy card by card). */
async function startVsRandom({ name, packCount, mode, setId, excludeBotKey = null }) {
  if (B.busy) return;
  const set = findSet(setId);
  if (!set) { toast("Pick a booster first."); return; }
  const botPool = SETS.filter((x) => x.serie !== "tcgp");
  const botSet = mode === "same" ? set : botPool[Math.floor(Math.random() * botPool.length)];
  B.busy = true; renderBattle();
  try {
    const botPacks = await drawBattlePacks(botSet, packCount);
    const r = await battleApi("/api/battles/random", { method: "POST",
      body: JSON.stringify({ name, packCount, mode, setId: set.id, botSetId: botSet.id, botPacks, excludeBotKey }) });
    rememberBattleName(name);
    if (window.trackEvent) trackEvent("battle_create");
    saveBattleToken(r.battle.id, r.token, r.role, name, { botName: r.battle.opponent.name });
    stopBotReveal();
    B.id = r.battle.id; B.data = r.battle; B.messages = []; B.lastMsg = 0; B.sig = "";
    B.pileOpen = {}; B.oppSeen = null;
    B.replay = { who: "opponent", idx: 0, playing: false, timer: 0 };
    history.replaceState(null, "", "?battle=" + B.id);
    switchView("battle");
    renderBattle(); startBattlePoll(); loadBattleMessages(true);
    toast("🎲 Matched " + r.battle.opponent.name + " — rip your packs!");
  } catch (e) {
    const errEl = $("#battle-create-error");
    if (errEl) errEl.textContent = e.message; else toast(e.message);
  }
  B.busy = false; renderBattle();
}

/* Paced bot reveal: one card flip at a time (hits linger), each tick asks the
   server to reveal the next card from its sealed copy. Resumes from the
   server-stored revealed count after a reload. */
const botReveal = { timer: 0, running: false };
function stopBotReveal() {
  botReveal.running = false;
  if (botReveal.timer) { clearTimeout(botReveal.timer); botReveal.timer = 0; }
}
function botRevealReady(d) {
  return !!(d && d.vsBot && d.you === "creator" && d.status === "active" &&
    d.creator.state === "done" && d.opponent.state !== "done");
}
async function botRevealTick() {
  const d = B.data;
  if (!botRevealReady(d) || !$("#view-battle").classList.contains("active")) { stopBotReveal(); return; }
  const revealed = (d.opponent.revealed || 0) + 1;
  try {
    const r = await battleApi("/api/battles/" + d.id + "/bot-progress",
      { method: "POST", body: JSON.stringify({ revealed }) });
    B.data = r.battle; B.sig = JSON.stringify(r.battle);
    renderBattle(); loadBattleMessages();
    const live = r.battle.opponent.live;
    const flat = live ? live.packs.flatMap((p) => p.cards) : [];
    const last = flat[flat.length - 1];
    if (last) battleFlipSound([last]);
    if (r.battle.status === "finished") {
      stopBotReveal();
      toast(r.battle.winner === "creator" ? "🏆 You beat " + r.battle.opponent.name + "!"
        : r.battle.winner === "draw" ? "🤝 Dead heat with " + r.battle.opponent.name + "!"
        : r.battle.opponent.name + " takes it — rematch?");
      return;
    }
    botReveal.timer = setTimeout(botRevealTick, last && battleIsHit(last) ? 1400 : 650);
  } catch {
    botReveal.timer = setTimeout(botRevealTick, 2000); // transient; retry
  }
}
function startBotReveal() {
  if (botReveal.running || !botRevealReady(B.data)) return;
  botReveal.running = true;
  botReveal.timer = setTimeout(botRevealTick, 700);
}

async function battleStart(d) {
  if (B.busy) return;
  const me = d[d.you];
  const set = findSet(me.setId);
  if (!set) return;
  B.busy = true; renderBattle();
  try {
    const legacy = battleOpened(d.id);
    let packs = [];
    if (legacy.packs.length === d.packCount) packs = legacy.packs;
    else packs = await drawBattlePacks(set, d.packCount);
    saveBattleArena(d.id, { packs, pack: 0, shown: 0, sent: 0 });
    if (window.PPOSfx) window.PPOSfx.rip(); else if (typeof crinkle === "function") crinkle(0.7, 0.12);
  } catch (e) { toast("Couldn't load that booster — try again."); console.error(e); }
  B.busy = false; renderBattle();
}

/* progress: send the cards revealed so far (idempotent, retried on the next step) */
let battleProgressBusy = false;
async function battleSendProgress(d) {
  if (battleProgressBusy) return;
  const a = battleArena(d.id);
  const revealed = battleRevealedCount(a);
  if (!a.packs.length || revealed <= a.sent) return;
  battleProgressBusy = true;
  try {
    const packs = a.packs.map((p, i) => ({ setId: p.setId, cards: i < a.pack ? p.cards : i === a.pack ? p.cards.slice(0, a.shown) : [] }));
    await battleApi('/api/battles/' + d.id + '/progress', { method: "POST", body: JSON.stringify({ revealed, packs }) });
    const cur = battleArena(d.id); cur.sent = Math.max(cur.sent, revealed); saveBattleArena(d.id, cur);
  } catch { /* retried on the next reveal */ }
  battleProgressBusy = false;
}

function battleFlipSound(cards) {
  const best = cards.reduce((m, c) => Math.max(m, battleCardLevel(c)), 0);
  if (window.PPOSfx) window.PPOSfx.cardFlip(); else if (typeof crinkle === "function") crinkle(0.25, 0.05);
  if (typeof chime === "function" && (best >= 2 || cards.some(battleIsHit))) chime(best + 1);
}
function battleFlipCard(d) {
  const a = battleArena(d.id);
  const pack = a.packs[a.pack];
  if (!pack || a.shown >= pack.cards.length) return;
  B.flipFrom = a.shown;
  a.shown++; saveBattleArena(d.id, a);
  B.anim = true; renderBattle(); B.anim = false;
  battleFlipSound([pack.cards[a.shown - 1]]);
  battleSendProgress(d);
}
function battleRevealPack(d) {
  const a = battleArena(d.id);
  const pack = a.packs[a.pack];
  if (!pack || a.shown >= pack.cards.length) return;
  B.flipFrom = a.shown;
  const fresh = pack.cards.slice(a.shown);
  a.shown = pack.cards.length; saveBattleArena(d.id, a);
  B.anim = true; renderBattle(); B.anim = false;
  battleFlipSound(fresh);
  battleSendProgress(d);
}
function battleNextPack(d) {
  const a = battleArena(d.id);
  if (!a.packs.length || battleAllRevealed(a) || a.shown < a.packs[a.pack].cards.length) return;
  a.pack++; a.shown = 0; saveBattleArena(d.id, a);
  if (window.PPOSfx) window.PPOSfx.rip(); else if (typeof crinkle === "function") crinkle(0.7, 0.12);
  renderBattle();
}
function battleStep(d) {
  const a = battleArena(d.id);
  if (!a.packs.length) return;
  if (battleAllRevealed(a)) { battleFinishMine(d); return; }
  if (a.shown < a.packs[a.pack].cards.length) battleFlipCard(d); else battleNextPack(d);
}
async function battleFinishMine(d) {
  const a = battleArena(d.id);
  if (!a.packs.length || !battleAllRevealed(a)) return;
  await battleSendProgress(d);
  const st = battleOpened(d.id);
  st.packs = a.packs; saveBattleOpened(d.id, st);
  await battleSubmit(d);
}


function saveBattleOpened(id, state) {
  try { localStorage.setItem(battleOpenKey(id), JSON.stringify(state)); } catch { /* ignore */ }
}
function battlePackGrid(pack, title) {
  const total = pack.cards.reduce((a, c) => a + c.value, 0);
  return `<div class="battle-pack-result"><div class="battle-pack-head"><b>${esc(title)}</b>
    <span>${esc(battleSetName(pack.setId))} · ${money(total)}</span></div>
    <div class="battle-cards">${pack.cards.map((c) => `
      <figure class="battle-card-tile${c.value >= 20 ? " hit" : ""}">
        ${cardFrontHTML({ id: c.id, name: c.name, image: c.image, rarity: c.rarity, setId: pack.setId, localId: c.localId }, "low")}
        <figcaption><span>${esc(c.name)}</span><b>${money(c.value)}</b></figcaption>
      </figure>`).join("")}</div></div>`;
}
async function battleRipNext(d) {
  const me = d[d.you];
  const set = findSet(me.setId);
  if (!set || B.busy) return;
  B.busy = true; renderBattle();
  try {
    const cards = await fetchCardsForSet(set);
    const pulls = drawPack(set, cards);
    await pricePulls(pulls);
    if (set.id === "promovault") pulls.forEach((p, i) => { p.price = capVaultPrice(p.price, i, p.card); });
    const pack = { setId: set.id, cards: pulls.map((p) => ({
      id: p.card.id, name: p.card.name, localId: p.card.localId || "",
      image: imgUrl(p.card, "low"), rarity: p.card.rarity || "",
      value: Math.round(cardValue(p.price, p.card.rarity, set.serie) * 100) / 100,
    })) };
    const state = battleOpened(d.id);
    state.packs.push(pack);
    saveBattleOpened(d.id, state); // persisted before reveal: reload can't reroll
    if (window.PPOSfx) window.PPOSfx.rip(); else if (typeof crinkle === "function") crinkle(0.7, 0.12);
    if (pack.cards.some((c) => c.value >= 20) && typeof chime === "function") chime(3);
  } catch (e) { toast("Couldn't load that booster — try again."); console.error(e); }
  B.busy = false; renderBattle();
  const state = battleOpened(d.id);
  if (state.packs.length >= d.packCount && !state.submitted) battleSubmit(d);
}
async function battleSubmit(d) {
  const state = battleOpened(d.id);
  if (state.submitted || B.busy) return;
  B.busy = true;
  try {
    const r = await battleApi(`/api/battles/${d.id}/result`, { method: "POST",
      body: JSON.stringify({ packs: state.packs }) });
    state.submitted = true; saveBattleOpened(d.id, state);
    B.data = r.battle; B.sig = "";
    toast(r.battle.status === "finished" ? "Both in — battle decided!" : "Result locked in 🔒 Waiting on your opponent.");
    loadBattleMessages(true);
  } catch (e) { toast(e.message); }
  B.busy = false; renderBattle();
}
function battleOpeningHTML(d) {
  const state = battleOpened(d.id);
  const opened = state.packs;
  const total = opened.reduce((a, p) => a + p.cards.reduce((x, c) => x + c.value, 0), 0);
  const next = opened.length + 1;
  return `<section class="panel battle-card">
    <h3>Your packs</h3>
    <p class="hint">${opened.length}/${d.packCount} opened · your total so far <b>${money(total)}</b>.
    Your opponent can't see your cards or total until you've both finished.</p>
    ${opened.map((p, i) => battlePackGrid(p, "Pack " + (i + 1))).join("")}
    ${opened.length < d.packCount
      ? `<button class="btn battle-cta" id="battle-rip" type="button" ${B.busy ? "disabled" : ""}>
           ${B.busy ? "Ripping…" : `Rip pack ${next} of ${d.packCount} · ${esc(d[d.you].setName)} · FREE`}</button>`
      : `<button class="btn battle-cta" id="battle-submit" type="button" ${B.busy ? "disabled" : ""}>
           ${B.busy ? "Locking in…" : `Lock in my result · ${money(total)}`}</button>`}
  </section>`;
}

/* ---------- replay ---------- */
function battleReplayCards(d, who) {
  const p = d[who];
  if (!p || !p.packs) return [];
  const out = [];
  p.packs.forEach((pack, i) => pack.cards.forEach((c) => out.push({ ...c, setId: pack.setId, pack: i + 1 })));
  return out;
}
function battleReplayHTML(d) {
  const who = B.replay.who;
  const cards = battleReplayCards(d, who);
  if (!cards.length) return "";
  B.replay.idx = Math.min(B.replay.idx, cards.length - 1);
  const c = cards[B.replay.idx];
  const running = cards.slice(0, B.replay.idx + 1).reduce((a, x) => a + x.value, 0);
  return `<section class="panel battle-card battle-replay">
    <h3>Watch the opens</h3>
    <div class="battle-pills" role="group" aria-label="Whose packs to replay">
      ${["creator", "opponent"].map((w) => `<button type="button" class="battle-pill${who === w ? " on" : ""}" data-replay-who="${w}">${esc(d[w].name)}${d.you === w ? " (you)" : ""}</button>`).join("")}
    </div>
    <div class="battle-replay-stage">
      ${cardFrontHTML({ id: c.id, name: c.name, image: c.image, rarity: c.rarity, setId: c.setId, localId: c.localId }, "high", true)}
      <div class="battle-replay-meta">
        <b>${esc(c.name)}</b><span>${esc(c.rarity || "")}</span>
        <span class="battle-replay-value${c.value >= 20 ? " hit" : ""}">${money(c.value)}</span>
        <small>Pack ${c.pack} · card ${B.replay.idx + 1}/${cards.length} · running total ${money(running)}</small>
      </div>
    </div>
    <div class="battle-replay-controls">
      <button class="btn secondary small" id="replay-prev" type="button" ${B.replay.idx === 0 ? "disabled" : ""}>← Prev</button>
      <button class="btn small" id="replay-play" type="button">${B.replay.playing ? "Pause" : "▶ Play"}</button>
      <button class="btn secondary small" id="replay-next" type="button" ${B.replay.idx >= cards.length - 1 ? "disabled" : ""}>Next →</button>
    </div>
  </section>`;
}
function stopBattleReplay() {
  B.replay.playing = false;
  if (B.replay.timer) { clearInterval(B.replay.timer); B.replay.timer = 0; }
}
function wireBattleReplay(d) {
  document.querySelectorAll("[data-replay-who]").forEach((b) => b.addEventListener("click", () => {
    stopBattleReplay(); B.replay.who = b.dataset.replayWho; B.replay.idx = 0; renderBattle();
  }));
  const prev = $("#replay-prev"), next = $("#replay-next"), play = $("#replay-play");
  if (prev) prev.addEventListener("click", () => { stopBattleReplay(); B.replay.idx--; renderBattle(); });
  if (next) next.addEventListener("click", () => { stopBattleReplay(); B.replay.idx++; renderBattle(); });
  if (play) play.addEventListener("click", () => {
    if (B.replay.playing) { stopBattleReplay(); renderBattle(); return; }
    const cards = battleReplayCards(d, B.replay.who);
    if (B.replay.idx >= cards.length - 1) B.replay.idx = 0;
    B.replay.playing = true; renderBattle();
    B.replay.timer = setInterval(() => {
      if (!$("#view-battle").classList.contains("active") || B.replay.idx >= cards.length - 1) {
        stopBattleReplay(); renderBattle(); return;
      }
      B.replay.idx++; renderBattle();
    }, 1500);
  });
}

/* ---------- chat (per-battle; global chat stays disabled) ---------- */
function battleChatHTML(d) {
  const canPost = !!d.you;
  return `<section class="panel battle-card battle-chat">
    <h3>Battle chat</h3>
    <ul class="battle-chat-list" id="battle-chat-list" aria-live="polite">
      ${B.messages.map(battleMessageHTML).join("") || `<li class="battle-chat-empty">No messages yet — talk some trash.</li>`}
    </ul>
    ${canPost ? `<form class="battle-chat-form" id="battle-chat-form" autocomplete="off">
      <input id="battle-chat-input" maxlength="200" placeholder="Message your opponent…" aria-label="Battle chat message">
      <button class="btn small" type="submit">Send</button></form>
      <p class="battle-error" id="battle-chat-error" role="status"></p>`
    : `<p class="hint">Spectating read-only.</p>`}
  </section>`;
}
function battleMessageHTML(m) {
  if (m.kind === "system") {
    const img = m.meta && m.meta.image
      ? `<img class="battle-hit-thumb" src="${esc(m.meta.image)}" alt="" loading="lazy">` : "";
    return `<li class="battle-msg system">${img}<span>${esc(m.text)}</span></li>`;
  }
  const mine = B.data && B.data.you && m.sender === B.data[B.data.you].name;
  return `<li class="battle-msg${mine ? " mine" : ""}"><b>${esc(m.sender || "")}</b><span>${esc(m.text)}</span></li>`;
}
async function loadBattleMessages(force = false) {
  if (!B.id || !B.data) return;
  if (!B.data.you && B.data.status !== "finished") return;
  try {
    const r = await battleApi(`/api/battles/${B.id}/messages` + (B.lastMsg ? "?after=" + B.lastMsg : ""));
    if (r.messages.length) {
      B.messages = B.lastMsg ? [...B.messages, ...r.messages] : r.messages;
      B.lastMsg = B.messages[B.messages.length - 1].id;
      const list = $("#battle-chat-list");
      if (list) {
        list.innerHTML = B.messages.map(battleMessageHTML).join("");
        list.scrollTop = list.scrollHeight;
      }
    }
  } catch { /* chat is best-effort; next poll retries */ }
}
function wireBattleChat(d) {
  const form = $("#battle-chat-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("#battle-chat-input"), errEl = $("#battle-chat-error");
    const text = input.value.trim();
    if (!text) return;
    errEl.textContent = "";
    try {
      await battleApi(`/api/battles/${d.id}/messages`, { method: "POST", body: JSON.stringify({ text }) });
      input.value = "";
      await loadBattleMessages(true);
    } catch (err) { errEl.textContent = err.message; }
  });
  const list = $("#battle-chat-list");
  if (list) list.scrollTop = list.scrollHeight;
}

/* ---------- join ---------- */
function battleJoinHTML(d) {
  const defaultSet = d.mode === "same" ? d.setId : ((currentSet && currentSet.id) || "base1");
  return `<section class="panel battle-card">
    <div class="bp-hero"><span>⚔️ Rip Battle</span><small>good cards on the pad · bulk in the pile</small></div>
    <h3>${esc(d.creator.name)} challenged you!</h3>
    <p class="hint">${esc(battleTerms(d))}. Open whenever — ${esc(d.creator.name)}'s total stays
    sealed until you've both finished. You'll see each other's cards as they are revealed.</p>
    <label class="battle-field"><span>Your name</span>
      <input id="battle-join-name" maxlength="20" autocomplete="off" placeholder="Your name" value="${esc(myBattleName())}"></label>
    ${d.mode === "same"
      ? `<p class="battle-confirm">Your booster: <b>${esc(d.setName)}</b> × ${d.packCount} (same as ${esc(d.creator.name)})</p>`
      : battlePickerHTML("battle-join", defaultSet, "Your booster")}
    <button class="btn battle-cta" id="battle-join-btn" type="button">Confirm &amp; join battle</button>
    <p class="battle-error" id="battle-join-error" role="status"></p>
  </section>`;
}
function wireBattleJoin(d) {
  wireBattlePicker("battle-join");
  const btn = $("#battle-join-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const name = $("#battle-join-name").value.trim();
    const errEl = $("#battle-join-error");
    errEl.textContent = "";
    if (!name) { errEl.textContent = "Enter your name first."; return; }
    try {
      const r = await battleApi(`/api/battles/${d.id}/join`, { method: "POST",
        body: JSON.stringify({ name, setId: d.mode === "same" ? d.setId : battlePickerValue("battle-join") }) });
      rememberBattleName(name);
      if (window.trackEvent) trackEvent("battle_join");
      saveBattleToken(d.id, r.token, r.role, name);
      B.data = r.battle; B.sig = ""; B.messages = []; B.lastMsg = 0;
      renderBattle(); startBattlePoll(); loadBattleMessages(true);
      toast("You're in — rip your packs whenever you're ready!");
    } catch (e) { errEl.textContent = e.message; }
  });
}

/* ---------- room render ---------- */
function renderBattleRoom(root, d) {
  const finished = d.status === "finished";
  const me = d.you ? d[d.you] : null;
  const myState = d.you ? battleOpened(d.id) : null;
  const iAmDone = !!(me && me.state === "done");
  const showPad = finished || (d.you && (d.status === "waiting" || d.status === "active"));
  let banner = "";
  if (d.status === "expired") banner = `<div class="battle-banner">⏰ This battle expired (7 days). Start a fresh one below.</div>`;
  else if (d.status === "cancelled") banner = `<div class="battle-banner">This battle was cancelled.</div>`;
  else if (!d.opponent && d.you) banner = `<div class="battle-banner">⏳ Waiting for your opponent — send them the link. You can open your packs now; totals stay sealed.</div>`;
  else if (d.vsBot && !finished && d.you && !iAmDone) banner = `<div class="battle-banner">🎲 Vs ${esc(d.opponent.name)} (${esc(d.opponent.persona || "bot")}) — rip your packs first, then ${esc(d.opponent.name.replace("🤖 ", ""))} reveals card by card.</div>`;
  else if (d.vsBot && !finished && iAmDone) banner = `<div class="battle-banner">🤖 ${esc(d.opponent.name)} is ripping — watch the pad…</div>`;

  root.innerHTML = `
  <div class="battle-layout">
    <section class="panel battle-card">
      <div class="battle-terms"><b>⚔️ Rip Battle</b><span>${esc(battleTerms(d))}</span></div>
      ${banner}
      ${showPad ? "" : `<div class="battle-players">${battlePlayerCard(d, "creator")}<span class="battle-vs">VS</span>${battlePlayerCard(d, "opponent")}</div>`}
      ${!finished && !d.vsBot && d.status !== "cancelled" && d.status !== "expired" ? battleShareHTML(d) : ""}
      <div class="battle-room-actions">
        ${d.you === "creator" && !finished && (!d.opponent || d.vsBot)
          ? `<button class="btn ghost small danger" id="battle-cancel" type="button">Cancel battle</button>` : ""}
        ${finished || d.status === "expired" || d.status === "cancelled"
          ? `<button class="btn small" id="battle-rematch" type="button">${d.vsBot ? "🎲 Rematch — new random bot" : "Rematch — same terms, new link"}</button>` : ""}
        <button class="btn secondary small" id="battle-new" type="button">New battle</button>
      </div>
    </section>
    ${!d.you && !d.opponent && d.status === "waiting" ? battleJoinHTML(d) : ""}
    ${!d.you && d.opponent && !finished ? `<section class="panel battle-card"><h3>This battle is full</h3>
      <p class="hint">${esc(d.creator.name)} vs ${esc(d.opponent.name)} — results and chat open to spectators once both finish.</p></section>` : ""}
    ${showPad ? battlePadHTML(d) : ""}
    ${finished ? battleReplayHTML(d) : ""}
    ${d.you || finished ? battleChatHTML(d) : ""}
  </div>`;

  wireBattleShare(d);
  wireBattleJoin(d);
  wireBattleChat(d);
  if (finished) wireBattleReplay(d);
  const start = $("#battle-start");
  if (start) start.addEventListener("click", () => battleStart(d));
  const step = $("#battle-step");
  if (step) step.addEventListener("click", () => battleStep(d));
  const rpack = $("#battle-reveal-pack");
  if (rpack) rpack.addEventListener("click", () => battleRevealPack(d));
  const deck = $("#bp-deck");
  if (deck) deck.addEventListener("click", () => battleStep(d));
  root.querySelectorAll("[data-bp-pile]").forEach((el) => el.addEventListener("click", () => {
    B.pileOpen[el.dataset.bpPile] = !B.pileOpen[el.dataset.bpPile];
    renderBattle();
  }));
  // resumed after a reload with everything revealed but not yet submitted
  if (d.you && !iAmDone && !finished) { const a = battleArena(d.id); if (battleAllRevealed(a) && !B.busy) setTimeout(() => battleFinishMine(d), 50); }
  if (botRevealReady(d)) startBotReveal();
  const cancel = $("#battle-cancel");
  if (cancel) cancel.addEventListener("click", async () => {
    if (!(await appConfirm("Cancel this battle? The link will stop working.", "Cancel battle", "Keep it"))) return;
    try { const r = await battleApi(`/api/battles/${d.id}/cancel`, { method: "POST", body: "{}" });
      B.data = r.battle; B.sig = ""; renderBattle(); loadBattleMessages(true);
    } catch (e) { toast(e.message); }
  });
  const fresh = $("#battle-new");
  if (fresh) fresh.addEventListener("click", () => {
    stopBattlePoll(); stopBattleReplay(); stopBotReveal();
    B.id = null; B.data = null; B.messages = []; B.lastMsg = 0; B.sig = "";
    history.replaceState(null, "", location.pathname);
    renderBattle();
  });
  const rematch = $("#battle-rematch");
  if (rematch) rematch.addEventListener("click", async () => {
    const name = myBattleName() || (me && me.name) || "";
    if (d.vsBot) {
      if (!name) { toast("Enter your name on the create form first."); $("#battle-new").click(); return; }
      startVsRandom({ name, packCount: [1, 2, 3].includes(d.packCount) ? d.packCount : 3,
        mode: d.mode, setId: me ? me.setId : d.creator.setId,
        excludeBotKey: d.opponent.botKey || null });
      return;
    }
    if (!name) { toast("Enter your name on the create form first."); $("#battle-new").click(); return; }
    try {
      const r = await battleApi("/api/battles", { method: "POST", body: JSON.stringify({
        name, packCount: [1, 2, 3].includes(d.packCount) ? d.packCount : 3, mode: d.mode,
        setId: d.mode === "same" ? d.setId : (me ? me.setId : d.creator.setId),
      }) });
      if (window.trackEvent) trackEvent("battle_create");
      saveBattleToken(r.battle.id, r.token, r.role, name);
      B.id = r.battle.id; B.data = r.battle; B.messages = []; B.lastMsg = 0; B.sig = "";
      B.replay = { who: "opponent", idx: 0, playing: false, timer: 0 };
      history.replaceState(null, "", "?battle=" + B.id);
      renderBattle(); startBattlePoll();
      toast("Rematch created — send the new link!");
    } catch (e) { toast(e.message); }
  });
}

/* ---------- load / poll / boot ---------- */
async function loadBattle(id, pushUrl = false) {
  stopBotReveal();
  B.id = id; B.data = null; B.error = null; B.messages = []; B.lastMsg = 0; B.sig = "";
  B.pileOpen = {}; B.justKeys = null; B.oppSeen = null;
  B.replay = { who: "opponent", idx: 0, playing: false, timer: 0 };
  if (pushUrl) history.replaceState(null, "", "?battle=" + id);
  switchView("battle");
  try {
    const r = await battleApi(`/api/battles/${id}`);
    B.data = r.battle; B.sig = JSON.stringify(r.battle);
    if (B.data.you) B.replay.who = B.data.you === "creator" ? "opponent" : "creator";
    renderBattle();
    loadBattleMessages(true);
    startBattlePoll();
  } catch (e) {
    B.error = e.message;
    renderBattle();
  }
}
function startBattlePoll() {
  stopBattlePoll();
  if (!B.id) return;
  B.poll = setInterval(async () => {
    if (!$("#view-battle").classList.contains("active")) { stopBattlePoll(); return; }
    if (!B.data || (!B.data.you && B.data.status !== "finished")) return;
    try {
      const r = await battleApi(`/api/battles/${B.id}`);
      const sig = JSON.stringify(r.battle);
      if (sig !== B.sig) {
        B.sig = sig;
        const wasFinished = B.data.status === "finished";
        B.data = r.battle;
        if (!wasFinished && B.data.status === "finished") toast("🏆 Battle decided — totals revealed!");
        renderBattle();
      }
      loadBattleMessages();
    } catch { /* transient; next tick retries */ }
  }, 4000);
}
function stopBattlePoll() { if (B.poll) { clearInterval(B.poll); B.poll = 0; } }

function renderBattle() {
  const root = $("#battle-root");
  if (!root) return;
  if (!B.id) { renderBattleCreate(root); return; }
  if (B.error) {
    root.innerHTML = `<div class="battle-layout"><section class="panel battle-card">
      <h3>Battle not found</h3><p class="hint">${esc(B.error)}</p>
      <button class="btn battle-cta" id="battle-new" type="button">Create a battle</button></section></div>`;
    $("#battle-new").addEventListener("click", () => {
      B.id = null; B.error = null; history.replaceState(null, "", location.pathname); renderBattle();
    });
    return;
  }
  if (!B.data) { root.innerHTML = `<div class="empty-state">Loading battle…</div>`; return; }
  // don't clobber a half-typed chat message or join form on poll re-renders
  const active = document.activeElement;
  const typing = active && (active.id === "battle-chat-input" || active.id === "battle-join-name");
  const draft = typing ? active.value : null;
  renderBattleRoom(root, B.data);
  B.justKeys = null; // land-on-pad animation plays once, not on every poll
  if (typing) {
    const el = document.getElementById(active.id);
    if (el) { el.value = draft; el.focus(); }
  }
}
function initBattle() { /* view renders on switch; deep link handled in battleBoot */ }
function battleBoot() {
  const id = new URLSearchParams(location.search).get("battle");
  if (id && /^[a-f0-9]{18}$/.test(id)) loadBattle(id);
  else if ($("#view-battle").classList.contains("active")) renderBattle();
}

