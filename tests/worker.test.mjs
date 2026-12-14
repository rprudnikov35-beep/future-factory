import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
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

test("bot responses and button labels are English", async (t) => {
  const originalFetch = globalThis.fetch;
  let telegramMessage;
  globalThis.fetch = async (_url, options) => {
    telegramMessage = JSON.parse(options.body);
    return Response.json({ ok: true, result: {} });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const statement = {
    bind() { return this; },
    async run() { return { meta: { changes: 1 } }; },
    async first() { return null; },
    async all() { return { results: [] }; },
  };
  const env = {
    TELEGRAM_WEBHOOK_SECRET: "webhook-test",
    TELEGRAM_BOT_TOKEN: "test-only-token",
    DB: {
      prepare() { return { ...statement }; },
      async batch() { return []; },
    },
  };
  const response = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "webhook-test" },
    body: JSON.stringify({
      update_id: 10,
      message: { from: { id: 42, first_name: "Test" }, chat: { id: 42 }, text: "/start" },
    }),
  }), env);

  assert.equal(response.status, 200);
  assert.match(telegramMessage.text, /^Welcome to FUTURE FACTORY/);
  assert.doesNotMatch(telegramMessage.text, /[\u0400-\u04FF]/u);
  const buttonLabels = telegramMessage.reply_markup.inline_keyboard.flat().map((button) => button.text).join(" ");
  assert.doesNotMatch(buttonLabels, /[\u0400-\u04FF]/u);

  const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /[\u0400-\u04FF]/u);
});

test("selecting an open event shows probability buttons and a custom-value option", async (t) => {
  const originalFetch = globalThis.fetch;
  const telegramMessages = [];
  globalThis.fetch = async (_url, options) => {
    telegramMessages.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: {} });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const db = {
    prepare(query) {
      return {
        bind() { return this; },
        async run() { return { meta: { changes: 1 } }; },
        async first() {
          return query.includes("FROM events WHERE id = ?")
            ? { id: 7, slug: "ai-forecast", title: "AI forecast", description: "A measurable question." }
            : null;
        },
      };
    },
  };
  const response = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "webhook-test" },
    body: JSON.stringify({
      update_id: 11,
      callback_query: {
        id: "callback-1",
        from: { id: 42 },
        data: "event:7",
        message: { chat: { id: 42 } },
      },
    }),
  }), { TELEGRAM_WEBHOOK_SECRET: "webhook-test", TELEGRAM_BOT_TOKEN: "test-only-token", DB: db });

  assert.equal(response.status, 200);
  const message = telegramMessages.find((item) => item.text?.includes("How likely is this outcome?"));
  assert.ok(message);
  assert.match(message.text, /choose a probability/i);
  assert.doesNotMatch(message.text, /\/predict ai-forecast/);
  const buttons = message.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some((button) => button.text === "0%"));
  assert.ok(buttons.some((button) => button.text === "100%"));
  assert.ok(buttons.some((button) => button.callback_data === "forecast_custom:7"));
});

test("forecast deep links open the requested event directly from /start", async (t) => {
  const originalFetch = globalThis.fetch;
  const telegramMessages = [];
  globalThis.fetch = async (_url, options) => {
    telegramMessages.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: {} });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const db = {
    prepare(query) {
      return {
        bind() { return this; },
        async run() { return { meta: { changes: 1 } }; },
        async first() {
          if (query.includes("FROM events WHERE slug = ?")) return { id: 7 };
          if (query.includes("FROM events WHERE id = ?")) {
            return { id: 7, slug: "ai-ceo-2028", title: "Will an AI agent run a $10M business?", description: "A measurable question." };
          }
          return null;
        },
      };
    },
  };
  const response = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "webhook-test" },
    body: JSON.stringify({
      update_id: 12,
      message: {
        from: { id: 42 },
        chat: { id: 42 },
        text: "/start event_ai-ceo-2028",
      },
    }),
  }), { TELEGRAM_WEBHOOK_SECRET: "webhook-test", TELEGRAM_BOT_TOKEN: "test-only-token", DB: db });

  assert.equal(response.status, 200);
  const forecastMessage = telegramMessages.find((item) => item.text?.includes("Will an AI agent run a $10M business?"));
  assert.ok(forecastMessage);
  assert.ok(forecastMessage.reply_markup.inline_keyboard.flat().some((button) => button.callback_data === "forecast_custom:7"));
});

