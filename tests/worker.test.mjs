import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";

const request = (path, options = {}) => new Request(`https://factory.test${path}`, options);

test("health endpoint reports the service", async () => {
  const response = await worker.fetch(request("/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "future-factory" });
});

test("unknown routes return 404", async () => {
  const response = await worker.fetch(request("/missing"), {});
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
});

test("webhook is unavailable until a secret is configured", async () => {
  const response = await worker.fetch(request("/telegram/webhook", { method: "POST" }), {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "webhook_not_configured" });
});

test("webhook rejects requests with the wrong secret", async () => {
  const response = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong" },
    body: "{}",
  }), { TELEGRAM_WEBHOOK_SECRET: "expected" });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});

test("webhook requires bot configuration after secret validation", async () => {
  const response = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "expected" },
    body: "{}",
  }), { TELEGRAM_WEBHOOK_SECRET: "expected" });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "bot_not_configured" });
});

test("webhook rejects malformed JSON and invalid update IDs", async () => {
  const env = { TELEGRAM_WEBHOOK_SECRET: "expected", TELEGRAM_BOT_TOKEN: "not-used" };
  const badJson = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "expected" },
    body: "{",
  }), env);
  assert.equal(badJson.status, 400);
  assert.deepEqual(await badJson.json(), { error: "invalid_json" });

  const badId = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "expected" },
    body: JSON.stringify({ update_id: "1" }),
  }), env);
  assert.equal(badId.status, 400);
  assert.deepEqual(await badId.json(), { error: "invalid_update" });
});
