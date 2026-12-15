// Run: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { containsLink, LINK_MESSAGE, maskProfanity } from "../shared/filter.js";

const blocked = [
  "https://example.com", "http://foo", "HTTPS://X.COM/a", "www.example.com", "visit site.com now",
  "x.gg", "discord.gg/abc", "bit.ly/xyz", "join discord dot gg slash abc", "site dot com", "site(.)com",
  "site[.]com", "site . com", "site. com", "site .com", "h t t p://x", "h t t p s : / / foo", "h t t p",
  "w w w . site . com", "go to 192.168.0.1", "8.8.8.8", "free-cards.xyz", "poke.shop", "t.me/abc",
  "hxxp://evil.com", "site\u200b.com", "example\uff0ecom", "SITE DOT COM", "sitedotcom", "mycoolsite.online",
  "check pokemon-tcg.io", "free packs at cards.store/deal",
];
const allowed = [
  "lol...ok", "3.5", "Pokemon.", "e.g.", "Mr. Mime pulled!", "Mr. Mime", "I pulled Mr. Rime", "wow... that was crazy",
  "St. Louis", "Dr. Oak says hi", "No. 25 is Pikachu", "2.5x odds", "hi", "gg wp", "version 1.2.3 is out?",
  "ok. Then I ripped a pack", "Pokemon. Then I left", "nice pull!!", "U.S.A.", "etc.", "Charizard ex #199", "$3.50",
  "hmm...", "Ho-Oh", "Porygon-Z", "Type: Null", "Farfetch'd", "10/10", "Lvl. 5", "a.b", "yes...no", "wait...what?",
];

for (const t of blocked) test("blocks link: " + JSON.stringify(t), () => assert.equal(containsLink(t), true));
for (const t of allowed) test("allows chat: " + JSON.stringify(t), () => assert.equal(containsLink(t), false));
test("friendly message", () => assert.equal(LINK_MESSAGE, "Links aren't allowed in chat."));
test("profanity filter still works", () => assert.equal(maskProfanity("what the fuck").text, "what the f***"));