test("scheduled Worker posts one due item to the configured channel", async (t) => {
  const originalFetch = globalThis.fetch;
  let message;
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /\/sendMessage$/);
    message = JSON.parse(options.body);
    return Response.json({ ok: true, result: { message_id: 77 } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const statements = [];
  const db = {
    prepare(query) {
      const statement = {
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() { return { id: 4, slug: "launch", body: "Launch post" }; },
        async run() { statements.push({ query, values: this.values }); return { meta: { changes: 1 } }; },
      };
      return statement;
    },
  };
  const pending = [];
  worker.scheduled(
    { cron: "*/15 * * * *", scheduledTime: Date.now(), noRetry() {} },
    { DB: db, TELEGRAM_BOT_TOKEN: "test-only-token", TELEGRAM_CHANNEL_ID: "@factory_test" },
    { waitUntil(promise) { pending.push(promise); }, passThroughOnException() {} },
  );
  await Promise.all(pending);

  assert.equal(message.chat_id, "@factory_test");
  assert.equal(message.text, "Launch post");
  assert.equal(statements.length, 2);
  assert.match(statements[0].query, /SET status = 'publishing'/);
  assert.match(statements[0].query, /cancelled_at IS NULL/);
  assert.match(statements[1].query, /SET status = 'published'/);
  assert.match(statements[1].query, /cancelled_at IS NULL/);
});

test("private profile shows forecast, FP, mission, initiative, and invite stats", async (t) => {
  const originalFetch = globalThis.fetch;
  let telegramMessage;
  globalThis.fetch = async (_url, options) => {
    telegramMessage = JSON.parse(options.body);
    return Response.json({ ok: true, result: {} });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (42, 'Test')").run();
  const eventId = Number(db.prepare("INSERT INTO events (slug, title, status) VALUES ('forecast', 'Forecast', 'resolved') RETURNING id").get().id);
  db.prepare("INSERT INTO event_results (event_id, outcome) VALUES (?, 'yes')").run(eventId);
  db.prepare("INSERT INTO predictions (event_id, user_id, prediction, confidence) VALUES (?, 1, 'Reasoned forecast', 80)").run(eventId);
  db.prepare("INSERT INTO point_ledger (user_id, points, reason) VALUES (1, 5, 'first_prediction')").run();
  const missionId = Number(db.prepare("INSERT INTO missions (slug, title) VALUES ('mission', 'Mission') RETURNING id").get().id);
  db.prepare("INSERT INTO mission_members (mission_id, user_id, status) VALUES (?, 1, 'approved')").run(missionId);
  db.prepare("INSERT INTO initiatives (slug, title, created_by) VALUES ('initiative', 'Initiative', 1)").run();
  db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (43, 'Invitee')").run();
  db.prepare("INSERT INTO referrals (inviter_user_id, invited_user_id, status) VALUES (1, 2, 'qualified')").run();

  const database = {
    prepare(query) {
      const statement = {
        params: [],
        bind(...params) { this.params = params; return this; },
        async first() { return db.prepare(query).get(...this.params) ?? null; },
        async all() { return { results: db.prepare(query).all(...this.params) }; },
        async run() { const result = db.prepare(query).run(...this.params); return { meta: { changes: Number(result.changes) } }; },
      };
      return statement;
    },
    async batch() { return []; },
  };
  const response = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "profile-secret" },
    body: JSON.stringify({
      update_id: 11,
      message: { from: { id: 42, first_name: "Test" }, chat: { id: 42 }, text: "/profile" },
    }),
  }), { DB: database, TELEGRAM_WEBHOOK_SECRET: "profile-secret", TELEGRAM_BOT_TOKEN: "test-only-token" });
  db.close();

  assert.equal(response.status, 200);
  assert.match(telegramMessage.text, /Reputation: 5 FP/);
  assert.match(telegramMessage.text, /Forecasts: 1 \(1 resolved\)/);
  assert.match(telegramMessage.text, /Average forecast score: 48\.0\/50/);
  assert.match(telegramMessage.text, /Approved missions: 1/);
  assert.match(telegramMessage.text, /Initiatives proposed: 1/);
  assert.match(telegramMessage.text, /Successful invites: 1/);
});

