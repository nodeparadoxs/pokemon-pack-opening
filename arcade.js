/* Arcade — daily Pokémon mini-games. Every game resets at midnight ET;
   puzzles are date-seeded from a fixed epoch with seeded permutations, so
   365+ consecutive days never repeat a puzzle. Rewards are XP + streaks
   only (no Adventure cash — leaderboard integrity). */
"use strict";
const Arcade = (() => {
  const A = window.PPOArcade;
  const LS = "ppo-arcade-v1";
  const GAMES = [
    { id: "wordle", icon: "🟩", name: "PokéWordle", blurb: "5-letter Pokémon lore word, 6 guesses" },
    { id: "shard", icon: "🧩", name: "Shard Assemble", blurb: "Artwork shards keep moving — who's that Pokémon?" },
    { id: "blur", icon: "🌫️", name: "Blur Guess", blurb: "Blurry artwork clears a step per guess" },
    { id: "zoom", icon: "🔍", name: "Zoom Guess", blurb: "Extreme artwork close-up (never the face) zooms out per guess" },
    { id: "silhouette", icon: "👤", name: "Silhouette", blurb: "Who's that Pokémon, blacked out" },
    { id: "price", icon: "💸", name: "Price Duel", blurb: "Which card is worth more? 5 rounds" },
    { id: "dex", icon: "🔢", name: "Pokédex Number", blurb: "Guess the dex # — higher or lower, 7 tries" },
    { id: "type", icon: "⚔️", name: "Type Matchup", blurb: "Pick the super-effective type, 5 rounds" },
    { id: "evolution", icon: "🧬", name: "Evolution Order", blurb: "Evolution chains, in order" },
  ];
  let data = null, wordle = null, loadPromise = null;
  let screen = "hub"; // hub | game id
  let todayKey = A.easternDayKey();
  let shardRAF = null;

  /* ---------- state ---------- */
  let state = (() => {
    try {
      const s = JSON.parse(localStorage.getItem(LS) || "null");
      if (s && typeof s === "object") return { days: s.days || {}, stats: s.stats || {}, xp: s.xp || {}, gens: A.normalizeGens(s.gens) };
    } catch { /* fresh */ }
    return { days: {}, stats: {}, xp: {}, gens: [...A.ALL_GENS] };
  })();
  function save() {
    // prune day states older than 14 days; stats/streaks persist forever
    const cutoff = A.addDaysKey(todayKey, -14);
    for (const k of Object.keys(state.days)) if (k < cutoff) delete state.days[k];
    for (const k of Object.keys(state.xp)) if (k < cutoff) delete state.xp[k];
    try { localStorage.setItem(LS, JSON.stringify(state)); } catch { /* full */ }
  }
  const sig = () => A.genSig(state.gens);
  const pool = () => A.speciesInGens(data.species, state.gens);
  function dayState(gameId, init) {
    const day = state.days[todayKey] || (state.days[todayKey] = {});
    const key = sig() + ":" + gameId; // changing gens re-derives today's puzzle
    if (!day[key]) day[key] = init();
    return day[key];
  }
  function todayState(gameId) {
    const day = state.days[todayKey] || {};
    return day[sig() + ":" + gameId] || null;
  }
  function stats(gameId) { return state.stats[gameId] || { played: 0, won: 0, streak: 0, best: 0, lastDay: null, lastWonDay: null }; }
  function finish(gameId, st, won, xp) {
    if (st.done) return;
    st.done = true; st.won = won;
    if (window.trackEvent) trackEvent("arcade_play", { game: gameId });
    state.stats[gameId] = A.applyResult(stats(gameId), todayKey, won);
    const xpKey = todayKey + ":" + gameId;
    if (won && xp && !state.xp[xpKey]) {
      state.xp[xpKey] = xp;
      if (typeof Game !== "undefined" && Game.addXP) Game.addXP(xp, GAMES.find((g) => g.id === gameId).name);
      st.xp = xp;
    }
    save();
    if (won && typeof chime === "function") chime(2);
  }

  /* ---------- data ---------- */
  function load() {
    if (data && wordle) return Promise.resolve();
    if (!loadPromise) {
      loadPromise = Promise.all([
        fetch("data/arcade-data.json").then((r) => r.json()),
        fetch("data/wordle.json").then((r) => r.json()),
      ]).then(([d, w]) => { data = d; wordle = w; })
        .catch((e) => { loadPromise = null; throw e; });
    }
    return loadPromise;
  }
  const dayIndex = () => A.dayIndexFor(todayKey, (data && data.epoch) || A.ARCADE_EPOCH);
  const cardImg = (card, size = "high") =>
    /\.(?:jpe?g|png|webp)(?:\?.*)?$/i.test(card[3]) ? card[3] : `${card[3]}/${size}.webp`;

  /* ---------- Charizard streak ---------- */
  // Charizard official artwork; streak number sits in a flame badge at
  // the tail. Grey ember at 0, glow grows with the streak.
  function streakHTML(gameId, big = false) {
    const n = A.liveStreak(stats(gameId), todayKey);
    const glow = Math.min(1, n / 10);
    return `<span class="arc-streak${big ? " big" : ""}${n ? "" : " cold"}" style="--flame:${glow}"
      title="${n ? n + "-day streak" : "No streak — win today to light the flame"}"
      aria-label="${n} day streak"><img class="arc-zard" src="${A.artworkUrl(6)}" alt="" aria-hidden="true"><span class="arc-flame-num">${n}</span></span>`;
  }
  function totalStreak() {
    // days in a row with at least one arcade win (any game)
    let n = 0, key = todayKey;
    const wonOn = (k) => GAMES.some((g) => {
      const s = stats(g.id);
      return s.lastWonDay === k || (state.days[k] && Object.entries(state.days[k])
        .some(([key, v]) => key.endsWith(":" + g.id) && v && v.won));
    });
    if (!wonOn(key)) key = A.addDaysKey(key, -1);
    while (wonOn(key) && n < 400) { n++; key = A.addDaysKey(key, -1); }
    return n;
  }

  /* ---------- autocomplete (type "Za" -> Zapdos) ---------- */
  function nameGuessHTML(id, placeholder) {
    return `<div class="arc-guess-wrap">
      <input class="arc-guess-input" id="${id}" type="text" autocomplete="off"
        autocapitalize="words" spellcheck="false" placeholder="${placeholder}"
        aria-label="Guess the Pokémon" role="combobox" aria-expanded="false" aria-controls="${id}-list">
      <div class="arc-ac" id="${id}-list" role="listbox" hidden></div>
    </div>`;
  }
  function wireAutocomplete(inputId, onSubmit) {
    const input = document.getElementById(inputId);
    const list = document.getElementById(inputId + "-list");
    if (!input || !list) return;
    let items = [], active = -1;
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
    const render = () => {
      items = A.autocompleteSpecies(input.value, pool(), 8);
      if (!items.length || !input.value.trim()) { close(); return; }
      list.innerHTML = items.map((it, i) =>
        `<button type="button" role="option" class="arc-ac-item${i === active ? " active" : ""}" data-name="${esc(it.name)}">
           <span class="arc-ac-name">${esc(it.name)}</span>
           <span class="arc-ac-meta">#${it.dex}${it.types.length ? " · " + it.types.join("/") : ""}</span>
         </button>`).join("");
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      list.querySelectorAll(".arc-ac-item").forEach((b) => {
        b.addEventListener("pointerdown", (e) => { e.preventDefault(); pick(b.dataset.name); });
      });
    };
    const pick = (name) => { input.value = name; close(); onSubmit(name); };
    input.addEventListener("input", () => { active = -1; render(); });
    input.addEventListener("focus", render);
    input.addEventListener("blur", () => setTimeout(close, 150));
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (list.hidden) { render(); return; }
        active = e.key === "ArrowDown"
          ? Math.min(items.length - 1, active + 1)
          : Math.max(-1, active - 1);
        render();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (active >= 0 && items[active]) pick(items[active].name);
        else if (input.value.trim()) { const v = input.value; close(); onSubmit(v); }
      } else if (e.key === "Escape") close();
    });
  }

  /* ---------- hub ---------- */
  function statusOf(gameId) {
    const st = todayState(gameId);
    if (!st) return { label: "Not played", cls: "" };
    if (st.done) return st.won
      ? { label: "Solved" + (st.xp ? ` · +${st.xp} XP` : ""), cls: "won" }
      : { label: "Done — back tomorrow", cls: "lost" };
    return { label: "In progress", cls: "prog" };
  }
  function countdownText() {
    const ms = A.msUntilEasternMidnight();
    const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000);
    return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
  }
  const GEN_NAMES = ["Kanto","Johto","Hoenn","Sinnoh","Unova","Kalos","Alola","Galar","Paldea"];
  function genSelectorHTML() {
    const sel = new Set(state.gens);
    const preset = state.gens.length === 9 ? "all" : (state.gens.length === 1 && state.gens[0] === 1 ? "151" : "");
    return `<div class="arc-gens" role="group" aria-label="Generations you know">
      <div class="arc-gens-head"><b>Gens you know</b>
        <span class="arc-gen-presets">
          <button type="button" class="arc-preset${preset === "151" ? " on" : ""}" data-gen-preset="151">151 only</button>
          <button type="button" class="arc-preset${preset === "all" ? " on" : ""}" data-gen-preset="all">151+ · All</button>
        </span></div>
      <div class="arc-gen-chips">${A.GEN_ICONS.map((dex, i) => {
        const g = i + 1, on = sel.has(g);
        return `<button type="button" class="arc-gen-chip${on ? " on" : ""}" data-gen="${g}"
          aria-pressed="${on}" title="Gen ${g} · ${GEN_NAMES[i]}">
          <img src="${A.artworkUrl(dex)}" alt="" loading="lazy">
          <span>Gen ${g}</span><small>${GEN_NAMES[i]}</small></button>`;
      }).join("")}</div>
      <p class="hint">Puzzles only use Pokémon from the gens you pick — OG-only is fine.</p>
    </div>`;
  }
  function wireGenSelector(root) {
    root.querySelectorAll("[data-gen]").forEach((b) => b.addEventListener("click", () => {
      const g = Number(b.dataset.gen);
      const set = new Set(state.gens);
      if (set.has(g)) { if (set.size === 1) { toast("Keep at least one gen"); return; } set.delete(g); }
      else set.add(g);
      state.gens = A.normalizeGens([...set]);
      save(); render();
    }));
    root.querySelectorAll("[data-gen-preset]").forEach((b) => b.addEventListener("click", () => {
      state.gens = b.dataset.genPreset === "151" ? [1] : [...A.ALL_GENS];
      save(); render();
    }));
  }
  function renderHub(root) {
    const total = totalStreak();
    root.innerHTML = `
      <div class="arc-hub-head">
        <div><h3>Daily games</h3><p>New puzzles every midnight ET · next in <b id="arc-countdown">${countdownText()}</b></p></div>
        <div class="arc-total" title="Days in a row with an Arcade win">
          <span class="arc-streak big${total ? "" : " cold"}" style="--flame:${Math.min(1, total / 10)}">
            <img class="arc-zard" src="${A.artworkUrl(6)}" alt="" aria-hidden="true"><span class="arc-flame-num">${total}</span></span>
          <span>Arcade streak</span>
        </div>
      </div>
      ${genSelectorHTML()}
      <div class="arc-grid">
        ${GAMES.map((g) => {
          const st = statusOf(g.id);
          return `<button type="button" class="arc-card" data-arc-game="${g.id}">
            <span class="arc-card-top"><span class="arc-card-icon" aria-hidden="true">${g.icon}</span>${streakHTML(g.id)}</span>
            <b>${g.name}</b><small>${g.blurb}</small>
            <span class="arc-status ${st.cls}">${st.label}</span>
          </button>`;
        }).join("")}
      </div>
      <p class="hint">Rewards are trainer XP + streaks — no Adventure cash, so the leaderboard stays clean.</p>`;
    root.querySelectorAll("[data-arc-game]").forEach((b) =>
      b.addEventListener("click", () => { screen = b.dataset.arcGame; render(); scrollToArcadeTop(); }));
    wireGenSelector(root);
  }
  /* After finishing: offer the next unplayed game today. */
  function doneFooterHTML(gameId) {
    const doneIds = GAMES.filter((g) => { const st = todayState(g.id); return st && st.done; }).map((g) => g.id);
    const next = A.nextGameId(GAMES.map((g) => g.id), doneIds, gameId);
    if (!next) return `<div class="arc-done-nav"><p class="arc-result">🏆 All Arcade games done today — fresh puzzles at midnight ET.</p>
      <button type="button" class="btn small" data-arc-nav="hub">Back to Arcade</button></div>`;
    const g = GAMES.find((x) => x.id === next);
    return `<div class="arc-done-nav">
      <button type="button" class="btn small arc-next-game" data-arc-nav="${next}">Next game: ${g.icon} ${g.name} →</button>
      <button type="button" class="btn secondary small" data-arc-nav="hub">Back to Arcade</button>
    </div>`;
  }
  function wireDoneNav(root) {
    root.querySelectorAll("[data-arc-nav]").forEach((b) =>
      b.addEventListener("click", () => { screen = b.dataset.arcNav; render(); scrollToArcadeTop(); }));
  }

  function gameShell(root, gameId, inner) {
    const g = GAMES.find((x) => x.id === gameId);
    root.innerHTML = `
      <div class="arc-game-head">
        <button type="button" class="btn secondary small" id="arc-back">← Arcade</button>
        <h3>${g.icon} ${g.name}</h3>
        ${streakHTML(gameId, true)}
      </div>
      <div class="arc-game-body">${inner}</div>`;
    root.querySelector("#arc-back").addEventListener("click", () => { screen = "hub"; render(); scrollToArcadeTop(); });
  }
  const guessListHTML = (guesses) => guesses.length
    ? `<ul class="arc-guesses">${guesses.map((g) => `<li class="${g.ok ? "ok" : ""}">${g.ok ? "✅" : "❌"} ${esc(g.name)}</li>`).join("")}</ul>` : "";
  const revealHTML = (card, st) => `
    <div class="arc-reveal">
      <img src="${esc(cardImg(card))}" alt="${esc(card[1])}" data-img-fallback>
      <p><b>${st.won ? "🎉 It's " + esc(card[2]) + "!" : "It was " + esc(card[2])}</b><br>
      <span>${esc(card[1])} · ${esc(card[4])}${card[5] ? " · " + money(card[5]) : ""}${st.xp ? ` · +${st.xp} XP` : ""}</span></p>
    </div>`;

  /* ---------- Wordle ---------- */
  function renderWordle(root) {
    const answer = A.wordleAnswerFor(dayIndex(), wordle.answers, state.gens, sig());
    const st = dayState("wordle", () => ({ guesses: [], current: "", done: false, won: false }));
    const rows = [];
    for (let r = 0; r < 6; r++) {
      const guess = st.guesses[r] || (r === st.guesses.length && !st.done ? st.current : "");
      const scored = st.guesses[r] ? A.scoreWordle(st.guesses[r], answer) : null;
      rows.push(`<div class="arc-wrow${st.shakeRow === r ? " shake" : ""}">${[0, 1, 2, 3, 4].map((c) =>
        `<span class="arc-wtile ${scored ? scored[c] : guess[c] ? "filled" : ""}">${guess[c] || ""}</span>`).join("")}</div>`);
    }
    const keyState = {};
    for (const g of st.guesses) {
      A.scoreWordle(g, answer).forEach((s, i) => {
        const rank = { absent: 1, present: 2, correct: 3 };
        if (!keyState[g[i]] || rank[s] > rank[keyState[g[i]]]) keyState[g[i]] = s;
      });
    }
    const kb = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"].map((row, ri) =>
      `<div class="arc-krow">${ri === 2 ? `<button type="button" class="arc-key wide" data-key="ENTER">ENTER</button>` : ""}${
        [...row].map((k) => `<button type="button" class="arc-key ${keyState[k] || ""}" data-key="${k}">${k}</button>`).join("")
      }${ri === 2 ? `<button type="button" class="arc-key wide" data-key="BACK">⌫</button>` : ""}</div>`).join("");
    gameShell(root, "wordle", `
      <p class="arc-sub">Pokémon lore word of the day — species, moves, items, places, TCG terms.</p>
      <div class="arc-wgrid">${rows.join("")}</div>
      ${st.done ? `<p class="arc-result">${st.won ? `🎉 Solved in ${st.guesses.length}/6${st.xp ? ` · +${st.xp} XP` : ""}` : `The word was <b>${answer}</b>`}</p>
        <button type="button" class="btn small" id="arc-share">Copy share grid</button>${doneFooterHTML("wordle")}`
        : `<div class="arc-keyboard">${kb}</div>`}`);
    if (st.done) {
      wireDoneNav(root);
      const share = root.querySelector("#arc-share");
      if (share) share.addEventListener("click", () => {
        const grid = st.guesses.map((g) => A.scoreWordle(g, answer)
          .map((s) => s === "correct" ? "🟩" : s === "present" ? "🟨" : "⬛").join("")).join("\n");
        const text = `PokéWordle ${todayKey} ${st.won ? st.guesses.length : "X"}/6\n${grid}`;
        if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast("Share grid copied!"));
      });
      return;
    }
    const valid = new Set(wordle.guesses.split(" "));
    const press = (key) => {
      if (st.done) return;
      if (key === "BACK") st.current = st.current.slice(0, -1);
      else if (key === "ENTER") {
        if (st.current.length < 5) { toast("5 letters"); return; }
        if (!valid.has(st.current)) {
          st.shakeRow = st.guesses.length; save(); render();
          toast("Not in the word list");
          setTimeout(() => { delete st.shakeRow; save(); if (screen === "wordle") render(); }, 500);
          return;
        }
        st.guesses.push(st.current);
        const won = st.current === answer;
        st.current = "";
        if (won || st.guesses.length >= 6) finish("wordle", st, won, won ? 60 - st.guesses.length * 5 : 0);
      } else if (/^[A-Z]$/.test(key) && st.current.length < 5) st.current += key;
      save(); render();
    };
    root.querySelectorAll(".arc-key").forEach((b) =>
      b.addEventListener("click", () => press(b.dataset.key)));
    root._arcKeyHandler = (e) => {
      if (screen !== "wordle" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[a-zA-Z]$/.test(e.key)) press(e.key.toUpperCase());
      else if (e.key === "Enter") press("ENTER");
      else if (e.key === "Backspace") press("BACK");
    };
  }

  /* ---------- artwork guess games (shard / blur / zoom / silhouette) ----------
     Pokémon artwork only — no card frame, name, or text at any step.
     The card itself appears only as a bonus on the solve reveal. */
  function renderImageGame(root, gameId) {
    const pz = A.artPuzzleFor(gameId, dayIndex(), pool(), sig());
    const st = dayState(gameId, () => ({ guesses: [], done: false, won: false, startedAt: Date.now() }));
    const wrong = st.guesses.filter((g) => !g.ok).length;
    let stage = "";
    if (gameId === "blur") {
      stage = `<div class="arc-art-stage"><img class="arc-blur-img" src="${esc(pz.art)}" alt="Blurry Pokémon artwork"
        style="filter:blur(${A.blurFor(wrong, st.done)}px) saturate(1.15)"></div>`;
    } else if (gameId === "silhouette") {
      stage = `<div class="arc-art-stage silhouette"><img src="${esc(pz.art)}" alt="Silhouette of a Pokémon"
        style="filter:${st.done ? "none" : "brightness(0)"}"></div>
        <p class="hint">Who's that Pokémon?</p>`;
    } else if (gameId === "zoom") {
      const o = A.zoomOrigin(dayIndex() + A.hashStr(sig()) % 997);
      stage = `<div class="arc-art-stage zoom"><img class="arc-zoom-img" src="${esc(pz.art)}" alt="Zoomed-in Pokémon artwork detail"
        style="transform:scale(${A.zoomFor(wrong, st.done)});transform-origin:${o.x}% ${o.y}%"></div>
        <p class="hint">Extreme close-up of the Pokémon — never the face first. Each guess zooms out.</p>`;
    } else { // shard: artwork tiles, constantly moving
      const cols = 4, rowsN = 4;
      const rand = A.rng(A.hashStr("arcade:shard:" + sig() + ":" + dayIndex()));
      const tiles = [];
      for (let r = 0; r < rowsN; r++) for (let c = 0; c < cols; c++) {
        tiles.push({ c, r, dx: (rand() - 0.5) * 150, dy: (rand() - 0.5) * 150,
          rot: (rand() - 0.5) * 80, phase: rand() * Math.PI * 2, speed: 0.5 + rand() * 0.9 });
      }
      stage = `<div class="arc-art-stage shard" id="arc-shard-stage">${tiles.map((t) =>
        `<span class="arc-shard" data-dx="${t.dx}" data-dy="${t.dy}" data-rot="${t.rot}"
          data-phase="${t.phase}" data-speed="${t.speed}"
          style="left:${t.c * 25}%;top:${t.r * 25}%;background-image:url('${esc(pz.art)}');
          background-size:400% 400%;background-position:${t.c * 33.333}% ${t.r * 33.333}%"></span>`).join("")}</div>
        <p class="hint">Shards keep drifting as they assemble — guess early for more XP.</p>`;
    }
    const hints = [];
    if (!st.done && wrong >= 2 && pz.types.length) hints.push("Type: " + pz.types.join("/"));
    if (!st.done && wrong >= 4) hints.push(`Gen ${pz.gen} · dex #${pz.dex - (pz.dex % 50)}–#${pz.dex - (pz.dex % 50) + 49}`);
    const bonusCard = data.cards.find((c) => c[2] === pz.name);
    const reveal = `<div class="arc-reveal">
      <img class="arc-reveal-art" src="${esc(A.artworkUrl(pz.dex))}" alt="${esc(pz.name)}">
      <p><b>${st.won ? "🎉 It's " + esc(pz.name) + "!" : "It was " + esc(pz.name)}</b><br>
      <span>#${pz.dex} · Gen ${pz.gen}${pz.types.length ? " · " + pz.types.join("/") : ""}${st.xp ? ` · +${st.xp} XP` : ""}</span></p>
      ${bonusCard ? `<img class="arc-reveal-card" src="${esc(cardImg(bonusCard))}" alt="${esc(bonusCard[1])} card">
        <p class="hint">${esc(bonusCard[1])} · ${esc(bonusCard[4])}${bonusCard[5] ? " · " + money(bonusCard[5]) : ""}</p>` : ""}
    </div>`;
    gameShell(root, gameId, `
      ${st.done ? reveal : stage}
      ${hints.length ? `<p class="arc-hints">💡 ${hints.map(esc).join(" · ")}</p>` : ""}
      ${guessListHTML(st.guesses)}
      ${st.done ? doneFooterHTML(gameId) : `${nameGuessHTML("arc-name-input", "Who's that Pokémon? Type to search…")}
        <p class="hint">${6 - st.guesses.length} guesses left</p>`}`);
    if (st.done) wireDoneNav(root);
    if (gameId === "shard" && !st.done) startShardAnim(st);
    if (!st.done) {
      wireAutocomplete("arc-name-input", (name) => {
        const ok = A.nameMatches(name, pz.name);
        st.guesses.push({ name, ok });
        if (ok || st.guesses.length >= 6) {
          const secs = Math.round((Date.now() - (st.startedAt || Date.now())) / 1000);
          const xp = ok ? Math.max(15, 65 - st.guesses.length * 8 - (gameId === "shard" ? Math.min(20, Math.floor(secs / 10)) : 0)) : 0;
          finish(gameId, st, ok, xp);
        }
        save(); render();
      });
      const input = document.getElementById("arc-name-input");
      if (input && window.matchMedia("(pointer:fine)").matches) input.focus();
    }
  }
  function startShardAnim(st) {
    cancelAnimationFrame(shardRAF);
    const stageEl = document.getElementById("arc-shard-stage");
    if (!stageEl) return;
    const tiles = [...stageEl.querySelectorAll(".arc-shard")].map((el) => ({
      el, dx: +el.dataset.dx, dy: +el.dataset.dy, rot: +el.dataset.rot,
      phase: +el.dataset.phase, speed: +el.dataset.speed,
    }));
    const wrong = st.guesses.filter((g) => !g.ok).length;
    const reduced = typeof REDUCED_MOTION !== "undefined" && REDUCED_MOTION;
    const t0 = st.startedAt || Date.now();
    const apply = (now) => {
      const conv = A.shardConvergence(now - t0, wrong, st.done);
      for (const t of tiles) {
        const o = A.shardOffset(t, now - t0, conv, st.done);
        t.el.style.transform = `translate(${o.dx}px, ${o.dy}px) rotate(${o.rot}deg)`;
      }
    };
    if (reduced) { apply(t0 + wrong * 20000); return; }
    const tick = () => {
      if (screen !== "shard" || !document.getElementById("arc-shard-stage")) return;
      apply(Date.now()); // constant drift/orbit until solved
      shardRAF = requestAnimationFrame(tick);
    };
    tick();
  }

  /* ---------- Price Duel ---------- */
  function renderPrice(root) {
    const dexOf = new Map(data.species.map(([n], i) => [n, i + 1]));
    const genSet = new Set(state.gens);
    let cards = data.cards.filter((c) => dexOf.has(c[2]) && genSet.has(A.genOfDex(dexOf.get(c[2]))));
    if (cards.filter((c) => (c[5] || 0) > 0).length < 10) cards = data.cards;
    const rounds = A.priceRoundsFor(dayIndex(), cards, 5, sig());
    const st = dayState("price", () => ({ picks: [], done: false, won: false }));
    const round = Math.min(st.picks.length, 4);
    const [a, b] = rounds[round];
    const score = st.picks.filter((p) => p.ok).length;
    const cardBtn = (card, side) => {
      const picked = st.picks[round];
      return `<button type="button" class="arc-price-card" data-side="${side}" ${picked || st.done ? "disabled" : ""}>
        <img src="${esc(cardImg(card))}" alt="${esc(card[1])}">
        <b>${esc(card[1])}</b><small>${esc(card[4])}</small>
        ${picked || st.done ? `<span class="arc-price-val">${money(card[5])}</span>` : ""}
      </button>`;
    };
    gameShell(root, "price", `
      <p class="arc-sub">Round ${Math.min(round + 1, 5)}/5 · Score ${score} — tap the card worth more (TCGplayer market).</p>
      <div class="arc-price-vs">${cardBtn(a, 0)}<span class="arc-vs">VS</span>${cardBtn(b, 1)}</div>
      ${st.picks[round] ? `<p class="arc-result">${st.picks[round].ok ? "✅ Nailed it" : "❌ Other one"} — ${money(a[5])} vs ${money(b[5])}</p>
        ${st.done ? `<p class="arc-result">${st.won ? "🎉 You win the duel!" : "The market wins today."} ${score}/5${st.xp ? ` · +${st.xp} XP` : ""}</p>${doneFooterHTML("price")}`
          : `<button type="button" class="btn small" id="arc-next-round">Next round →</button>`}` : ""}`);
    root.querySelectorAll(".arc-price-card").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (st.picks[round] || st.done) return;
        const pick = Number(btn.dataset.side);
        const ok = (pick === 0 ? a[5] : b[5]) > (pick === 0 ? b[5] : a[5]);
        st.picks.push({ pick, ok });
        if (st.picks.length >= 5) {
          const sc = st.picks.filter((p) => p.ok).length;
          finish("price", st, sc >= 3, sc * 12);
        }
        save(); render();
      }));
    const next = root.querySelector("#arc-next-round");
    if (next) next.addEventListener("click", () => { render(); scrollToArcadeTop(); });
  }

  /* ---------- Dex Number ---------- */
  function renderDex(root) {
    const target = A.dexPuzzleFor(dayIndex(), pool(), sig());
    const st = dayState("dex", () => ({ guesses: [], done: false, won: false }));
    gameShell(root, "dex", `
      ${["art-types", "art", "art-shiny", "silhouette"].includes(target.mode) && !st.done
        ? `<div class="arc-art-stage silhouette dex-art"><img src="${esc(target.art)}" alt="Artwork clue" style="filter:${target.mode === "silhouette" || target.mode === "art-types" ? "brightness(0)" : "none"}"></div>
           <p class="arc-sub">Whose dex number is this${target.mode === "art-types" && target.types.length ? ` (${target.types.join("/")})` : ""}? 7 tries.</p>`
        : `<p class="arc-sub">What Pokédex number is <b>${esc(target.name)}</b>${target.mode === "name-types" && target.types.length ? ` (${target.types.join("/")})` : ""}? 7 tries.</p>`}
      ${st.done ? `<p class="arc-result">${st.won ? `🎉 ${esc(target.name)} is #${target.dex} — got it in ${st.guesses.length}!` : `It was ${esc(target.name)}, #${target.dex}.`}${st.xp ? ` · +${st.xp} XP` : ""}</p>${doneFooterHTML("dex")}`
        : `<div class="arc-dex-form">
            <input id="arc-dex-input" type="number" inputmode="numeric" min="1" max="1025" placeholder="Dex #">
            <button type="button" class="btn small" id="arc-dex-go">Guess</button>
          </div>`}
      <ul class="arc-guesses">${st.guesses.map((g) => {
        const h = A.dexHint(g, target.dex);
        return `<li class="${h === "correct" ? "ok" : ""}">#${g} ${h === "correct" ? "✅" : `— go ${h.dir} · ${h.band}`}</li>`;
      }).join("")}</ul>
      ${st.done ? "" : `<p class="hint">${7 - st.guesses.length} tries left</p>`}`);
    if (!st.done) {
      const go = () => {
        const v = Math.round(Number(document.getElementById("arc-dex-input").value));
        if (!v || v < 1 || v > 1025) { toast("Pick a number 1–1025"); return; }
        st.guesses.push(v);
        if (v === target.dex || st.guesses.length >= 7) {
          finish("dex", st, v === target.dex, v === target.dex ? Math.max(15, 70 - st.guesses.length * 8) : 0);
        }
        save(); render();
      };
      root.querySelector("#arc-dex-go").addEventListener("click", go);
      root.querySelector("#arc-dex-input").addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    }
  }

  /* ---------- Type Matchup ---------- */
  function renderType(root) {
    const rounds = A.typeRoundsFor(dayIndex(), 5, state.gens, sig(), pool());
    const st = dayState("type", () => ({ picks: [], done: false, won: false }));
    const round = Math.min(st.picks.length, 4);
    const q = rounds[round];
    const score = st.picks.filter((p) => p.ok).length;
    const askText = q.ask === "super" ? "super-effective against"
      : q.ask === "immune" ? "completely blocked by (no effect on)"
      : "resisted by (not very effective against)";
    gameShell(root, "type", `
      <p class="arc-sub">Round ${Math.min(round + 1, 5)}/5 · Score ${score}</p>
      <p class="arc-type-q">Which type is <b>${askText}</b>
        ${q.species ? `<b>${esc(q.species)}</b> ` : ""}<span class="arc-type-def">${q.def.map((d) => `<span class="arc-type-chip t-${d}">${d}</span>`).join("")}</span>?</p>
      <div class="arc-type-opts">${q.options.map((t) => {
        const picked = st.picks[round];
        const cls = picked ? (t === q.atk ? " right" : picked.pick === t ? " wrong" : "") : "";
        return `<button type="button" class="arc-type-opt t-${t}${cls}" data-type="${t}" ${picked || st.done ? "disabled" : ""}>${t}</button>`;
      }).join("")}</div>
      ${st.picks[round] ? `<p class="arc-result">${st.picks[round].ok ? "✅" : "❌"} ${q.atk} vs ${q.def.join("/")} = ×${q.mult}</p>
        ${st.done ? `<p class="arc-result">${st.won ? "🎉 Type master!" : "Study the chart, trainer."} ${score}/5${st.xp ? ` · +${st.xp} XP` : ""}</p>${doneFooterHTML("type")}`
          : `<button type="button" class="btn small" id="arc-next-round">Next round →</button>`}` : ""}`);
    root.querySelectorAll(".arc-type-opt").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (st.picks[round] || st.done) return;
        st.picks.push({ pick: btn.dataset.type, ok: btn.dataset.type === q.atk });
        if (st.picks.length >= 5) {
          const sc = st.picks.filter((p) => p.ok).length;
          finish("type", st, sc >= 3, sc * 12);
        }
        save(); render();
      }));
    const next = root.querySelector("#arc-next-round");
    if (next) next.addEventListener("click", () => { render(); scrollToArcadeTop(); });
  }

  /* ---------- Evolution Order ---------- */
  function renderEvolution(root) {
    const chains = A.chainsInGens(data.evolutions, data.species, state.gens);
    const puzzle = A.evolutionFor(dayIndex(), chains.length ? chains : data.evolutions, sig());
    const st = dayState("evolution", () => ({ guesses: [], tapped: [], done: false, won: false }));
    const names = puzzle.names;
    let inner = "";
    if (puzzle.variant === "order") {
      const rand = A.rng(A.hashStr("arcade:evo-shuffle:" + sig() + ":" + dayIndex() + ":" + (puzzle.shuffle || 0)));
      const shuffled = [...names];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      if (shuffled.join() === names.join()) shuffled.reverse();
      inner = `<p class="arc-sub">Tap the chain in evolution order.</p>
        <div class="arc-evo-row">${names.map((_, i) =>
          `<span class="arc-evo-slot${st.tapped[i] ? " filled" : ""}">${st.tapped[i] ? esc(st.tapped[i]) : (i + 1)}</span>${i < names.length - 1 ? '<span class="arc-evo-arrow">→</span>' : ""}`).join("")}</div>
        <div class="arc-evo-opts">${shuffled.map((n) =>
          `<button type="button" class="btn secondary small arc-evo-pick" data-name="${esc(n)}"
            ${st.tapped.includes(n) || st.done ? "disabled" : ""}>${esc(n)}</button>`).join("")}</div>
        ${st.done ? `<p class="arc-result">${st.won ? "🎉 Perfect chain!" : "Chain: " + names.map(esc).join(" → ")}${st.xp ? ` · +${st.xp} XP` : ""}</p>${doneFooterHTML("evolution")}` : ""}`;
    } else {
      const at = puzzle.at;
      const answer = puzzle.variant === "next" ? names[at + 1]
        : puzzle.variant === "prev" ? names[at - 1] : names[at]; // middle / first / last
      const shown = names.map((n, i) => {
        const isAnswer = (puzzle.variant === "next" && i === at + 1) ||
          (puzzle.variant === "prev" && i === at - 1) ||
          (["middle", "first", "last"].includes(puzzle.variant) && i === at);
        return `<span class="arc-evo-slot${isAnswer && !st.done ? " mystery" : " filled"}">${isAnswer && !st.done ? "?" : esc(n)}</span>`;
      }).join('<span class="arc-evo-arrow">→</span>');
      const prompt = puzzle.variant === "next" ? `What does ${names[at]} evolve into?`
        : puzzle.variant === "prev" ? `What evolves into ${names[at]}?`
        : puzzle.variant === "first" ? "Who starts this evolution chain?"
        : puzzle.variant === "last" ? "Who's the final evolution?"
        : "Who's the missing middle evolution?";
      inner = `<p class="arc-sub">${esc(prompt)}</p>
        <div class="arc-evo-row">${shown}</div>
        ${guessListHTML(st.guesses)}
        ${st.done ? `<p class="arc-result">${st.won ? "🎉 " + esc(answer) + "!" : "It was " + esc(answer)}${st.xp ? ` · +${st.xp} XP` : ""}</p>${doneFooterHTML("evolution")}`
          : `${nameGuessHTML("arc-name-input", "Type to search Pokémon…")}
             <p class="hint">${4 - st.guesses.length} guesses left</p>`}`;
      gameShell(root, "evolution", inner);
      if (!st.done) {
        wireAutocomplete("arc-name-input", (name) => {
          const ok = A.nameMatches(name, answer);
          st.guesses.push({ name, ok });
          if (ok || st.guesses.length >= 4) {
            finish("evolution", st, ok, ok ? Math.max(15, 55 - st.guesses.length * 8) : 0);
          }
          save(); render();
        });
      }
      return;
    }
    gameShell(root, "evolution", inner);
    root.querySelectorAll(".arc-evo-pick").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (st.done) return;
        st.tapped.push(btn.dataset.name);
        if (st.tapped.length >= names.length) {
          const ok = st.tapped.every((n, i) => n === names[i]);
          finish("evolution", st, ok, ok ? 45 : 0);
        }
        save(); render();
      }));
  }

  /* ---------- root render / midnight rollover ---------- */
  function scrollToArcadeTop() {
    const reset = () => {
      try { window.scrollTo({ top: 0, left: 0, behavior: "instant" }); } catch { window.scrollTo(0, 0); }
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
      const ae = document.activeElement;
      if (ae && ae !== document.body && ae.blur && ae.closest && ae.closest("#arcade-root") && !/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
        ae.blur();
      }
    };
    reset();
    requestAnimationFrame(reset);
    setTimeout(reset, 60);
  }
  function render() {
    const root = document.getElementById("arcade-root");
    if (!root) return;
    cancelAnimationFrame(shardRAF);
    if (!data || !wordle) {
      root.innerHTML = `<div class="empty-state">Loading the Arcade…</div>`;
      load().then(render).catch(() => {
        root.innerHTML = `<div class="empty-state">Couldn't load Arcade data — check your connection and tap Arcade again.</div>`;
      });
      return;
    }
    if (screen === "hub") renderHub(root);
    else if (screen === "wordle") renderWordle(root);
    else if (["shard", "blur", "zoom", "silhouette"].includes(screen)) renderImageGame(root, screen);
    else if (screen === "price") renderPrice(root);
    else if (screen === "dex") renderDex(root);
    else if (screen === "type") renderType(root);
    else if (screen === "evolution") renderEvolution(root);
    wireDoneNav(root);
  }
  function enter() {
    todayKey = A.easternDayKey();
    render();
    scrollToArcadeTop();
  }
  // Midnight ET rollover without reload + hub countdown tick.
  setInterval(() => {
    const key = A.easternDayKey();
    if (key !== todayKey) {
      todayKey = key;
      screen = "hub";
      if (document.body.dataset.view === "arcade") {
        render();
        toast("🌅 New Arcade day — fresh puzzles!");
      }
      return;
    }
    const cd = document.getElementById("arc-countdown");
    if (cd && document.body.dataset.view === "arcade") cd.textContent = countdownText();
  }, 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && A.easternDayKey() !== todayKey) enter();
  });
  document.addEventListener("keydown", (e) => {
    const root = document.getElementById("arcade-root");
    if (root && root._arcKeyHandler && document.body.dataset.view === "arcade" && screen === "wordle") {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      root._arcKeyHandler(e);
    }
  });

  return { enter, render, GAMES };
})();
if (typeof window !== "undefined") {
  window.Arcade = Arcade;
  window.renderArcade = Arcade.enter;
}
