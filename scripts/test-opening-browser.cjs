// Optional browser regression test: npm install --no-save --no-package-lock playwright
// npx playwright install chromium && node scripts/test-opening-browser.cjs
// All network calls are mocked; no accounts, live services or transactions.
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };
const art = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="420"><rect width="300" height="420" rx="12" fill="#ddc578"/><rect x="12" y="12" width="276" height="396" rx="12" fill="#213b6f"/><circle cx="150" cy="160" r="95" fill="#6db3f2"/><text x="150" y="365" text-anchor="middle" fill="white">LOCAL FIXTURE</text></svg>';
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify({ ok:true, user:null, items:[], messages:[] })); return;
    }
    const file = path.resolve(root, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
    const data = await fs.readFile(file);
    res.writeHead(200, {"Content-Type": mime[path.extname(file)] || "application/octet-stream"});
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
async function installMocks(context, base) {
  let listLoads = 0;
  await context.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === base) return route.continue();
    if (url.hostname === "api.tcgdex.net") {
      if (url.pathname.endsWith("/graphql")) {
        listLoads++;
        const id = (req.postDataJSON().query.match(/id:"([^"]+)-"/) || [])[1] || "base1";
        const cards = Array.from({length:90}, (_, i) => ({
          id: `${id}-${i+1}`, name: `Test card ${i+1}`, rarity: i < 50 ? "Common" : i < 74 ? "Uncommon" : i < 84 ? "Rare" : "Holo Rare",
          localId: String(i+1), image: "https://assets.tcgdex.net/test/card"+(i+1), set:{id},
          variants:{normal:true,holo:i>=84,reverse:false,firstEdition:true}
        }));
        return route.fulfill({json:{data:{cards}}});
      }
      return route.fulfill({json:{variants_detailed:[]}});
    }
    if (req.resourceType() === "image") return route.fulfill({contentType:"image/svg+xml", body:art});
    return route.abort();
  });
  await context.addInitScript(() => localStorage.setItem("ppo-sound-v1", "off"));
  return () => listLoads;
}
async function dimensions(page) {
  return page.evaluate(() => {
    const box = selector => {
      const e = document.querySelector(selector);
      if (!e || !e.getClientRects().length) return null;
      const r = e.getBoundingClientRect();
      return { x:r.x, y:r.y, w:r.width, h:r.height, bottom:r.bottom, right:r.right };
    };
    return { stage:box("#stage"), pack:box("#pack"), card:box("#flip-card"), info:box("#reveal-info"), actions:box("#stage-actions"), tabs:box(".tabs"), header:box(".topbar"), viewport:{w:innerWidth,h:innerHeight}, bodyWidth:document.body.scrollWidth };
  });
}
function mobileVisible(m) {
  assert.ok(m.stage.y >= m.header.bottom - 1, "stage starts below header: " + JSON.stringify(m));
  assert.ok(m.actions.bottom <= m.tabs.y + 1, "controls stay above tab bar");
  assert.ok(m.bodyWidth <= m.viewport.w + 1, "no horizontal overflow");
  if (m.pack) assert.ok(m.pack.bottom <= m.stage.bottom + 1, "sealed wrapper fits the stage");
  if (m.card) {
    assert.ok(m.card.y >= m.stage.y && m.card.bottom <= m.stage.bottom, "card fits");
    assert.ok(m.info.bottom <= m.stage.bottom + 1, "details stay visible");
  }
}
async function swipe(context, page, selector, distance = .6, yFraction = .5) {
  const r = await page.locator(selector).boundingBox();
  const y = Math.round(r.y + r.height * yFraction), x = Math.round(r.x + r.width * .8);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[{x,y}]});
  for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", {type:"touchMove", touchPoints:[{x:Math.round(x-r.width*distance*i/8),y}]});
  await cdp.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
  await cdp.detach();
}
(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:"+server.address().port;
  const browser = await chromium.launch({headless:true, ...(process.env.RIP_CHROMIUM_EXECUTABLE ? {executablePath:process.env.RIP_CHROMIUM_EXECUTABLE,args:["--no-sandbox","--disable-dev-shm-usage"]} : {})});
  try {
    for (const viewport of [{width:390,height:844},{width:375,height:667},{width:320,height:568},{width:1360,height:900}]) {
      const mobile = viewport.width < 500;
      const context = await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1, reducedMotion: viewport.width === 320 ? "reduce" : "no-preference"});
      const loads = await installMocks(context, base);
      const page = await context.newPage();
      const errors = []; page.on("pageerror", e => errors.push(e.message));
      await page.goto(base+"/?test"); await page.locator("#pack").waitFor();
      if (mobile) { mobileVisible(await dimensions(page)); assert.equal(await page.locator("#fast-toggle").isVisible(),true); }
      if (mobile && viewport.width === 390) {
        // A short, cancelled tear returns to the wrapper without crediting a pack.
        await swipe(context,page,"#pack",.15,.12);
        await page.waitForFunction(() => document.querySelector("#pack").classList.contains("untouched"));
        assert.equal(await page.evaluate(() => window.__ppoTest.collection.totalPacks),0);
        await swipe(context,page,"#pack",.65,.12);
      } else await page.locator("#rip-btn").click();
      await page.locator("#flip-card").waitFor();
      await page.waitForFunction(() => document.querySelector("#stage").dataset.phase==="reveal");
      const back = await dimensions(page);
      if (mobile) mobileVisible(back);
      assert.equal(await page.locator("#flip-action").isVisible(),true);
      await page.locator("#flip-action").click();
      await page.locator("#next-card").waitFor();
      await page.waitForFunction(() => !document.querySelector("#next-card").disabled);
      const face = await dimensions(page);
      if (mobile) { mobileVisible(face); assert.ok(Math.abs(face.card.y - back.card.y) <= 5, "the card stays in place when flipped"); }
      // Two queued clicks must not increment the raw index twice.
      await page.evaluate(() => { const b = document.querySelector("#next-card"); b.click(); b.click(); });
      await page.waitForFunction(() => window.__ppoTest.packState.index === 1 && !!document.querySelector("#flip-action"));
      assert.equal(await page.evaluate(() => window.__ppoTest.packState.flipped),false);
      if (mobile) {
        await swipe(context,page,"#flip-card");
        await page.waitForFunction(() => window.__ppoTest.packState.flipped === true);
        assert.equal(await page.evaluate(() => window.__ppoTest.packState.index),1);
      }
      await page.locator("#reveal-all").click();
      await page.locator("#summary-area:not([hidden])").waitFor();
      assert.equal(await page.evaluate(() => window.__ppoTest.collection.totalPacks),1);
      if (mobile) {
        const summary = await dimensions(page);
        assert.ok(summary.actions.bottom <= summary.tabs.y + 1, "summary controls stay above tabs");
        assert.ok(summary.bodyWidth <= viewport.width + 1, "no summary horizontal overflow");
        assert.ok(await page.locator("#summary-done").isVisible(), "explicit exit remains visible");
      }
      assert.equal(loads(),1,"catalog prefetch and opening share one request");
      assert.deepEqual(errors,[], "no page errors");
      console.log(`PASS ${viewport.width}×${viewport.height}: layout, flip, single advance, swipe/skip, saved once`);
      await context.close();
    }
    // Fast Open is a separate explicit preference, still records one pack.
    const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1});
    await installMocks(context,base);
    const page=await context.newPage(); await page.goto(base+"/?test");
    await page.locator("#pack").waitFor();
    await page.locator("#fast-toggle").click();
    assert.equal(await page.locator("#fast-toggle").getAttribute("aria-pressed"),"true");
    await page.locator("#rip-btn").click(); await page.locator("#summary-area:not([hidden])").waitFor();
    assert.equal(await page.evaluate(() => window.__ppoTest.collection.totalPacks),1);
    await context.close();
    console.log("PASS fast-open shortcut");
  } finally { await browser.close(); server.close(); }
})().catch(e=>{ console.error(e); server.close(); process.exitCode=1; });