test("admin dashboard is private and returns channel and product metrics", async (t) => {
  const originalFetch = globalThis.fetch;
  const sentMessages = [];
  globalThis.fetch = async (url, options) => {
    const method = String(url).split("/").pop();
    const body = JSON.parse(options.body);
    if (method === "getChatMemberCount") return Response.json({ ok: true, result: 27 });
    if (method === "sendMessage") sentMessages.push(body);
    return Response.json({ ok: true, result: {} });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (42, 'Admin')").run();
  db.prepare("INSERT INTO events (slug, title, status) VALUES ('open-question', 'Question', 'open')").run();
  db.prepare("INSERT INTO predictions (event_id, user_id, prediction, confidence) VALUES (1, 1, 'Reason', 60)").run();
  db.prepare("INSERT INTO scheduled_posts (slug, body, scheduled_at) VALUES ('queued', 'Post', '2099-01-01T00:00:00Z')").run();
  db.prepare("INSERT INTO scheduled_posts (slug, body, scheduled_at, cancelled_at) VALUES ('already-cancelled', 'Post already cancelled', '2099-01-02T00:00:00Z', '2026-12-09T00:00:00Z')").run();
  db.prepare("INSERT INTO scheduled_posts (slug, body, scheduled_at, status, attempts, last_error) VALUES ('failed-post', 'Post to retry', '2020-01-01T00:00:00Z', 'failed', 3, 'temporary failure')").run();

  const database = {
    prepare(query) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() { return db.prepare(query).get(...params) ?? null; },
        async all() { return { results: db.prepare(query).all(...params) }; },
        async run() { const result = db.prepare(query).run(...params); return { meta: { changes: Number(result.changes) } }; },
      };
    },
  };
  const invoke = (updateId, userId, chatId, text = "/admin_stats") => worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "admin-secret" },
    body: JSON.stringify({
      update_id: updateId,
      message: { from: { id: userId }, chat: { id: chatId }, text },
    }),
  }), {
    DB: database,
    TELEGRAM_WEBHOOK_SECRET: "admin-secret",
    TELEGRAM_BOT_TOKEN: "test-only-token",
    TELEGRAM_ADMIN_IDS: "42",
    TELEGRAM_CHANNEL_ID: "@factory_test",
  });

  assert.equal((await invoke(21, 99, 99)).status, 200);
  assert.match(sentMessages[0].text, /admins only/i);
  assert.equal((await invoke(22, 42, -100)).status, 200);
  assert.match(sentMessages[1].text, /admins only/i);
  assert.equal((await invoke(23, 42, 42)).status, 200);
  assert.match(sentMessages[2].text, /Channel members: 27/);
  assert.match(sentMessages[2].text, /Forecasts: 1/);
  assert.match(sentMessages[2].text, /Open events: 1/);
  assert.match(sentMessages[2].text, /Scheduled posts: 1/);
  assert.match(sentMessages[2].text, /Failed posts: 1/);
  assert.equal(sentMessages[2].chat_id, 42);
  assert.equal((await invoke(24, 42, 42, "/post_queue")).status, 200);
  assert.match(sentMessages[3].text, /failed-post — failed/);
  assert.equal((await invoke(25, 42, 42, "/post_retry failed-post")).status, 200);
  assert.match(sentMessages[4].text, /back in the queue/);
  const retried = db.prepare("SELECT status, attempts, last_error FROM scheduled_posts WHERE slug = 'failed-post'").get();
  assert.equal(retried.status, "scheduled");
  assert.equal(retried.attempts, 0);
  assert.equal(retried.last_error, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'scheduled_post.retried'").get().count, 1);
  assert.equal((await invoke(26, 42, 42, "/post_cancel queued")).status, 200);
  assert.match(sentMessages[5].text, /was cancelled/);
  assert.ok(db.prepare("SELECT cancelled_at FROM scheduled_posts WHERE slug = 'queued'").get().cancelled_at);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'scheduled_post.cancelled'").get().count, 1);
  assert.equal((await invoke(27, 42, 42, "/post_queue")).status, 200);
  assert.doesNotMatch(sentMessages[6].text, /already-cancelled|queued — scheduled/);
  db.close();
});


