import test from "node:test";
import assert from "node:assert/strict";
import { readBoundedJSON, isCrossOriginMutation, cookie } from "../worker/request.js";

const req = (body, headers = {}) => new Request("https://example.test/api/save", { method: "POST", headers, body, ...(body instanceof ReadableStream ? { duplex: "half" } : {}) });
test("body reader accepts JSON objects and empty bodies, rejects invalid/primitive bodies", async () => {
  assert.deepEqual(await readBoundedJSON(req('{"ok":true}'), 100), { ok: true });
  assert.deepEqual(await readBoundedJSON(req(null), 100), {});
  for (const body of ['[1]', '"text"', 'null', '{bad']) assert.equal(await readBoundedJSON(req(body), 100), null);
});
test("body limit measures encoded bytes and cancels unknown-length streams", async () => {
  assert.equal(await readBoundedJSON(req('{"x":"ééé"}'), 12), null);
  assert.equal(await readBoundedJSON(req('{"ok":true}', { "content-length": "101" }), 100), null);
  let cancelled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(10)); }, cancel() { cancelled = true; } });
  assert.equal(await readBoundedJSON(req(stream), 18), null);
  assert.equal(cancelled, true);
});
test("mutations validate the exact origin and handle malformed origins", () => {
  for (const origin of ["null", "https://other.test", "http://example.test", "bad origin", ""]) assert.equal(isCrossOriginMutation(req("{}", { Origin: origin })), true);
  assert.equal(isCrossOriginMutation(req("{}", { Origin: "https://example.test" })), false);
  assert.equal(isCrossOriginMutation(req("{}")), false);
  assert.equal(isCrossOriginMutation(new Request("https://example.test", { headers: { Origin: "https://other.test" } })), false);
});
test("malformed cookie is treated as missing", () => {
  assert.equal(cookie(req(null, { Cookie: "ppo_sid=%" }), "ppo_sid"), null);
  assert.equal(cookie(req(null, { Cookie: "other=1; ppo_sid=sample" }), "ppo_sid"), "sample");
});
