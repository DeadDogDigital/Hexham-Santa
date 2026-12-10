// Read-only smoke test against a deployed site (preview or production).
// Sends only inputs that cannot match a real booking and never sends an update.
// Run: SANTA_BASE_URL=https://<deploy>--hexhamsanta.netlify.app node --test tests/santa-update.smoke.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

const base = process.env.SANTA_BASE_URL;
const post = body => fetch(base.replace(/\/$/, "") + "/api/santa-update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("deployed santa-update always answers with structured JSON (never an unhandled 502)", { skip: !base && "SANTA_BASE_URL not set" }, async () => {
  const cases = [
    { body: { action: "lookup", email: "smoke-test@example.invalid", reference: "2g1k99d" }, expect: [400] },
    // Digits-only reference with an email that cannot match: exercises the database lookup path read-only.
    { body: { action: "lookup", email: "smoke-test@example.invalid", reference: "1" }, expect: [404, 503] },
  ];
  for (const { body, expect } of cases) {
    const res = await post(body);
    assert.ok(expect.includes(res.status), `${body.reference}: unexpected status ${res.status}`);
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    const data = await res.json();
    assert.equal(typeof data.error, "string");
    assert.ok(!("errorType" in data), "unhandled function error leaked");
  }
});