test("AI draft command saves a private draft and never publishes it automatically", async (t) => {
  const originalFetch = globalThis.fetch;
  const sentMessages = [];
  const aiCalls = [];
  globalThis.fetch = async (url, options) => {
    sentMessages.push({ url: String(url), body: JSON.parse(options.body) });
    return Response.json({ ok: true, result: { message_id: 88 } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  const database = {
    prepare(query) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() { return db.prepare(query).get(...params) ?? null; },
        async all() { return { results: db.prepare(query).all(...params) }; },
        async run() {
          const result = db.prepare(query).run(...params);
          return { meta: { changes: Number(result.changes) } };
        },
      };
    },
    async batch() { return []; },
  };
  const env = {
    DB: database,
    AI: {
      async run(model, input) {
        aiCalls.push({ model, input });
        return { response: "Could AI agents make scientific discovery more accessible? Share one task you would trust an AI research assistant to tackle first." };
      },
    },
    TELEGRAM_WEBHOOK_SECRET: "ai-secret",
    TELEGRAM_BOT_TOKEN: "test-only-token",
    TELEGRAM_ADMIN_IDS: "42",
    TELEGRAM_CHANNEL_ID: "@factory_test",
  };
  const response = await worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "ai-secret" },
    body: JSON.stringify({
      update_id: 900,
      message: { from: { id: 42, first_name: "Admin" }, chat: { id: 42 }, text: "/ai_draft AI agents in scientific research" },
    }),
  }), env);

  assert.equal(response.status, 200);
  assert.equal(aiCalls.length, 1);
  assert.equal(aiCalls[0].model, "@cf/zai-org/glm-4.7-flash");
  assert.match(aiCalls[0].input.messages[1].content, /AI agents in scientific research/);
  const draft = db.prepare("SELECT status, body FROM ai_content_drafts").get();
  assert.equal(draft.status, "draft");
  assert.match(draft.body, /AI agents/);
  assert.equal(sentMessages.length, 1);
  assert.match(sentMessages[0].body.text, /has NOT been published/);
  assert.equal(sentMessages[0].body.chat_id, 42);
  db.close();
});

