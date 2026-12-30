import test from "node:test";
import assert from "node:assert/strict";
import { api, errorText } from "./client.js";

test("errors become one readable sentence", () => {
  assert.equal(errorText(409, { detail: "Already added." }), "Already added.");
  assert.match(errorText(422, { detail: [{ loc: ["body", "url"], msg: "too long" }] }), /url: too long/);
  assert.match(errorText(500, null), /error 500/);
});

test("a stopped server and a non-JSON reply are explained", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    await assert.rejects(api("/x"), /still running/);
    globalThis.fetch = async () => new Response("Internal Server Error", { status: 500 });
    await assert.rejects(api("/x"), /error 500/);
  } finally {
    globalThis.fetch = original;
  }
});
