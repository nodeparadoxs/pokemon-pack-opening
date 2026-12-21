"use strict";
/* Rip Battle — 1v1 free-pack battles over a share link.
   Creator picks 1/5/10 packs, same booster for both or each their own;
   highest total value wins. Packs draw with the exact free-play odds and
   pricing (drawPack + pricePulls + cardValue from app.js), cost nothing,
   and never touch Adventure balance, binder, collection or leaderboard.
   Results are sealed server-side until both players submit; battle chat
   (separate from the disabled global chat) is live throughout, with
   system good-hit/winner announcements only after the reveal.
   Async by design: open whenever within 7 days, then watch the replay. */

const LS_BATTLE_TOKENS = "ppo-battle-tokens-v1";
const LS_BATTLE_NAME = "ppo-battle-name-v1";
const B = {
  id: null, data: null, error: null, busy: false,
  messages: [], lastMsg: 0, poll: 0, sig: "",
  create: { packCount: 5, mode: "same", setId: null },
  replay: { who: "opponent", idx: 0, playing: false, timer: 0 },
};

const battleTokens = () => loadJSON(LS_BATTLE_TOKENS, {});
function saveBattleToken(id, token, role, name) {
  const all = battleTokens();
  all[id] = { token, role, name, at: Date.now() };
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
      <h3>Create a battle</h3>
      <p class="hint">Free boosters, highest total value wins. Send the link to a friend —
      you can open at different times; totals stay sealed until both of you are done.</p>
      <label class="battle-field"><span>Your name</span>
        <input id="battle-name" maxlength="20" autocomplete="off" placeholder="Your name" value="${esc(myBattleName())}"></label>
      <div class="battle-field"><span>Packs each</span>
        <div class="battle-pills" role="group" aria-label="Packs each">
          ${[1, 5, 10].map((n) => `<button type="button" class="battle-pill${B.create.packCount === n ? " on" : ""}" data-battle-count="${n}">${n} pack${n === 1 ? "" : "s"}</button>`).join("")}
        </div></div>
      <div class="battle-field"><span>Boosters</span>
        <div class="battle-pills" role="group" aria-label="Booster mode">
          <button type="button" class="battle-pill${B.create.mode === "same" ? " on" : ""}" data-battle-mode="same">Same booster</button>
          <button type="button" class="battle-pill${B.create.mode === "own" ? " on" : ""}" data-battle-mode="own">Pick your own</button>
        </div></div>
      ${battlePickerHTML("battle-create", B.create.setId, B.create.mode === "same" ? "Booster for both of you" : "Your booster")}
      <button class="btn battle-cta" id="battle-create-btn" type="button" ${SETS.length ? "" : "disabled"}>Create battle link</button>
      <p class="battle-error" id="battle-create-error" role="status"></p>
    </section>
    ${recent.length ? `<section class="panel battle-card"><h3>Your battles</h3>
      <div class="battle-recent">${recent.map(([id, t]) =>
        `<button type="button" class="battle-recent-row" data-battle-open="${esc(id)}"><span>⚔️ Battle vs a friend</span><small>${esc(t.role === "creator" ? "you created it" : "you joined")} · ${new Date(t.at).toLocaleDateString()}</small></button>`).join("")}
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
      saveBattleToken(r.battle.id, r.token, r.role, name);
      B.id = r.battle.id; B.data = r.battle; B.messages = []; B.lastMsg = 0; B.sig = "";
      history.replaceState(null, "", "?battle=" + B.id);
      renderBattle(); startBattlePoll();
      toast("Battle created — send your friend the link!");
    } catch (e) { errEl.textContent = e.message; }
    B.busy = false;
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

/* ---------- opening (local packs persisted per pack — no rerolls) ---------- */
const battleOpenKey = (id) => "ppo-battle-open-" + id;
const battleOpened = (id) => loadJSON(battleOpenKey(id), { packs: [], submitted: false });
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
    if (typeof crinkle === "function") crinkle(0.7, 0.12);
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
    <h3>${esc(d.creator.name)} challenged you!</h3>
    <p class="hint">${esc(battleTerms(d))}. Open whenever — ${esc(d.creator.name)}'s total stays
    sealed until you've both finished, then you can watch each other's opens.</p>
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
  let banner = "";
  if (finished) {
    banner = d.winner === "draw"
      ? `<div class="battle-banner draw">🤝 Dead heat — ${money(d.creator.total)} vs ${money(d.opponent.total)}. It's a draw!</div>`
      : `<div class="battle-banner win">🏆 ${esc(d[d.winner].name)} wins ${money(d.creator.total)} to ${money(d.opponent.total)}!</div>`;
  } else if (d.status === "expired") banner = `<div class="battle-banner">⏰ This battle expired (7 days). Start a fresh one below.</div>`;
  else if (d.status === "cancelled") banner = `<div class="battle-banner">This battle was cancelled.</div>`;
  else if (!d.opponent) banner = `<div class="battle-banner">⏳ Waiting for your opponent — send them the link. You can rip your packs now; totals stay sealed.</div>`;
  else if (iAmDone) banner = `<div class="battle-banner">🔒 Your result is locked in. Waiting for ${esc(d[d.you === "creator" ? "opponent" : "creator"].name)} — you'll both see everything once they're done.</div>`;

  root.innerHTML = `
  <div class="battle-layout">
    <section class="panel battle-card">
      <div class="battle-terms"><b>⚔️ Rip Battle</b><span>${esc(battleTerms(d))}</span></div>
      ${banner}
      <div class="battle-players">${battlePlayerCard(d, "creator")}<span class="battle-vs">VS</span>${battlePlayerCard(d, "opponent")}</div>
      ${!finished && d.status !== "cancelled" && d.status !== "expired" ? battleShareHTML(d) : ""}
      <div class="battle-room-actions">
        ${d.you === "creator" && !d.opponent && d.status === "waiting"
          ? `<button class="btn ghost small danger" id="battle-cancel" type="button">Cancel battle</button>` : ""}
        ${finished || d.status === "expired" || d.status === "cancelled"
          ? `<button class="btn small" id="battle-rematch" type="button">Rematch — same terms, new link</button>` : ""}
        <button class="btn secondary small" id="battle-new" type="button">New battle</button>
      </div>
    </section>
    ${!d.you && !d.opponent && d.status === "waiting" ? battleJoinHTML(d) : ""}
    ${!d.you && d.opponent && !finished ? `<section class="panel battle-card"><h3>This battle is full</h3>
      <p class="hint">${esc(d.creator.name)} vs ${esc(d.opponent.name)} — results and chat open to spectators once both finish.</p></section>` : ""}
    ${d.you && !iAmDone && (d.status === "waiting" || d.status === "active") ? battleOpeningHTML(d) : ""}
    ${d.you && iAmDone && !finished && me.packs ? `<section class="panel battle-card"><h3>Your packs (sealed from your opponent)</h3>
      ${me.packs.map((p, i) => battlePackGrid(p, "Pack " + (i + 1))).join("")}</section>` : ""}
    ${finished ? battleReplayHTML(d) : ""}
    ${finished ? ["creator", "opponent"].map((w) => `<section class="panel battle-card">
      <h3>${esc(d[w].name)}'s packs · ${money(d[w].total)}</h3>
      ${d[w].packs.map((p, i) => battlePackGrid(p, "Pack " + (i + 1))).join("")}</section>`).join("") : ""}
    ${d.you || finished ? battleChatHTML(d) : ""}
  </div>`;

  wireBattleShare(d);
  wireBattleJoin(d);
  wireBattleChat(d);
  if (finished) wireBattleReplay(d);
  const rip = $("#battle-rip");
  if (rip) rip.addEventListener("click", () => battleRipNext(d));
  const submit = $("#battle-submit");
  if (submit) submit.addEventListener("click", () => battleSubmit(d));
  const cancel = $("#battle-cancel");
  if (cancel) cancel.addEventListener("click", async () => {
    if (!(await appConfirm("Cancel this battle? The link will stop working.", "Cancel battle", "Keep it"))) return;
    try { const r = await battleApi(`/api/battles/${d.id}/cancel`, { method: "POST", body: "{}" });
      B.data = r.battle; B.sig = ""; renderBattle(); loadBattleMessages(true);
    } catch (e) { toast(e.message); }
  });
  const fresh = $("#battle-new");
  if (fresh) fresh.addEventListener("click", () => {
    stopBattlePoll(); stopBattleReplay();
    B.id = null; B.data = null; B.messages = []; B.lastMsg = 0; B.sig = "";
    history.replaceState(null, "", location.pathname);
    renderBattle();
  });
  const rematch = $("#battle-rematch");
  if (rematch) rematch.addEventListener("click", async () => {
    const name = myBattleName() || (me && me.name) || "";
    if (!name) { toast("Enter your name on the create form first."); $("#battle-new").click(); return; }
    try {
      const r = await battleApi("/api/battles", { method: "POST", body: JSON.stringify({
        name, packCount: d.packCount, mode: d.mode,
        setId: d.mode === "same" ? d.setId : (me ? me.setId : d.creator.setId),
      }) });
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
  B.id = id; B.data = null; B.error = null; B.messages = []; B.lastMsg = 0; B.sig = "";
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
