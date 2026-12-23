/* Accounts, cloud saves and trainer chat (Cloudflare deployment).
   Talks to the Worker's /api/* routes. On hosts without that backend (the
   Vercel fallback) /api/health fails and everything here stays hidden, so
   guest play with localStorage keeps working exactly as before.
   All chat text is rendered with textContent — never innerHTML — so user
   input can't inject markup. */
"use strict";
const Cloud = (() => {
  const SAVE_KEYS = ["ppo-collection-v1", "ppo-adventure-v1", "ppo-player-v1", "ppo-ui-v1", "ppo-base-variant", "ppo-sound-v1", "ppo-badges-v1", "ppo-arcade-v1", "ppo-wishlist-v1", "ppo-favorites-v1"];
  const META_KEY = "ppo-cloud-v1";
  const CHAT_UI_KEY = "ppo-chat-ui-v1";
  /* Chat restored Dec 23 as a header CHAT toggle (Michael): drawer closed
     by default, polling only while open. Rate limits/masking/link-blocking
     unchanged on the server. */
  const CHAT_ENABLED = true;
  let enabled = false;
  let user = null;
  /* Server-authoritative host test flag ("king" free packs, off leaderboard). */
  function setUser(u) {
    user = u || null;
    try { if (window.PPOAnalytics) PPOAnalytics.refreshKingUI(); } catch { /* ignore */ }
    try { window.__ppoTestUnlimited = !!(user && user.testUnlimited); } catch { /* ignore */ }
    try {
      if (typeof updateStatsChip === "function") updateStatsChip();
      if (typeof renderAdventure === "function") renderAdventure(false);
      if (typeof packState !== "undefined" && packState && packState.phase === "sealed" &&
          typeof currentSet !== "undefined" && currentSet && typeof showPack === "function") showPack(currentSet);
    } catch { /* app not booted yet */ }
  }
  let lastChatId = 0;
  let pollTimer = null;
  let saving = false;
  const announced = new Set();
  const q = (s, el = document) => el.querySelector(s);
  const meta = () => { try { return JSON.parse(localStorage.getItem(META_KEY) || "{}"); } catch { return {}; } };
  const setMeta = (m) => { try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch { /* ignore */ } };

  async function api(path, opts = {}) {
    const res = await fetch(path, { credentials: "same-origin", headers: opts.body ? { "Content-Type": "application/json" } : {}, ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data: data || {} };
  }

  /* ---------- saves ---------- */
  function snapshot() {
    const keys = {};
    for (const k of SAVE_KEYS) { const v = localStorage.getItem(k); if (v != null) keys[k] = v; }
    return JSON.stringify({ v: 1, keys, at: Date.now() });
  }
  function snapHash(str) {
    // hash only the game keys (ignore the timestamp) so idle pages don't re-upload
    const o = JSON.parse(str); const s = JSON.stringify(o.keys);
    let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36) + ":" + s.length;
  }
  function hasLocalProgress() {
    try {
      const a = JSON.parse(localStorage.getItem("ppo-adventure-v1") || "null");
      const c = JSON.parse(localStorage.getItem("ppo-collection-v1") || "null");
      return !!((a && (a.packsOpened || a.spins || a.balance)) || (c && c.totalPacks));
    } catch { return false; }
  }
  function applySave(save) {
    let o;
    try { o = JSON.parse(save.data); } catch { return false; }
    if (!o || !o.keys) return false;
    for (const k of SAVE_KEYS) {
      if (o.keys[k] != null) localStorage.setItem(k, o.keys[k]); else localStorage.removeItem(k);
    }
    localStorage.removeItem("ppo-pending-pack-v1");
    setMeta({ username: user.username, version: save.version, hash: snapHash(save.data), syncedAt: Date.now() });
    return true;
  }
  /* ---------- $500 signup bonus ----------
     Server grants once per account (D1 claim); the save flag is only
     a local dedupe marker. Paths: register response, /api/me grant
     (existing accounts), or folded into a save upload. The toast
     survives the applySave reload via sessionStorage. */
  const BONUS_TOAST_KEY = "ppo-bonus-toast";
  function bonusToast(amount) {
    toastMsg("🎉 $" + (amount || 500) + " signup bonus added to your Adventure balance!");
    if (window.trackEvent) trackEvent("bonus_grant");
  }
  function queueBonusToast(amount) {
    try { sessionStorage.setItem(BONUS_TOAST_KEY, String(amount || 500)); } catch { /* ignore */ }
  }
  function showQueuedBonusToast() {
    try {
      const v = sessionStorage.getItem(BONUS_TOAST_KEY);
      if (v) { sessionStorage.removeItem(BONUS_TOAST_KEY); bonusToast(Number(v) || 500); }
    } catch { /* ignore */ }
  }
  function localAdv() {
    try { return JSON.parse(localStorage.getItem("ppo-adventure-v1") || "null"); } catch { return null; }
  }
  function saveAdvHasBonus(save) {
    try {
      const o = JSON.parse(save.data);
      const a = JSON.parse(o.keys["ppo-adventure-v1"] || "null");
      return !!(a && a.signupBonus500);
    } catch { return false; }
  }
  /* Bonus landed server-side during our upload: mirror it locally so
     the balance on screen (and the next snapshot) includes it. */
  function applyLocalBonus(amount) {
    const a = localAdv();
    if (!a || a.signupBonus500) return false;
    a.balance = Math.round(((Number(a.balance) || 0) + (amount || 500)) * 100) / 100;
    a.signupBonus500 = true;
    try { localStorage.setItem("ppo-adventure-v1", JSON.stringify(a)); } catch { return false; }
    if (typeof window.__ppoReloadState === "function") window.__ppoReloadState();
    bonusToast(amount);
    return true;
  }
  /* /api/me (boot + login): if the server just granted, the save it
     returns already carries the $500 — reconcile applies it. Queue
     the toast so it shows after any reload. Edge: a pagehide-beacon
     upload applied the bonus and bumped the version optimistically,
     so meta.version already equals the server's while local state
     lacks the flag — server save wins outright there, otherwise the
     next autosave would upload the bonus away. */
  function handleMeBonus(meData) {
    if (!meData || !meData.save) return false;
    if (meData.bonusGranted) queueBonusToast(meData.bonusAmount);
    const m = meta();
    if (meData.bonusApplied && saveAdvHasBonus(meData.save) &&
        !(localAdv() && localAdv().signupBonus500) &&
        m.username === user.username && m.version === meData.save.version) {
      applySave(meData.save);
      if (!meData.bonusGranted) queueBonusToast(meData.bonusAmount);
      toastMsg("🎉 $" + (meData.bonusAmount || 500) + " signup bonus added — reloading…");
      setTimeout(() => location.reload(), 600);
      return true;
    }
    return false;
  }
  let reconciling = false;
  /* Ordered save queue: uploads run one at a time, each snapshotting the
     LATEST local state when its turn comes. The old code silently dropped
     an upload while another was in flight, so a stale snapshot could land
     after a sale and roll it back. flushSave() awaits the whole queue —
     the calendar claim uses it so the reward always lands on top of the
     newest save. */
  let saveChain = Promise.resolve();
  let lastSaveOk = true;
  function uploadSave(force = false) {
    const run = () => uploadSaveNow(force);
    const p = saveChain.then(run, run);
    saveChain = p.catch(() => {});
    return p;
  }
  async function flushSave() {
    if (!user) return true;
    await uploadSave(true);
    return lastSaveOk;
  }
  let refreshing = false; // market trade landed server-side; don't upload the pre-trade snapshot over it
  async function uploadSaveNow(force = false) {
    if (!user) { lastSaveOk = true; return true; }
    if (refreshing) { lastSaveOk = true; return true; }
    if (reconciling || confirmPending) { lastSaveOk = false; return false; }
    const data = snapshot();
    const h = snapHash(data);
    const m = meta();
    if (!force && m.username === user.username && m.hash === h) { lastSaveOk = true; return true; }
    saving = true;
    setStatus("Saving…");
    try {
      const r = await api("/api/save", { method: "PUT", body: { data, baseVersion: m.username === user.username ? (m.version ?? null) : null, force } });
      if (r.ok) {
        // pending signup bonus folded into that upload server-side:
        // mirror locally, then hash the post-bonus snapshot
        const hash = r.data.bonusGranted && applyLocalBonus(r.data.bonusAmount) ? snapHash(snapshot()) : h;
        setMeta({ username: user.username, version: r.data.version, hash, syncedAt: Date.now() });
        setStatus("Saved to cloud ✓"); lastSaveOk = true; return true;
      }
      if (r.status === 409) { lastSaveOk = false; await resolveConflict(!!r.data.marketRollback); return lastSaveOk; }
      setStatus(r.data.error || "Cloud save failed — will retry");
      lastSaveOk = false; return false;
    } catch { setStatus("Offline — will retry"); lastSaveOk = false; return false; }
    finally { saving = false; }
  }
  async function resolveConflict(marketRollback = false) {
    if (confirmPending) return;
    const r = await api("/api/save");
    const s = r.data.save;
    if (!s) return uploadSaveNow(true);
    if (marketRollback) { // settled trades live in the cloud save; never offer to overwrite them
      applySave(s);
      toastMsg("Market trades synced from the cloud — reloading…");
      setTimeout(() => location.reload(), 500);
      return;
    }
    const when = new Date(s.updatedAt).toLocaleString();
    const useCloud = await confirmBox("Progress changed on another device",
      "Your cloud save was updated " + when + ". Load that progress here? Choosing ‘Keep this device’ overwrites the cloud with what's on this screen.",
      "Load cloud save", "Keep this device");
    if (useCloud) { applySave(s); location.reload(); }
    else { setMeta({ ...meta(), username: user.username, version: s.version }); saving = false; await uploadSaveNow(true); }
  }
  /* Signing out gives a fresh guest: the account's progress stays in the cloud, this browser forgets it. */
  function resetToGuest() {
    const keep = new Set(["ppo-sound-v1"]);
    for (const k of SAVE_KEYS) if (!keep.has(k)) localStorage.removeItem(k);
    for (const k of ["ppo-pending-pack-v1", "ppo-login-cal-v1", META_KEY]) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
    try { sessionStorage.removeItem("ppo-cal-testdate"); } catch { /* ignore */ }
  }
  /* After sign-in: pull the cloud save down (if newer) or push this device up. */
  async function reconcile(save, freshAccount) {
    if (reconciling) return;
    reconciling = true;
    try { await reconcileInner(save, freshAccount); } finally { reconciling = false; }
  }
  async function reconcileInner(save, freshAccount) {
    const m = meta();
    if (!save) { reconciling = false; await uploadSave(true); reconciling = true; return; }
    if (freshAccount) {
      // brand-new account: the server save (guest progress + $500
      // signup bonus, or the fresh default) is authoritative — never
      // upload local state over it
      applySave(save);
      toastMsg("Welcome, " + user.username + " — loading your account…");
      setTimeout(() => location.reload(), 700);
      return;
    }
    if (m.username === user.username && m.version === save.version) { reconciling = false; await uploadSave(); reconciling = true; return; }
    const localDirty = m.username === user.username ? m.hash !== snapHash(snapshot()) : (!freshAccount && hasLocalProgress());
    if (localDirty && m.username !== user.username) {
      const useCloud = await confirmBox("Load your saved progress?",
        "This browser has guest progress too. Load your account's save (last saved " + new Date(save.updatedAt).toLocaleString() + ")? Choosing ‘Keep this device’ replaces the account save with this browser's progress.",
        "Load account save", "Keep this device");
      if (!useCloud) { setMeta({ username: user.username, version: save.version }); reconciling = false; await uploadSave(true); reconciling = true; return; }
    } else if (localDirty) { await resolveConflict(); return; }
    applySave(save);
    toastMsg("Welcome back, " + user.username + " — loading your saved progress…");
    setTimeout(() => location.reload(), 700);
  }


  /* ---------- guest save prompt + backup export/import ---------- */
  const GUEST_PROMPT_KEY = "ppo-guest-prompt-day";
  const localDay = () => { const d = new Date(); return d.getFullYear() + "-" +
    String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  /* After a first $50+ pull or first wheel spin, guests get ONE gentle
     prompt per day max: their progress lives only in this browser.
     One tap into the existing register (bring-progress) flow. */
  function maybeGuestSavePrompt(reason) {
    if (!enabled || user) return;
    try { if (localStorage.getItem(GUEST_PROMPT_KEY) === localDay()) return; } catch { return; }
    setTimeout(() => {
      if (user) return;
      try {
        if (localStorage.getItem(GUEST_PROMPT_KEY) === localDay()) return;
        localStorage.setItem(GUEST_PROMPT_KEY, localDay());
      } catch { return; }
      openModal((b) => {
        const t = el("h3", "am-title", "Save your progress"); t.id = "am-title";
        b.append(t, el("p", "am-text",
          (reason === "spin" ? "Nice spin! " : "Big pull! ") +
          "You're playing as a guest, so your binder, Adventure cash and cards live only in this browser — " +
          "if its data is cleared, everything is gone. Create a free account — this exact progress comes with you, plus a $500 signup bonus."));
        const row = el("div", "am-row");
        const save = el("button", "btn", "Save my progress");
        save.onclick = () => authForm("register");
        const later = el("button", "btn secondary", "Not now");
        later.onclick = () => closeModal();
        row.append(save, later); b.append(row);
        const exp = el("button", "btn ghost", "Or export a backup file instead");
        exp.onclick = () => { closeModal(); exportBackup(); };
        const row2 = el("div", "am-row"); row2.append(exp); b.append(row2);
      });
    }, 1400);
  }
  function backupObject() {
    const keys = {};
    for (const k of SAVE_KEYS) { const v = localStorage.getItem(k); if (v != null) keys[k] = v; }
    return window.PPOBackup ? PPOBackup.makeBackup(keys) : { format: "ripbooster-backup", version: 1, exportedAt: Date.now(), keys };
  }
  function exportBackup() {
    const text = JSON.stringify(backupObject());
    try {
      const blob = new Blob([text], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "ripbooster-backup-" + localDay() + ".json";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch { /* fall through to clipboard */ }
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(text).catch(() => {});
    toastMsg("Backup exported — file downloaded and code copied. Keep it somewhere safe.");
  }
  async function applyBackup(text) {
    const v = window.PPOBackup ? PPOBackup.validateBackup(text)
      : { ok: false, error: "Backup tools didn't load — reload and try again." };
    if (!v.ok) { toastMsg(v.error); return false; }
    const when = v.exportedAt ? new Date(v.exportedAt).toLocaleString() : "an unknown date";
    const go = await confirmBox("Import this backup?",
      "Backup from " + when + " replaces ALL progress on this device" +
      (user ? " and in your account's cloud save" : "") +
      ". This can't be undone — export your current save first if you're unsure.",
      "Import backup", "Keep my progress");
    if (!go) return false;
    for (const k of SAVE_KEYS) {
      if (v.keys[k] != null) localStorage.setItem(k, v.keys[k]); else localStorage.removeItem(k);
    }
    try { localStorage.removeItem("ppo-pending-pack-v1"); } catch { /* ignore */ }
    if (user) await uploadSave(true);
    toastMsg("Backup imported — reloading…");
    setTimeout(() => location.reload(), 600);
    return true;
  }
  function importBackup() {
    openModal((b) => {
      const t = el("h3", "am-title", "Import a backup"); t.id = "am-title";
      b.append(t, el("p", "am-text",
        "Pick a backup file you exported earlier, or paste a backup code. It replaces all progress on this device" +
        (user ? " and in your cloud save" : "") + " after you confirm."));
      const file = el("input"); file.type = "file"; file.accept = ".json,application/json,text/plain";
      file.setAttribute("aria-label", "Backup file");
      file.onchange = async () => {
        const f = file.files && file.files[0]; if (!f) return;
        closeModal(); applyBackup(await f.text());
      };
      const area = el("textarea", "am-textarea");
      area.placeholder = "…or paste backup code here"; area.rows = 4;
      area.setAttribute("aria-label", "Backup code");
      const row = el("div", "am-row");
      const go = el("button", "btn", "Import pasted code");
      go.onclick = () => { const text = area.value.trim(); if (text) { closeModal(); applyBackup(text); } };
      const cancel = el("button", "btn secondary", "Cancel");
      cancel.onclick = () => closeModal();
      row.append(go, cancel);
      b.append(file, area, row);
    });
  }

  /* ---------- small UI helpers ---------- */
  function toastMsg(t) { if (typeof toast === "function") toast(t); }
  function setStatus(t) { const el = q("#acct-status"); if (el) el.textContent = t; }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function modal() {
    let m = q("#auth-modal");
    if (!m) {
      m = el("div"); m.id = "auth-modal"; m.hidden = true;
      m.innerHTML = '<div class="am-backdrop" data-close></div><div class="am-card" role="dialog" aria-modal="true" aria-labelledby="am-title"><button class="am-x" data-close aria-label="Close">×</button><div id="am-body"></div></div>';
      document.body.appendChild(m);
      m.addEventListener("click", (e) => { if (e.target.hasAttribute("data-close")) closeModal(); });
      document.addEventListener("keydown", (e) => { if (!m.hidden && e.key === "Escape") closeModal(); });
    }
    return m;
  }
  function openModal(build) {
    const m = modal(); const body = q("#am-body", m);
    body.replaceChildren(); build(body);
    m.hidden = false; document.body.classList.add("modal-open");
    const f = body.querySelector("input,button"); if (f) setTimeout(() => f.focus(), 30);
  }
  function closeModal() { const m = modal(); m.hidden = true; document.body.classList.remove("modal-open"); }
  let confirmPending = null; // one merge/conflict prompt at a time (re-login used to stack two)
  function confirmBox(title, text, yes, no) {
    if (confirmPending) return confirmPending;
    confirmPending = new Promise((resolve) => {
      openModal((b) => {
        b.append(el("h3", "am-title", title)); b.lastChild.id = "am-title";
        b.append(el("p", "am-text", text));
        const row = el("div", "am-row");
        const y = el("button", "btn", yes), n = el("button", "btn secondary", no);
        y.onclick = () => { confirmPending = null; closeModal(); resolve(true); }; n.onclick = () => { confirmPending = null; closeModal(); resolve(false); };
        row.append(y, n); b.append(row);
      });
    });
    return confirmPending;
  }
  function field(label, type, name, attrs = {}) {
    const w = el("label", "am-field"); w.append(el("span", null, label));
    const i = el("input"); i.type = type; i.name = name; Object.assign(i, attrs); w.append(i); return w;
  }
  function authForm(mode = "register") {
    openModal((b) => {
      // Form switcher, not a tablist (no tabpanels): group + aria-pressed.
      const tabs = el("div", "am-tabs"); tabs.setAttribute("role", "group"); tabs.setAttribute("aria-label", "Account");
      const tReg = el("button", "am-tab" + (mode === "register" ? " active" : ""), "Create account");
      const tIn = el("button", "am-tab" + (mode === "login" ? " active" : ""), "Sign in");
      tReg.setAttribute("aria-pressed", mode === "register" ? "true" : "false");
      tIn.setAttribute("aria-pressed", mode === "login" ? "true" : "false");
      tReg.onclick = () => authForm("register"); tIn.onclick = () => authForm("login");
      tabs.append(tReg, tIn);
      const ball = el("div", "am-ball"); ball.setAttribute("aria-hidden", "true");
      const title = el("h3", "am-title", mode === "register" ? "Save your progress" : "Welcome back, trainer"); title.id = "am-title";
      const sub = el("p", "am-text", mode === "register" ? "Pick a username and password — new accounts get $500 Adventure cash free to start. Your binder, cash, cards, quests and stats sync to every device. Add an email so you can reset your password if you forget it." : "Sign in to load your saved binder and Adventure run.");
      const form = el("form", "am-form"); form.noValidate = true;
      form.append(field("Username", "text", "username", { autocomplete: "username", maxLength: 20, minLength: 3, required: true, spellcheck: false, autocapitalize: "off" }));
      form.append(field("Password", "password", "password", { autocomplete: mode === "register" ? "new-password" : "current-password", minLength: 8, maxLength: 128, required: true }));
      if (mode === "register") {
        form.append(field("Email (for password recovery)", "email", "email", { autocomplete: "email", maxLength: 120, placeholder: "you@example.com" }));
        form.append(el("p", "am-hint", "Optional, but without it a forgotten password can't be reset by email."));
        if (hasLocalProgress()) {
          const c = el("label", "am-check"); const cb = el("input"); cb.type = "checkbox"; cb.name = "bring"; cb.checked = true;
          c.append(cb, el("span", null, "Bring this browser's progress into my new account")); form.append(c);
        }
      }
      const msg = el("p", "am-error"); msg.setAttribute("role", "alert");
      const submit = el("button", "btn am-submit", mode === "register" ? "Create account" : "Sign in"); submit.type = "submit";
      form.append(msg, submit);
      if (mode === "login") {
        const forgot = el("button", "btn ghost am-forgot", "Forgot password?");
        forgot.type = "button";
        forgot.onclick = () => forgotForm();
        form.append(forgot);
      }
      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const username = String(fd.get("username") || "").trim();
        const password = String(fd.get("password") || "");
        msg.textContent = "";
        if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,19}$/.test(username)) { msg.textContent = "Usernames are 3–20 letters, numbers, _ . or -."; return; }
        if (mode === "register" && window.PPOFilter && !window.PPOFilter.usernameIsClean(username)) { msg.textContent = "That username isn't allowed — please choose another."; return; }
        if (password.length < 8) { msg.textContent = "Passwords need at least 8 characters."; return; }
        submit.disabled = true; submit.textContent = mode === "register" ? "Creating…" : "Signing in…";
        const body = { username, password };
        let regDecision = null;
        if (mode === "register") {
          body.email = String(fd.get("email") || "").trim();
          const bringChecked = !!fd.get("bring");
          regDecision = window.PPOProgress
            ? PPOProgress.registrationDecision({ bringChecked, hasLocalProgress: hasLocalProgress() })
            : { uploadSave: bringChecked, seedCalendar: bringChecked, clearLocal: !bringChecked && hasLocalProgress() };
          if (regDecision.uploadSave) body.save = snapshot();
          if (regDecision.seedCalendar) {
            // guest daily state travels with the save, so the server
            // calendar can't reset to Day 1 and hand out an extra spin
            try {
              const cal = JSON.parse(localStorage.getItem("ppo-login-cal-v1") || "null");
              const adv = JSON.parse(localStorage.getItem("ppo-adventure-v1") || "null");
              if (cal && (cal.last || cal.next)) body.calendar = { last: cal.last || null, next: cal.next || 1, bonusSpins: adv ? adv.bonusSpins || 0 : 0 };
            } catch { /* no guest calendar to seed */ }
          }
        }
        const r = await api(mode === "register" ? "/api/register" : "/api/login", { method: "POST", body });
        submit.disabled = false; submit.textContent = mode === "register" ? "Create account" : "Sign in";
        if (!r.ok) { msg.textContent = r.data.error || "Something went wrong — try again."; return; }
        setUser(r.data.user);
        if (window.trackEvent) trackEvent(mode === "register" ? "signup" : "login");
        closeModal(); renderAccount(); renderChatForm();
        setTimeout(() => { if (window.PPOBadges) window.PPOBadges.sync(); if (window.PPOLogin) window.PPOLogin.sync(); }, 1500);
        if (mode === "register") {
          if (regDecision && regDecision.clearLocal) {
            // Opted out of bringing progress: true fresh start. Clear the
            // browser save too so it can't resurrect into the account on
            // the next sync, and never upload it.
            resetToGuest();
          }
          /* The server stored a save carrying the $500 signup bonus
             (guest progress + $500, or a fresh default). Pull it down
             through the normal reconcile so local state matches. */
          if (r.data.bonus && r.data.bonus.granted) queueBonusToast(r.data.bonus.amount);
          const me = await api("/api/me");
          if (me.data && me.data.save) {
            if (handleMeBonus(me.data)) return;
            await reconcile(me.data.save, true);
            showQueuedBonusToast();
          } else {
            setMeta({ username: user.username, version: r.data.save ? r.data.save.version : null });
            toastMsg("Account created — your progress now saves to the cloud.");
            showQueuedBonusToast();
          }
        } else {
          const me = await api("/api/me");
          toastMsg("Signed in as " + user.username);
          if (handleMeBonus(me.data)) return;
          await reconcile(me.data.save, false);
          showQueuedBonusToast();
        }
      };
      b.append(ball, tabs, title, sub, form, el("p", "hint lc-guest-note", "🎁 New accounts start with $500 Adventure cash, plus a daily login calendar with free spins, cash and a Lucky Charm."));
    });
  }
  /* ---------- password recovery ---------- */
  function forgotForm() {
    openModal((b) => {
      const t = el("h3", "am-title", "Forgot password?"); t.id = "am-title";
      b.append(el("div", "am-ball"), t,
        el("p", "am-text", "Enter your username or the email on your account. If the account has an email on file, we'll send a one-time reset link (expires in 1 hour)."));
      const form = el("form", "am-form"); form.noValidate = true;
      form.append(field("Username or email", "text", "identifier",
        { autocomplete: "username", maxLength: 120, required: true, spellcheck: false, autocapitalize: "off" }));
      const msg = el("p", "am-error"); msg.setAttribute("role", "alert");
      const submit = el("button", "btn am-submit", "Send reset link"); submit.type = "submit";
      const back = el("button", "btn secondary", "Back to sign in"); back.type = "button";
      back.onclick = () => authForm("login");
      form.append(msg, submit, back);
      form.onsubmit = async (e) => {
        e.preventDefault();
        const identifier = String(new FormData(form).get("identifier") || "").trim();
        if (!identifier) { msg.textContent = "Enter your username or email."; return; }
        submit.disabled = true; submit.textContent = "Sending…";
        const r = await api("/api/password/forgot", { method: "POST", body: { identifier } });
        submit.disabled = false; submit.textContent = "Send reset link";
        // Same answer whatever the server found — never reveal whether
        // the account exists or has an email on file.
        msg.className = "am-text";
        msg.textContent = r.data.delivery === "unavailable"
          ? "Email reset isn't switched on yet. If you're locked out, ask the host (king) for a reset link — and add a recovery email once you're back in."
          : (r.data.message || "If that matches an account with an email on file, a reset link is on its way.");
      };
      b.append(form);
    });
  }
  /* Landing page for /#reset=TOKEN links (emailed or host-issued). */
  function resetForm(token) {
    openModal((b) => {
      const t = el("h3", "am-title", "Set a new password"); t.id = "am-title";
      const sub = el("p", "am-text", "Checking your reset link…");
      b.append(el("div", "am-ball"), t, sub);
      const form = el("form", "am-form"); form.noValidate = true;
      form.append(field("New password", "password", "password",
        { autocomplete: "new-password", minLength: 8, maxLength: 128, required: true }));
      form.append(field("Repeat new password", "password", "password2",
        { autocomplete: "new-password", minLength: 8, maxLength: 128, required: true }));
      const msg = el("p", "am-error"); msg.setAttribute("role", "alert");
      const submit = el("button", "btn am-submit", "Set new password"); submit.type = "submit";
      form.append(msg, submit);
      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const password = String(fd.get("password") || "");
        if (password.length < 8) { msg.textContent = "Passwords need at least 8 characters."; return; }
        if (password !== String(fd.get("password2") || "")) { msg.textContent = "Those passwords don't match."; return; }
        submit.disabled = true; submit.textContent = "Saving…";
        const r = await api("/api/password/reset", { method: "POST", body: { token, newPassword: password } });
        submit.disabled = false; submit.textContent = "Set new password";
        if (!r.ok) { msg.textContent = r.data.error || "Couldn't reset — try again."; return; }
        try { history.replaceState(null, "", location.pathname + location.search); } catch { /* ignore */ }
        if (user) { setUser(null); renderAccount(); renderChatForm(); } // reset signs out everywhere
        toastMsg("Password updated — sign in with your new one.");
        authForm("login");
      };
      b.append(form);
      api("/api/password/reset/validate", { method: "POST", body: { token } }).then((r) => {
        if (r.ok) sub.textContent = "Choose a new password for " + r.data.username + ". This link works once.";
        else { sub.textContent = r.data.error || "That reset link is invalid or has expired."; submit.disabled = true; }
      }).catch(() => { sub.textContent = "Choose a new password. This link works once."; });
    });
  }
  function changePasswordFlow() {
    openModal((b) => {
      const t = el("h3", "am-title", "Change password"); t.id = "am-title";
      b.append(t, el("p", "am-text", "Other devices will be signed out. This one stays signed in."));
      const form = el("form", "am-form"); form.noValidate = true;
      form.append(field("Current password", "password", "current",
        { autocomplete: "current-password", required: true }));
      form.append(field("New password", "password", "password",
        { autocomplete: "new-password", minLength: 8, maxLength: 128, required: true }));
      form.append(field("Repeat new password", "password", "password2",
        { autocomplete: "new-password", minLength: 8, maxLength: 128, required: true }));
      const msg = el("p", "am-error"); msg.setAttribute("role", "alert");
      const submit = el("button", "btn am-submit", "Change password"); submit.type = "submit";
      const cancel = el("button", "btn secondary", "Cancel"); cancel.type = "button";
      cancel.onclick = () => accountPanel();
      form.append(msg, submit, cancel);
      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const currentPassword = String(fd.get("current") || "");
        const newPassword = String(fd.get("password") || "");
        if (newPassword.length < 8) { msg.textContent = "Passwords need at least 8 characters."; return; }
        if (newPassword !== String(fd.get("password2") || "")) { msg.textContent = "Those passwords don't match."; return; }
        submit.disabled = true; submit.textContent = "Changing…";
        const r = await api("/api/account/password", { method: "POST", body: { currentPassword, newPassword } });
        submit.disabled = false; submit.textContent = "Change password";
        if (!r.ok) { msg.textContent = r.data.error || "Couldn't change — try again."; return; }
        closeModal(); toastMsg("Password changed ✓ Other devices signed out.");
      };
      b.append(form);
    });
  }
  function emailFlow() {
    openModal((b) => {
      const t = el("h3", "am-title", "Recovery email"); t.id = "am-title";
      b.append(t, el("p", "am-text", user.email
        ? "Password reset links go to " + user.email + ". Enter a new address (or leave blank to remove it) and your password to confirm."
        : "No email on file — if you forget your password, there's no way to email you a reset link. Add one for password recovery."));
      const form = el("form", "am-form"); form.noValidate = true;
      form.append(field("Email", "email", "email",
        { autocomplete: "email", maxLength: 120, placeholder: "you@example.com", value: user.email || "" }));
      form.append(field("Password", "password", "password",
        { autocomplete: "current-password", required: true }));
      const msg = el("p", "am-error"); msg.setAttribute("role", "alert");
      const submit = el("button", "btn am-submit", "Save email"); submit.type = "submit";
      const cancel = el("button", "btn secondary", "Cancel"); cancel.type = "button";
      cancel.onclick = () => accountPanel();
      form.append(msg, submit, cancel);
      form.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        submit.disabled = true; submit.textContent = "Saving…";
        const r = await api("/api/account/email", { method: "POST",
          body: { email: String(fd.get("email") || "").trim(), password: String(fd.get("password") || "") } });
        submit.disabled = false; submit.textContent = "Save email";
        if (!r.ok) { msg.textContent = r.data.error || "Couldn't save — try again."; return; }
        setUser({ ...user, email: r.data.email });
        closeModal();
        toastMsg(r.data.email ? "Recovery email saved ✓" : "Recovery email removed.");
      };
      b.append(form);
    });
  }
  function accountPanel() {
    openModal((b) => {
      const t = el("h3", "am-title", user.username); t.id = "am-title";
      const m = meta();
      b.append(el("div", "am-avatar", user.username.slice(0, 1).toUpperCase()), t,
        el("p", "am-text", "Signed in. Your binder, Adventure run, quests and settings sync automatically."),
        el("p", "am-sub", m.syncedAt ? "Last cloud save: " + new Date(m.syncedAt).toLocaleString() : "Not saved yet"));
      // Badge shelf lives on the Binder page only (equipped badge = avatar).
      const row = el("div", "am-row");
      const s = el("button", "btn", "Save now"); s.onclick = async () => { await uploadSave(true); closeModal(); toastMsg("Saved to the cloud ✓"); };
      const o = el("button", "btn secondary", "Sign out");
      o.onclick = async () => {
        await uploadSave();
        const synced = meta().hash === snapHash(snapshot());
        if (!synced) {
          closeModal();
          const go = await confirmBox("Latest progress not saved yet", "Your newest progress hasn't reached the cloud (you may be offline). Sign out anyway? Anything unsaved will be lost.", "Sign out anyway", "Stay signed in");
          if (!go) return;
        }
        await api("/api/logout", { method: "POST" });
        setUser(null); resetToGuest(); closeModal();
        toastMsg("Signed out — starting a fresh guest game.");
        setTimeout(() => location.reload(), 500);
      };
      row.append(seeCalendarBtn(), s, o); b.append(row);
      const secRow = el("div", "am-row");
      const emB = el("button", "btn secondary",
        user.email ? "✉️ Recovery email: " + user.email : "✉️ Add recovery email");
      emB.onclick = () => emailFlow();
      const pwB = el("button", "btn secondary", "🔑 Change password");
      pwB.onclick = () => changePasswordFlow();
      secRow.append(emB, pwB); b.append(secRow);
      if (!user.email) b.append(el("p", "am-hint",
        "No recovery email on file — add one so a forgotten password can be reset."));
      const backupRow = el("div", "am-row");
      const expB = el("button", "btn secondary", "Export backup");
      expB.onclick = () => exportBackup();
      const impB = el("button", "btn secondary", "Import backup");
      impB.onclick = () => importBackup();
      backupRow.append(expB, impB); b.append(backupRow);
      const del = el("button", "btn ghost danger", "Delete account");
      del.onclick = () => deleteAccountFlow();
      const delRow = el("div", "am-row"); delRow.append(del); b.append(delRow);
    });
  }
  function deleteAccountFlow() {
    openModal((b) => {
      const t = el("h3", "am-title", "Delete account?"); t.id = "am-title";
      b.append(t, el("p", "am-text",
        "This permanently deletes your account, cloud save, badges, calendar and chat messages. " +
        "This browser's local progress is cleared too. Enter your password to confirm."));
      const form = el("form", "am-form"); form.noValidate = true;
      form.append(field("Password", "password", "password", { autocomplete: "current-password", required: true }));
      const msg = el("p", "am-error"); msg.setAttribute("role", "alert");
      const submit = el("button", "btn am-submit danger-solid", "Delete my account"); submit.type = "submit";
      const cancel = el("button", "btn secondary", "Keep my account"); cancel.type = "button";
      cancel.onclick = () => accountPanel();
      form.append(msg, submit, cancel);
      form.onsubmit = async (e) => {
        e.preventDefault();
        const password = String(new FormData(form).get("password") || "");
        submit.disabled = true;
        const r = await api("/api/account", { method: "DELETE", body: { password } });
        submit.disabled = false;
        if (!r.ok) { msg.textContent = r.data.error || "Couldn't delete — try again."; return; }
        setUser(null); resetToGuest(); closeModal();
        toastMsg("Account deleted — starting a fresh guest game.");
        setTimeout(() => location.reload(), 500);
      };
      b.append(form);
    });
  }
  function renderAccount() {
    const btn = q("#account-btn");
    if (!btn) return;
    btn.hidden = !enabled;
    btn.replaceChildren();
    if (user) {
      btn.append(el("span", "acct-avatar", user.username.slice(0, 1).toUpperCase()), el("span", "acct-name", user.username));
      btn.setAttribute("aria-label", "Account: " + user.username);
      btn.classList.add("signed-in");
    } else {
      btn.append(el("span", "acct-avatar guest", "👤"), el("span", "acct-name", "Sign in / Register"));
      btn.setAttribute("aria-label", "Sign in or create an account");
      btn.classList.remove("signed-in");
    }
    const cta = q("#cloud-cta");
    if (cta) cta.hidden = !enabled || !!user;
    if (window.PPOAvatar) window.PPOAvatar.render();
  }

  /* ---------- chat ---------- */
  const COLORS = ["#ffcb05", "#7ae7ff", "#ff8ad8", "#37d67a", "#ff9f43", "#a78bfa", "#5eead4", "#f87171"];
  const colorFor = (n) => { let h = 0; for (const c of String(n)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
  function timeAgo(t) { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? "now" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d"; }
  function renderMsg(m) {
    const li = el("li", "chat-msg " + (m.kind === "hit" ? "hit" : m.kind === "grade" ? "hit grade-msg" : m.kind === "badge" ? "hit badge-msg" : "talk"));
    li.dataset.id = m.id;
    if (m.kind === "hit" || m.kind === "grade") {
      if (m.meta && m.meta.image && /^https:\/\/(assets\.tcgdex\.net|tcgplayer-cdn\.tcgplayer\.com|images\.pokemontcg\.io)\//.test(m.meta.image)) {
        const img = el("img", "chat-thumb"); img.src = m.meta.image; img.alt = ""; img.loading = "lazy"; img.onerror = () => img.remove(); li.append(img);
      }
      const b = el("div", "chat-body"); if (m.badge && window.PPOBadges) { const bh = window.PPOBadges.html(m.badge, "mini"); if (bh) b.insertAdjacentHTML("beforeend", bh); }
      b.append(el("span", "chat-hit-tag" + (m.kind === "grade" ? " chat-slab-tag" : ""),
        m.kind === "grade" ? "♛ SLAB" : "BIG HIT"), el("span", "chat-text", m.text));
      if (m.requestable && !(user && m.user === user.username)) {
        const req = el("button", "chat-request-buy", "Request to buy");
        req.type = "button";
        req.onclick = () => {
          if (!user) { authForm("register"); return; }
          if (window.fmRequestToBuy) window.fmRequestToBuy(m);
        };
        b.append(req);
      }
      li.append(b);
    } else if (m.kind === "badge") {
      const b = el("div", "chat-body");
      const sid = m.meta && m.meta.setId;
      if (sid && window.PPOBadges) { const bh = window.PPOBadges.html(sid, "mini"); if (bh) b.insertAdjacentHTML("beforeend", bh); }
      b.append(el("span", "chat-badge-tag", "BADGE"), el("span", "chat-text", m.text)); li.append(b);
    } else {
      const b = el("div", "chat-body");
      if (m.badge && window.PPOBadges) { const bh = window.PPOBadges.html(m.badge, "mini"); if (bh) b.insertAdjacentHTML("beforeend", bh); }
      const who = el("b", "chat-user", m.user || "?"); who.style.color = colorFor(m.user || "?");
      b.append(who, el("span", "chat-text", m.text)); li.append(b);
    }
    li.append(el("time", "chat-time", timeAgo(m.at)));
    return li;
  }
  function chatOpen() { const c = q("#chat"); return c && c.classList.contains("open"); }
  function setChatOpen(open) {
    const c = q("#chat"); if (!c) return;
    c.classList.toggle("open", open);
    c.hidden = !open;
    q("#chat-toggle").setAttribute("aria-expanded", open ? "true" : "false");
    const head = q("#header-chat");
    if (head) { head.setAttribute("aria-expanded", open ? "true" : "false"); head.classList.toggle("on", open); }
    try { localStorage.setItem(CHAT_UI_KEY, open ? "open" : "closed"); } catch { /* ignore */ }
    if (open) { q("#chat-unread").hidden = true; q("#chat-unread").textContent = "0"; scrollChat(true); schedulePoll(0); }
    else clearTimeout(pollTimer); // no polling while closed
  }
  function scrollChat(force) {
    const list = q("#chat-list"); if (!list) return;
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    if (force || near) list.scrollTop = list.scrollHeight;
  }
  async function poll() {
    if (!CHAT_ENABLED || !enabled || !chatOpen()) return; // closed = no polling
    try {
      const r = await api("/api/chat" + (lastChatId ? "?after=" + lastChatId : ""));
      if (r.ok && Array.isArray(r.data.messages)) {
        const list = q("#chat-list");
        let added = 0;
        for (const m of r.data.messages) {
          if (m.id <= lastChatId) continue;
          lastChatId = m.id; list.append(renderMsg(m)); added++;
          const prev = q("#chat-preview"); if (prev) prev.textContent = (m.kind === "hit" || m.kind === "grade") ? "✨ " + m.text : (m.user || "") + ": " + m.text;
        }
        while (list.children.length > 120) list.firstChild.remove();
        if (added) {
          const empty = q("#chat-empty"); if (empty) empty.remove();
          if (!chatOpen() && lastChatId && r.data.messages.length && poll.primed) { const u = q("#chat-unread"); u.hidden = false; u.textContent = String(Math.min(99, Number(u.textContent || 0) + added)); }
          scrollChat(!poll.primed);
        }
        poll.primed = true;
      }
    } catch { /* offline: try again later */ }
    schedulePoll();
  }
  function schedulePoll(delay) {
    if (!CHAT_ENABLED || !chatOpen()) return; // only poll while the drawer is open
    clearTimeout(pollTimer);
    const hidden = document.visibilityState === "hidden";
    const d = delay != null ? delay : hidden ? 30000 : 4000;
    pollTimer = setTimeout(poll, d);
  }
  function renderChatForm() {
    if (!CHAT_ENABLED) return;
    const form = q("#chat-form"); if (!form) return;
    const input = q("#chat-input"), send = q("#chat-send"), join = q("#chat-join");
    const signedIn = !!user;
    input.disabled = !signedIn; send.disabled = !signedIn; join.hidden = signedIn;
    input.placeholder = signedIn ? "Say hi, brag about a pull… (200 max)" : "Sign in to chat with other trainers";
  }
  async function sendChat(e) {
    e.preventDefault();
    const input = q("#chat-input"), err = q("#chat-error");
    const text = input.value.trim();
    err.textContent = "";
    if (!text) return;
    if (text.length > 200) { err.textContent = "200 characters max."; return; }
    if (window.PPOFilter && window.PPOFilter.containsLink && window.PPOFilter.containsLink(text)) { err.textContent = window.PPOFilter.LINK_MESSAGE || "Links aren't allowed in chat."; return; }
    q("#chat-send").disabled = true;
    const r = await api("/api/chat", { method: "POST", body: { text } });
    q("#chat-send").disabled = false;
    if (!r.ok) { err.textContent = r.data.error || "Couldn't send — try again."; return; }
    input.value = ""; q("#chat-count").textContent = "0/200";
    if (r.data.filtered) err.textContent = "Some words were masked by the language filter.";
    schedulePoll(0);
  }
  function buildChat() {
    if (!CHAT_ENABLED) return;
    const c = q("#chat"); if (!c) return;
    c.hidden = true; // closed by default; header CHAT is the toggle
    q("#chat-toggle").addEventListener("click", () => setChatOpen(!chatOpen()));
    const head = q("#header-chat");
    if (head) head.addEventListener("click", () => setChatOpen(!chatOpen()));
    q("#chat-form").addEventListener("submit", sendChat);
    q("#chat-join").addEventListener("click", () => authForm("register"));
    const input = q("#chat-input");
    input.addEventListener("input", () => {
      q("#chat-count").textContent = input.value.length + "/200";
      const w = q("#chat-error");
      if (window.PPOFilter && window.PPOFilter.containsLink && window.PPOFilter.containsLink(input.value)) w.textContent = window.PPOFilter.LINK_MESSAGE || "Links aren't allowed in chat.";
      else if (window.PPOFilter && window.PPOFilter.hasProfanity(input.value)) w.textContent = "Heads up: the language filter will mask some of that.";
      else if (w.textContent.startsWith("Heads up") || w.textContent.startsWith("Links")) w.textContent = "";
    });
    setChatOpen(false); // always starts closed, whatever last session did
    document.addEventListener("visibilitychange", () => { if (chatOpen()) schedulePoll(document.visibilityState === "visible" ? 0 : undefined); });
    renderChatForm();
  }

  /* ---------- hit announcements ---------- */
  function announcePack(set, pulls, packId, mode) {
    if (!CHAT_ENABLED) return;
    // chat announcements come only from Adventure pulls by registered players
    if (!enabled || !user || mode !== "adventure" || !set || !pulls || !pulls.length) return;
    const key = packId || pulls.map((p) => p.card.id).join(",");
    if (announced.has(key)) return;
    announced.add(key);
    let best = null;
    for (const p of pulls) {
      const v = cardValue(p.price, p.card.rarity, set.serie);
      if (!(v >= 50)) continue; // chat announces $50+ hits only, rarity alone doesn't post
      if (!best || v > best.v) best = { p, v };
    }
    if (!best) return;
    const p = best.p;
    const setName = set.id === "promovault" ? (PROMO_SET_NAMES[p.card.setId] || "Promo Vault") : set.name;
    annQueue.push({ card: p.card.name, set: setName, rarity: p.card.rarity || "", price: Math.round(best.v * 100) / 100, image: imgUrl(p.card, "low") || "", mode: "adventure",
      cardId: p.card.id || null, uid: p.uid || null, finish: p.finish || "normal", firstEdition: !!p.firstEdition });
    if (annQueue.length > 25) annQueue.shift();
    drainAnnouncements();
  }
  /* Hit announcements go out one at a time, in order, spaced under the server's rate limit.
     A 429 or a network error waits and retries instead of dropping the hit. */
  const annQueue = [];
  let annBusy = false;
  async function drainAnnouncements() {
    if (annBusy) return;
    annBusy = true;
    let tries = 0;
    while (annQueue.length && user) {
      let r = null;
      try { r = await api("/api/hit", { method: "POST", body: annQueue[0] }); } catch { r = null; }
      if (r && r.ok) { annQueue.shift(); tries = 0; schedulePoll(300); await new Promise((res) => setTimeout(res, 4300)); continue; }
      if (r && r.status !== 429 && r.status < 500) { annQueue.shift(); tries = 0; continue; } // rejected for good (not a big hit, not signed in...)
      if (++tries > 8) { annQueue.shift(); tries = 0; continue; }
      await new Promise((res) => setTimeout(res, 4500 + tries * 1500));
    }
    annBusy = false;
  }

  /* ---------- boot ---------- */
  async function init() {
    let health = null;
    try { const r = await fetch("/api/health", { credentials: "same-origin" }); health = r.ok ? await r.json() : null; } catch { health = null; }
    if (!health || !health.ok) return; // no backend here (e.g. the Vercel fallback): guest-only, chat hidden
    enabled = true;
    document.body.classList.add("has-cloud");
    const btn = q("#account-btn");
    if (btn) btn.addEventListener("click", () => (user ? accountPanel() : authForm("register")));
    const ctaBtn = q("#cloud-cta-btn"); if (ctaBtn) ctaBtn.addEventListener("click", () => authForm("register"));
    const ctaIn = q("#cloud-cta-login"); if (ctaIn) ctaIn.addEventListener("click", () => authForm("login"));
    const expBtn = q("#more-export"); if (expBtn) expBtn.addEventListener("click", () => exportBackup());
    const impBtn = q("#more-import"); if (impBtn) impBtn.addEventListener("click", () => importBackup());
    if (CHAT_ENABLED) buildChat();
    const me = await api("/api/me");
    setUser(me.data.user || null);
    renderAccount(); renderChatForm();
    const resetMatch = /[#&]reset=([a-f0-9]{64})/.exec(location.hash || "");
    if (resetMatch) {
      resetForm(resetMatch[1]); // emailed/host-issued link; skip reconcile reload
    } else if (user) {
      if (handleMeBonus(me.data)) return;
      await reconcile(me.data.save, false);
      showQueuedBonusToast();
      if (window.PPOBadges) window.PPOBadges.sync(); if (window.PPOLogin) window.PPOLogin.sync();
    }
    setInterval(() => { if (user && document.visibilityState === "visible") uploadSave(); }, 15000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && user) uploadSave(); });
    window.addEventListener("pagehide", () => {
      if (!user || saving) return; // an in-flight queued upload is newer than a beacon
      const data = snapshot(); const m = meta();
      if (m.hash === snapHash(data) || data.length > 60000 || !navigator.sendBeacon) return;
      const sent = navigator.sendBeacon("/api/save", new Blob([JSON.stringify({ data, baseVersion: m.version ?? null })], { type: "application/json" }));
      if (sent && m.version != null) setMeta({ ...m, version: m.version + 1, hash: snapHash(data), syncedAt: Date.now() }); // optimistic: the beacon bumps the server version
    });
    /* chat polls only once opened via the header toggle */
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
  }
  async function badgeEarned(setId, mode, pulled) {
    if (!enabled || !user) return null;
    const r = await api("/api/badges", { method: "POST", body: { setId, mode: mode === "adventure" ? "adventure" : "free", pulled: pulled || [] } });
    return r.data;
  }
  async function setMainBadge(setId) {
    if (!enabled || !user) return null;
    const r = await api("/api/badges/main", { method: "PUT", body: { setId } });
    return r.data;
  }
  async function getBadges() {
    if (!enabled || !user) return null;
    const r = await api("/api/badges");
    return r.ok ? r.data : null;
  }
  async function calendarGet(testDate) {
    if (!user) return null;
    const r = await api("/api/calendar" + (testDate ? "?testDate=" + encodeURIComponent(testDate) : ""));
    return r.ok ? r.data : null;
  }
  async function calendarClaim(testDate) {
    if (!user) return null;
    try {
      const r = await api("/api/calendar/claim", { method: "POST", body: testDate ? { testDate } : {} });
      if (r.ok && r.data.version != null) { const m = meta(); setMeta({ ...m, username: user.username, version: r.data.version, syncedAt: Date.now() }); }
      return { ...r.data, ok: r.ok && r.data.ok !== false };
    } catch { return { ok: false, error: "Offline — try again when you're connected." }; }
  }
  function seeCalendarBtn() {
    const b = el("button", "btn secondary lc-see", "📅 See calendar"); b.type = "button";
    b.onclick = () => { closeModal(); if (window.PPOLogin) window.PPOLogin.open(); };
    return b;
  }

  /* After a Free Market trade the server save is newer than this device:
     pull it down and rehydrate app state so a later autosave can't
     overwrite the trade with the pre-trade snapshot. */
  async function refreshSave() {
    if (!user) return false;
    refreshing = true;
    try {
      await saveChain.catch(() => {});
      const r = await api("/api/save");
      if (!r.ok || !r.data.save) return false;
      if (!applySave(r.data.save)) return false;
      if (r.data.bonusGranted) bonusToast(r.data.bonusAmount);
      if (typeof window.__ppoReloadState === "function") window.__ppoReloadState();
      setStatus("Saved to cloud ✓");
      return true;
    } catch { return false; }
    finally { refreshing = false; }
  }
  return { chatEnabled: CHAT_ENABLED, maybeGuestSavePrompt, exportBackup, importBackup, badgeEarned, setMainBadge, getBadges, announcePack, uploadSave, flushSave, refreshSave, authForm, calendarGet, calendarClaim, get user() { return user; }, get enabled() { return enabled; }, snapshot };
})();
if (typeof window !== "undefined") window.Cloud = Cloud;
