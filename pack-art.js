/* RipBooster virtual booster-wrapper art.
 * Drop-in, dependency-free browser API for the existing set objects in data/sets.json.
 * Does not claim the custom wrapper is official; each render is explicitly labeled a
 * digital simulation. The set chase image and official set logo are used when present.
 */
(function (root) {
  "use strict";

  const SERIES_HUES = {
    base: 218, gym: 276, neo: 183, lc: 43, ecard: 23, ex: 9, pop: 338,
    dp: 207, pl: 224, hgss: 38, col: 235, bw: 0, mc: 355, xy: 197,
    sm: 24, swsh: 282, sv: 347, me: 143, promo: 49, tcgp: 166,
  };
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
  const hash = (value) => {
    let h = 2166136261;
    for (const c of String(value || "")) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
  };
  function safeImage(value) {
    if (typeof value !== "string") return "";
    const url = value.trim();
    if (/^https:\/\//i.test(url) || /^\/assets\/[\w./%?=&-]+$/i.test(url)) return url;
    return "";
  }
  function palette(set) {
    const id = String(set && set.id || "unknown");
    const series = String(set && set.serie || "base");
    const seed = hash(id);
    const base = SERIES_HUES[series] == null ? 205 : SERIES_HUES[series];
    // Spread set-specific hue over most of the wheel while retaining a gentle
    // era cue. Per-set hash makes all catalog entries visually individual.
    const hue = (base + (seed % 151) + Math.floor(seed / 151) % 31) % 360;
    const hue2 = (hue + 34 + (seed % 47)) % 360;
    const accent = (hue + 172 + (seed % 33)) % 360;
    return {
      foil1: `hsl(${hue} 82% 48%)`, foil2: `hsl(${hue2} 76% 22%)`,
      accent: `hsl(${accent} 94% 67%)`, hue,
    };
  }
  function html(set, options) {
    if (!set || typeof set !== "object") throw new TypeError("PackArt.html(set) requires a set object");
    const opts = options || {};
    const id = String(set.id || "unknown");
    const name = String(set.name || "Trading Card Set");
    const p = palette(set);
    const chase = set.chase || {};
    const rawChaseURL = safeImage(chase.image);
    const rawLogoURL = safeImage(set.logo);
    const chaseURL = rawChaseURL && !/\.(?:jpe?g|png|webp)(?:\?.*)?$/i.test(rawChaseURL) ? rawChaseURL + "/low.webp" : rawChaseURL;
    const logoURL = rawLogoURL && !/\.(?:jpe?g|png|webp|svg)(?:\?.*)?$/i.test(rawLogoURL) ? rawLogoURL + ".webp" : rawLogoURL;
    const className = String(opts.className || "").split(/\s+/).filter((x) => /^[\w-]+$/.test(x)).join(" ");
    const mini = opts.mini ? " rb-pack-art--mini" : "";
    const lazy = opts.lazy || opts.mini ? ' loading="lazy"' : ' fetchpriority="high"';
    const hero = chaseURL
      ? `<span class="rb-pack-art__hero"><img src="${esc(chaseURL)}" alt="" decoding="async"${lazy}><span class="rb-pack-art__hero-shine" aria-hidden="true"></span></span>`
      : '<span class="rb-pack-art__hero rb-pack-art__hero--empty" aria-hidden="true"></span>';
    const logo = logoURL
      ? `<img class="rb-pack-art__logo" src="${esc(logoURL)}" alt="${esc(name)}" decoding="async" loading="lazy">`
      : `<span class="rb-pack-art__wordmark">${esc(name)}</span>`;
    const title = `Simulated ${name} booster pack` + (chase.name ? ` featuring ${chase.name}` : "");
    return `<span class="rb-pack-art${mini}${className ? " " + esc(className) : ""}" data-pack-set="${esc(id)}" role="img" aria-label="${esc(title)}" style="--rb-foil1:${p.foil1};--rb-foil2:${p.foil2};--rb-accent:${p.accent};--rb-hue:${p.hue}">
      <span class="rb-pack-art__seal rb-pack-art__seal--top" aria-hidden="true"></span>
      <span class="rb-pack-art__side rb-pack-art__side--left" aria-hidden="true"></span><span class="rb-pack-art__side rb-pack-art__side--right" aria-hidden="true"></span>
      <span class="rb-pack-art__brand"><span class="rb-pack-art__tcg">POKÉMON</span><span class="rb-pack-art__game">TRADING CARD GAME</span></span>
      <span class="rb-pack-art__logo-wrap">${logo}</span>
      ${hero}
      <span class="rb-pack-art__name">${esc(name)}</span>
      <span class="rb-pack-art__footer"><i aria-hidden="true"></i>DIGITAL PACK SIMULATION</span>
      <span class="rb-pack-art__seal rb-pack-art__seal--bottom" aria-hidden="true"></span>
      <span class="rb-pack-art__glint" aria-hidden="true"></span>
    </span>`;
  }
  function create(set, options) {
    const doc = (options && options.document) || root.document;
    if (!doc) throw new Error("PackArt.create() requires a browser document");
    const template = doc.createElement("template");
    template.innerHTML = html(set, options);
    const node = template.content.firstElementChild;
    // Hide unavailable remote art without leaving a broken-image glyph.
    node.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => {
      image.hidden = true;
      const parent = image.closest(".rb-pack-art__hero");
      if (parent) parent.classList.add("rb-pack-art__hero--empty");
    }, { once: true }));
    return node;
  }
  const api = Object.freeze({ html, create, palette, version: "1.0.0" });
  root.PackArt = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