test("AI draft generation is admin-only and limited to two drafts per 24 hours", async (t) => {
  const originalFetch = globalThis.fetch;
  const sentMessages = [];
  let aiCalls = 0;
  globalThis.fetch = async (_url, options) => {
    sentMessages.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: {} });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (42, 'Admin')").run();
  db.prepare("INSERT INTO ai_content_drafts (topic, body, model) VALUES ('one', 'Draft one', 'test'), ('two', 'Draft two', 'test')").run();
  const database = {
    prepare(query) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() { return db.prepare(query).get(...params) ?? null; },
        async all() { return { results: db.prepare(query).all(...params) }; },
        async run() {
          const result = db.prepare(query).run(...params);
          return { meta: { changes: Number(result.changes) } };
        },
      };
    },
    async batch() { return []; },
  };
  const env = {
    DB: database,
    AI: { async run() { aiCalls += 1; return { response: "A generated draft." }; } },
    TELEGRAM_WEBHOOK_SECRET: "ai-secret",
    TELEGRAM_BOT_TOKEN: "test-only-token",
    TELEGRAM_ADMIN_IDS: "42",
  };
  const invoke = (updateId, userId, chatId) => worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "ai-secret" },
    body: JSON.stringify({
      update_id: updateId,
      message: { from: { id: userId }, chat: { id: chatId }, text: "/ai_draft another topic" },
    }),
  }), env);

  assert.equal((await invoke(901, 99, 99)).status, 200);
  assert.match(sentMessages[0].text, /admins only/i);
  assert.equal((await invoke(902, 42, 42)).status, 200);
  assert.match(sentMessages[1].text, /2 drafts per rolling 24 hours/);
  assert.equal(aiCalls, 0);
  db.close();
});


test("Founding Signal submissions are auto-approved and credited once", async (t) => {
  const originalFetch = globalThis.fetch;
  const sentMessages = [];
  globalThis.fetch = async (_url, options) => {
    sentMessages.push(JSON.parse(options.body));
    return Response.json({ ok: true, result: {} });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (42, 'Test')").run();
  const missionId = Number(db.prepare(
    "INSERT INTO missions (slug, title, points_reward, status) VALUES ('founding-signal', 'Founding Signal', 20, 'open') RETURNING id",
  ).get().id);
  const memberId = Number(db.prepare(
    "INSERT INTO mission_members (mission_id, user_id, status) VALUES (?, 1, 'joined') RETURNING id",
  ).get(missionId).id);

  const database = {
    prepare(query) {
      const statement = {
        query,
        params: [],
        bind(...values) { this.params = values; return this; },
        async first() { return db.prepare(query).get(...this.params) ?? null; },
        async all() { return { results: db.prepare(query).all(...this.params) }; },
        async run() {
          const result = db.prepare(query).run(...this.params);
          return { meta: { changes: Number(result.changes) } };
        },
      };
      return statement;
    },
    async batch(statements) {
      return statements.map((statement) => {
        const result = db.prepare(statement.query).run(...statement.params);
        return { meta: { changes: Number(result.changes) } };
      });
    },
  };

  const invoke = (updateId, submission) => worker.fetch(request("/telegram/webhook", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "mission-secret" },
    body: JSON.stringify({
      update_id: updateId,
      message: {
        from: { id: 42, first_name: "Test" },
        chat: { id: 42 },
        text: `/mission_submit founding-signal | ${submission}`,
      },
    }),
  }), {
    DB: database,
    TELEGRAM_WEBHOOK_SECRET: "mission-secret",
    TELEGRAM_BOT_TOKEN: "test-only-token",
  });

  const valid = "Forecast: I assign a 65% probability that an AI system will complete a peer-reviewed scientific discovery by 2030, because research agents are improving at literature synthesis and experiment planning. Counterargument: benchmark gains may not transfer to reproducible discoveries, and human verification may remain the bottleneck.";
  assert.equal((await invoke(1001, valid)).status, 200);
  assert.equal(db.prepare("SELECT status, submission_text FROM mission_members WHERE id = ?").get(memberId).status, "approved");
  assert.equal(db.prepare("SELECT points FROM point_ledger WHERE user_id = 1 AND reason = 'mission_completed_auto'").get().points, 20);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM point_ledger WHERE idempotency_key = ?").get(`mission:${missionId}:user:1`).count, 1);
  assert.match(sentMessages.at(-1).text, /20 FP credited/);

  assert.equal((await invoke(1002, valid)).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM point_ledger WHERE idempotency_key = ?").get(`mission:${missionId}:user:1`).count, 1);
  assert.match(sentMessages.at(-1).text, /already been approved/);
  db.close();
});
