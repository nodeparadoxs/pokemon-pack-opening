/* Bad-language filter shared by the Cloudflare Worker (server, authoritative)
   and the browser (client-side mirror for instant feedback).

   Handles common evasions: leetspeak (sh1t, @ss, $lut), repeated letters
   (fuuuuck), separators inside a word (f.u.c.k, f-u-c-k) and spaced-out
   letters (f u c k). Two lists: STRONG words are masked wherever they appear
   inside a word; EXACT words (short, ambiguous ones like "ass") only when the
   whole word matches, so "class", "pass" and "cocktail" stay clean. */

const STRONG = [
  "fuck", "fuk", "fuq", "shit", "cunt", "nigger", "nigga", "niga", "faggot", "fagot", "bitch", "biatch", "whore",
  "slut", "retard", "kike", "chink", "twat", "wank", "motherf", "asshole", "arsehole", "bastard", "dildo",
  "pussy", "jizz", "cocksuck", "dickhead", "dipshit", "bullshit", "porn", "tranny", "wetback",
  "beaner", "gook", "raghead", "towelhead", "spastic", "nazi", "hitler", "kys",
];
const EXACT = [
  "ass", "arse", "asses", "cum", "tit", "tits", "titty", "hoe", "hoes", "dick", "dicks", "cock", "cocks",
  "fag", "fags", "spic", "rape", "raped", "rapist", "rapists", "damn", "piss", "prick", "boob", "boobs", "crap", "coon", "dyke", "homo",
  "negro", "jap", "paki", "wop", "milf", "sex", "nude", "nudes", "penis", "vagina", "anal", "anus", "scrotum",
];
const LEET = { "0": "o", "1": "i", "!": "i", "|": "i", "3": "e", "4": "a", "@": "a", "5": "s", "$": "s",
  "7": "t", "+": "t", "8": "b", "9": "g", "6": "g", "2": "z", "(": "c", "<": "c", "€": "e", "£": "l", "ß": "b" };
const TOKEN = /[\p{L}\p{N}@$!|+(<€£]/u;

const collapse = (s) => s.replace(/(.)\1+/g, "$1");
const stripAccents = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const STRONG_C = STRONG.map(collapse);
const EXACT_SET = new Set(EXACT);
const EXACT_C = new Set(EXACT.map(collapse));

function normalizeWord(w) {
  let out = "";
  for (const ch of stripAccents(w.toLowerCase())) {
    if (LEET[ch]) out += LEET[ch];
    else if (/[a-z]/.test(ch)) out += ch;
  }
  return out;
}
function isBadWord(w) {
  const n1 = normalizeWord(w);
  if (!n1) return false;
  const n2 = collapse(n1);
  if (STRONG_C.some((b) => b.length >= 3 && n2.includes(b))) return true;
  if (EXACT_SET.has(n1)) return true;
  // repeated letters ("asssss", "diiick"): collapsed form matches a collapsed exact word
  if (n1.length > n2.length && EXACT_C.has(n2)) return true;
  return false;
}

/* Split text into "words" with their original character spans. Separators
   inside a word (f.u.c.k / f-u-c-k / f_u_c_k) are bridged, and runs of 3+
   single-character tokens ("f u c k") are merged into one word. */
function wordSpans(text) {
  const chars = [...text];
  const spans = [];
  let i = 0;
  while (i < chars.length) {
    if (!TOKEN.test(chars[i])) { i++; continue; }
    let j = i;
    while (j < chars.length) {
      if (TOKEN.test(chars[j])) { j++; continue; }
      // bridge single . - _ * between token chars (f.u.c.k)
      if (/[.\-_*~^'"]/.test(chars[j]) && j + 1 < chars.length && TOKEN.test(chars[j + 1])) { j++; continue; }
      break;
    }
    spans.push([i, j]);
    i = j;
  }
  // merge runs of single-char words ("f u c k", "s h i t")
  const merged = [];
  for (let k = 0; k < spans.length; k++) {
    const [s, e] = spans[k];
    if (e - s === 1) {
      let m = k;
      while (m + 1 < spans.length && spans[m + 1][1] - spans[m + 1][0] === 1 && spans[m + 1][0] - spans[m][1] <= 2) m++;
      if (m - k >= 2) { merged.push([s, spans[m][1]]); k = m; continue; }
    }
    merged.push([s, e]);
  }
  return { chars, spans: merged };
}

/* Returns { text, flagged } with bad words masked as f***. */
export function maskProfanity(text) {
  const { chars, spans } = wordSpans(String(text ?? ""));
  let flagged = false;
  for (const [s, e] of spans) {
    const word = chars.slice(s, e).join("");
    if (isBadWord(word) || isBadWord(word.replace(/\s+/g, ""))) {
      flagged = true;
      let first = true;
      for (let k = s; k < e; k++) {
        if (/\s/.test(chars[k])) continue;
        if (first) { first = false; continue; }
        chars[k] = "*";
      }
    }
  }
  return { text: chars.join(""), flagged };
}
export function hasProfanity(text) { return maskProfanity(text).flagged; }

/* Usernames: stricter — also catch bad words glued inside the name
   ("xXfuckXx", "big_ass_99", "ihatenazis" is a false positive we accept). */
export function usernameIsClean(name) {
  const raw = String(name ?? "");
  if (hasProfanity(raw)) return false;
  const n = collapse(normalizeWord(raw));
  if (STRONG_C.some((b) => b.length >= 3 && n.includes(b))) return false;
  for (const w of EXACT) if (w.length >= 4 && n.includes(collapse(w))) return false;
  // pieces split on _ . - and digits
  for (const part of raw.split(/[_.\-\s0-9]+/)) if (part && isBadWord(part)) return false;
  return true;
}

if (typeof globalThis !== "undefined" && typeof window !== "undefined") {
  window.PPOFilter = { maskProfanity, hasProfanity, usernameIsClean };
}
