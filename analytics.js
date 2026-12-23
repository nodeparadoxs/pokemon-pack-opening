/* First-party analytics client + king-only Stats dashboard.
   Fire-and-forget beacons to our own Worker — no third-party trackers,
   no cookies, no PII. Honors Do Not Track / Global Privacy Control.
   The dashboard (More → 📊 Stats) only renders for the host account
   "king"; the server enforces that too (GET /api/analytics/summary). */
"use strict";
const PPOAnalytics = (() => {
  const dnt = () => {
    try {
      return navigator.doNotTrack === "1" || window.doNotTrack === "1" ||
        navigator.globalPrivacyControl === true;
    } catch { return false; }
  };
  /* Client-generated session id (per tab session). Sent with events so
     the shape is stable; the server counts sessions from session_start
     and does not store the id. */
  const sid = (() => {
    try {
      let s = sessionStorage.getItem("ppo-analytics-sid");
      if (!s) {
        s = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        sessionStorage.setItem("ppo-analytics-sid", s);
        sessionStorage.setItem("ppo-analytics-new", "1");
      }
      return s;
    } catch { return "nostorage"; }
  })();
  function track(type, meta) {
    if (dnt()) return;
    try {
      const payload = JSON.stringify({ type, meta: meta || {}, sid });
      if (navigator.sendBeacon &&
          navigator.sendBeacon("/api/analytics/event", new Blob([payload], { type: "application/json" }))) return;
      fetch("/api/analytics/event", { method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: payload, keepalive: true }).catch(() => {});
    } catch { /* analytics never breaks the game */ }
  }

  /* ---------- king-only dashboard ---------- */
  const isKing = () => !!(window.Cloud && Cloud.user &&
    String(Cloud.user.username).toLowerCase() === "king");
  function refreshKingUI() {
    const btn = document.getElementById("more-stats");
    if (btn) btn.hidden = !isKing();
  }
  const escA = (s) => String(s ?? "").replace(/[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const setName = (id) => {
    try {
      const s = typeof findSet === "function" ? findSet(id) : null;
      return s ? s.name : id;
    } catch { return id; }
  };
  function bars(items, label) {
    if (!items || !items.length) return `<p class="stats-empty">Nothing yet.</p>`;
    const max = Math.max(...items.map((i) => i.count), 1);
    return `<div class="stats-bars">${items.map((i) =>
      `<div class="stats-bar-row"><span class="stats-bar-label">${escA(label(i.key))}</span>
       <span class="stats-bar-track"><i style="width:${Math.max(2, Math.round(i.count / max * 100))}%"></i></span>
       <b>${i.count}</b></div>`).join("")}</div>`;
  }
  function seriesChart(series) {
    if (!series || series.length < 2) return "";
    const max = Math.max(...series.map((d) => d.visitors), 1);
    return `<div class="stats-series" role="img" aria-label="Visitors per day">
      ${series.map((d) => `<span class="stats-col" title="${d.day}: ${d.visitors} visitors, ${d.pageviews} views, ${d.packs} packs, ${d.signups} signups">
        <i style="height:${Math.max(3, Math.round(d.visitors / max * 100))}%"></i>
        <small>${d.day.slice(5)}</small></span>`).join("")}</div>`;
  }
  function rangeHTML(r, label) {
    const card = (title, body) => `<section class="panel stats-card"><h3>${title}</h3>${body}</section>`;
    const big = (n, sub) => `<div class="stats-big">${n}</div><p class="stats-sub">${sub}</p>`;
    return `<h3 class="stats-range">${label}</h3><div class="stats-grid">
      ${card("Visitors", big(r.visitors, `${r.returning} returning · ${r.sessions} sessions`))}
      ${card("Pageviews", big(r.pageviews, "by view") + bars(r.pageviewsByView, (k) => k))}
      ${card("Accounts", big(r.signups, `new signups · ${r.logins} logins · ${r.bonusGrants || 0} $500 bonuses`))}
      ${card("Packs opened", big(r.packs.total, `${r.packs.free} free · ${r.packs.adventure} adventure`) + bars(r.packs.topSets, setName))}
      ${card("Wheel spins", big(r.wheelSpins, "daily + bonus"))}
      ${card("Arcade plays", big(r.arcade.total, "by game") + bars(r.arcade.byGame, (k) => k))}
      ${card("Market trades", big(r.market.total, "by kind") + bars(r.market.byKind, (k) => k.replace(/_/g, " ")))}
      ${card("Grading + battles", big(r.gradings, `gradings submitted · ${r.gradingReveals || 0} slabs revealed · ${r.battles.created} battles created · ${r.battles.joined} joined`))}
      ${card("Came from", bars(r.referrers, (k) => k))}
    </div>${seriesChart(r.series)}`;
  }

  /* ---------- save snapshot restore (king only) ---------- */
  function snapshotHTML() {
    return `<h3 class="stats-range">Save snapshots</h3>
      <section class="panel stats-card">
        <p class="stats-sub">Last 10 synced versions of any account save are kept server-side.
        Restoring writes that version back as a new sync (the restore itself is snapshotted, so it can be undone).</p>
        <div class="stats-snap-row">
          <input id="snap-username" type="text" placeholder="Username" aria-label="Username for snapshot lookup" autocomplete="off">
          <button type="button" class="btn small" id="snap-lookup">List snapshots</button>
        </div>
        <div id="snap-results"></div>
      </section>`;
  }
  function wireSnapshots() {
    const btn = document.getElementById("snap-lookup");
    const input = document.getElementById("snap-username");
    const out = document.getElementById("snap-results");
    if (!btn || !input || !out) return;
    btn.addEventListener("click", async () => {
      const username = input.value.trim();
      if (!username) { out.innerHTML = `<p class="stats-empty">Type a username first.</p>`; return; }
      out.innerHTML = `<p class="stats-empty">Looking up…</p>`;
      try {
        const res = await fetch("/api/admin/snapshots?username=" + encodeURIComponent(username),
          { credentials: "same-origin" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Lookup failed.");
        if (!data.snapshots.length) {
          out.innerHTML = `<p class="stats-empty">No snapshots for ${escA(data.username)} yet — they appear after the next save sync.</p>`;
          return;
        }
        out.innerHTML = `<p class="stats-sub">${escA(data.username)} · current save v${data.currentVersion ?? "—"}</p>` +
          data.snapshots.map((sn) =>
            `<div class="stats-snap-item"><span>v${sn.version} · ${new Date(sn.createdAt).toLocaleString()} · ${Math.round(sn.bytes / 1024)} KB</span>
             <button type="button" class="btn secondary small" data-snap-restore="${sn.version}">Restore</button></div>`).join("");
        out.querySelectorAll("[data-snap-restore]").forEach((b) =>
          b.addEventListener("click", async () => {
            const version = Number(b.dataset.snapRestore);
            if (!window.confirm(`Restore ${data.username} to save v${version}? Their current progress is replaced (and snapshotted first, so this can be undone).`)) return;
            b.disabled = true; b.textContent = "Restoring…";
            try {
              const r = await fetch("/api/admin/snapshots/restore", { method: "POST",
                credentials: "same-origin", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ username: data.username, version }) });
              const d = await r.json().catch(() => ({}));
              if (!r.ok) throw new Error(d.error || "Restore failed.");
              out.innerHTML = `<p class="stats-empty">Restored ${escA(d.username)} to v${d.restoredVersion} (now save v${d.newVersion}). They'll pick it up on next sync/reload.</p>`;
            } catch (e) {
              b.disabled = false; b.textContent = "Restore";
              out.insertAdjacentHTML("beforeend", `<p class="stats-empty">${escA(e.message)}</p>`);
            }
          }));
      } catch (e) {
        out.innerHTML = `<p class="stats-empty">${escA(e.message || "Lookup failed.")}</p>`;
      }
    });
  }

  /* ---------- password reset link (king only) ---------- */
  function resetLinkHTML() {
    return `<h3 class="stats-range">Password reset link</h3>
      <section class="panel stats-card">
        <p class="stats-sub">Support path for a locked-out player (email sending isn't configured yet,
        or they never added a recovery email). Mints a one-time link that expires in 1 hour —
        hand it to the player directly; anyone holding it can reset that account's password.</p>
        <div class="stats-snap-row">
          <input id="reset-username" type="text" placeholder="Username" aria-label="Username for reset link" autocomplete="off">
          <button type="button" class="btn small" id="reset-generate">Generate reset link</button>
        </div>
        <div id="reset-results"></div>
      </section>`;
  }
  function wireResetLink() {
    const btn = document.getElementById("reset-generate");
    const input = document.getElementById("reset-username");
    const out = document.getElementById("reset-results");
    if (!btn || !input || !out) return;
    btn.addEventListener("click", async () => {
      const username = input.value.trim();
      if (!username) { out.innerHTML = `<p class="stats-empty">Type a username first.</p>`; return; }
      btn.disabled = true; btn.textContent = "Generating…";
      try {
        const res = await fetch("/api/admin/password-reset-link", { method: "POST",
          credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Couldn't generate a link.");
        out.innerHTML = `<p class="stats-sub">Reset link for ${escA(data.username)}` +
          `${data.hasEmail ? " (has a recovery email on file)" : " (no recovery email on file)"}` +
          ` — expires ${new Date(data.expiresAt).toLocaleTimeString()}, works once:</p>
          <div class="stats-snap-row">
            <input id="reset-link-out" type="text" readonly value="${escA(data.resetUrl)}" aria-label="Password reset link">
            <button type="button" class="btn secondary small" id="reset-copy">Copy</button>
          </div>`;
        const copyBtn = document.getElementById("reset-copy");
        const linkOut = document.getElementById("reset-link-out");
        copyBtn.addEventListener("click", async () => {
          linkOut.select();
          try { await navigator.clipboard.writeText(linkOut.value); copyBtn.textContent = "Copied ✓"; }
          catch { document.execCommand("copy"); copyBtn.textContent = "Copied ✓"; }
        });
      } catch (e) {
        out.innerHTML = `<p class="stats-empty">${escA(e.message || "Couldn't generate a link.")}</p>`;
      } finally { btn.disabled = false; btn.textContent = "Generate reset link"; }
    });
  }

  let loading = false;
  async function renderStats() {
    const root = document.getElementById("stats-root");
    if (!root || loading) return;
    if (!isKing()) { root.innerHTML = `<div class="empty-state">Stats are for the host account only.</div>`; return; }
    loading = true;
    root.innerHTML = `<div class="empty-state">Loading stats…</div>`;
    try {
      const res = await fetch("/api/analytics/summary", { credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't load stats.");
      root.innerHTML =
        `<p class="stats-note">First-party aggregates only — daily counters + hashed-IP uniques, no trackers. ` +
        `${data.accounts ?? "—"} accounts total · ${data.knownVisitors ?? "—"} known visitors (90-day window). ` +
        `Visitors are counted per day, so 7d/30d totals are visitor-days.</p>` +
        rangeHTML(data.ranges.today, "Today") +
        rangeHTML(data.ranges["7d"], "Last 7 days") +
        rangeHTML(data.ranges["30d"], "Last 30 days") + snapshotHTML() + resetLinkHTML();
      wireSnapshots();
      wireResetLink();
    } catch (e) {
      root.innerHTML = `<div class="empty-state">${escA(e.message || "Couldn't load stats.")}</div>`;
    } finally { loading = false; }
  }

  function init() {
    refreshKingUI();
    if (dnt()) return;
    let isNew = false;
    try {
      isNew = sessionStorage.getItem("ppo-analytics-new") === "1";
      sessionStorage.removeItem("ppo-analytics-new");
    } catch { /* ignore */ }
    if (isNew) {
      let ref = "";
      try { ref = document.referrer ? new URL(document.referrer).hostname : ""; } catch { ref = ""; }
      track("session_start", { ref });
    }
    track("pageview", { view: (document.body && document.body.dataset.view) || "rip" });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  return { track, renderStats, refreshKingUI, isKing };
})();
window.PPOAnalytics = PPOAnalytics;
window.trackEvent = (type, meta) => PPOAnalytics.track(type, meta);
