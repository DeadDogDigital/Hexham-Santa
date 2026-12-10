// Regression tests for netlify/functions/santa-update.mts.
// Uses only Node's built-in test runner; Supabase is mocked via global fetch (no network, no real data).
// Run: node --test tests/santa-update.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const HOUR = 60 * 60 * 1000;
let bookings, children, calls, serviceKey, dbFailure;

globalThis.Netlify = { env: { get: k => (k === "SUPABASE_SERVICE_ROLE_KEY" ? serviceKey : undefined) } };
globalThis.fetch = async (url, options = {}) => {
  if (dbFailure === "network") throw new TypeError("fetch failed");
  if (dbFailure === "http") return new Response(JSON.stringify({ code: "42703", message: "column does not exist" }), { status: 400 });
  const u = new URL(url);
  const table = u.pathname.split("/").pop();
  calls.push({ table, method: options.method || "GET", query: u.search });
  let rows = [];
  if (table === "santa_bookings") {
    const id = (u.searchParams.get("ticket_tailor_order_id") || "").replace(/^eq\./, "");
    rows = bookings.filter(b => b.ticket_tailor_order_id === id);
  } else if (table === "santa_children") {
    const bid = (u.searchParams.get("booking_id") || "").replace(/^eq\./, "");
    rows = children.filter(c => c.booking_id === bid);
  }
  return new Response(JSON.stringify(rows), { status: 200 });
};

const { default: handler, normalizeReference } = await import("../netlify/functions/santa-update.mts");

const post = body => handler(new Request("http://localhost/api/santa-update", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  calls = [];
  serviceKey = "test-key";
  dbFailure = null;
  bookings = [
    { id: "b1", ticket_tailor_order_id: "or_84541861", parent_email: "Parent@Example.com", visit_starts_at: new Date(Date.now() + 72 * HOUR).toISOString(), status: "paid" },
    { id: "b2", ticket_tailor_order_id: "or_11112222", parent_email: "soon@example.com", visit_starts_at: new Date(Date.now() + 12 * HOUR).toISOString(), status: "paid" },
  ];
  children = [{ id: "c1", booking_id: "b1", preferred_name: "Ada", age: 5, interests: null, santa_notes: null }];
});

test("normalizeReference canonicalises order numbers and rejects others", () => {
  assert.equal(normalizeReference("84541861"), "or_84541861");
  assert.equal(normalizeReference("  84541861 "), "or_84541861");
  assert.equal(normalizeReference("#84541861"), "or_84541861");
  assert.equal(normalizeReference("or_84541861"), "or_84541861");
  assert.equal(normalizeReference("OR_84541861"), "or_84541861");
  assert.equal(normalizeReference("#or_84541861"), "or_84541861");
  for (const bad of ["2g1k99d", "##84541861", "abc", "or_", "or_84a", "8454 1861", "84541861,or_1", "*"]) {
    assert.equal(normalizeReference(bad), null, bad);
  }
});

test("digits-only order number finds the booking", async () => {
  const res = await post({ action: "lookup", email: "parent@example.com", reference: "84541861" });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.locked, false);
  assert.equal(data.booking.children.length, 1);
  assert.match(calls[0].query, /ticket_tailor_order_id=eq\.or_84541861/);
});

test("prefixed and #-prefixed order numbers find the booking", async () => {
  for (const reference of ["or_84541861", "OR_84541861", "#84541861"]) {
    const res = await post({ action: "lookup", email: " PARENT@example.com ", reference });
    assert.equal(res.status, 200, reference);
  }
});

test("ticket-code style or arbitrary references are rejected without querying", async () => {
  for (const reference of ["2g1k99d", "hello", "or_84541861&status=eq.paid"]) {
    calls = [];
    const res = await post({ action: "lookup", email: "parent@example.com", reference });
    assert.equal(res.status, 400, reference);
    assert.match((await res.json()).error, /order number/i);
    assert.equal(calls.length, 0, "no database query for " + reference);
  }
});

test("email mismatch is not found", async () => {
  const res = await post({ action: "lookup", email: "someone@else.com", reference: "84541861" });
  assert.equal(res.status, 404);
});

test("cancelled booking is rejected", async () => {
  bookings[0].status = "Cancelled";
  const res = await post({ action: "lookup", email: "parent@example.com", reference: "84541861" });
  assert.equal(res.status, 400);
});

test("36-hour lock: lookup reports locked and update is refused", async () => {
  const look = await post({ action: "lookup", email: "soon@example.com", reference: "11112222" });
  assert.equal((await look.json()).locked, true);
  const upd = await post({ action: "update", email: "soon@example.com", reference: "11112222", updates: [] });
  assert.equal(upd.status, 403);
  assert.ok(!calls.some(c => c.method === "PATCH"));
});

test("update with digits-only reference patches the child", async () => {
  const res = await post({ action: "update", email: "parent@example.com", reference: "84541861", updates: [{ id: "c1", interests: "Trains", santa_notes: "" }] });
  assert.equal(res.status, 200);
  const patch = calls.find(c => c.method === "PATCH");
  assert.ok(patch && /booking_id=eq\.b1/.test(patch.query));
});

test("update rejects child ids from other bookings", async () => {
  const res = await post({ action: "update", email: "parent@example.com", reference: "84541861", updates: [{ id: "other", interests: "x" }] });
  assert.equal(res.status, 400);
});

// Regression: the deploy preview returned an unhandled 502 (generic "Something went wrong.")
// because SUPABASE_SERVICE_ROLE_KEY was not available to the function and db() threw.
test("missing service key returns structured 503 JSON instead of crashing", async () => {
  serviceKey = undefined;
  const res = await post({ action: "lookup", email: "parent@example.com", reference: "84541861" });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("content-type"), "application/json");
  const data = await res.json();
  assert.equal(data.code, "not_configured");
  assert.ok(data.error && !/something went wrong/i.test(data.error));
  assert.equal(calls.length, 0);
});

test("database HTTP and network failures return structured 502 JSON without leaking details", async () => {
  for (const mode of ["http", "network"]) {
    dbFailure = mode;
    const res = await post({ action: "lookup", email: "parent@example.com", reference: "84541861" });
    assert.equal(res.status, 502, mode);
    const data = await res.json();
    assert.match(data.code, /^database_/);
    assert.ok(!/column|fetch failed/.test(data.error), mode);
  }
});

test("non-object JSON body is rejected as invalid request", async () => {
  for (const raw of ["null", "5", "\"x\""]) {
    const res = await handler(new Request("http://localhost/api/santa-update", { method: "POST", body: raw }));
    assert.equal(res.status, 400, raw);
  }
});
