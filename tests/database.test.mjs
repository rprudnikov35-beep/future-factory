import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
const migration = readFileSync(new URL("../db/migrations/0001_initial.sql", import.meta.url), "utf8");
const scheduledPostsMigration = readFileSync(new URL("../db/migrations/0002_scheduled_channel_posts.sql", import.meta.url), "utf8");
const launchRescheduleMigration = readFileSync(new URL("../db/migrations/0003_reschedule_launch_post.sql", import.meta.url), "utf8");
const cancelDuplicatePostsMigration = readFileSync(new URL("../db/migrations/0004_cancel_manual_duplicate_posts.sql", import.meta.url), "utf8");
const predictionDraftsMigration = readFileSync(new URL("../db/migrations/0005_prediction_drafts.sql", import.meta.url), "utf8");
const aiContentDraftsMigration = readFileSync(new URL("../db/migrations/0006_ai_content_drafts.sql", import.meta.url), "utf8");
const seed = readFileSync(new URL("../db/seed.sql", import.meta.url), "utf8");

test("Season 01 seed creates ten measurable forecasts and is safe to rerun", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(schema);
    db.exec(seed);
    db.exec(seed);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM events").get().count, 10);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM initiatives").get().count, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM missions").get().count, 3);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM events WHERE closes_at = '2027-01-22T23:59:59Z'").get().count,
      10,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM events WHERE description NOT LIKE '%RESOLUTION:%'").get().count, 0);
  } finally {
    db.close();
  }
});

test("initial D1 migration includes every required table and referrals", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    for (const table of ["users", "events", "predictions", "votes", "initiatives", "missions", "mission_members", "point_ledger", "event_results", "audit_logs", "webhook_updates", "referrals"]) {
      assert.ok(tables.has(table), `missing ${table}`);
    }
  } finally {
    db.close();
  }
});

test("prediction drafts migration supports the button-driven forecast flow", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration);
    db.exec(predictionDraftsMigration);
    const columns = db.prepare("PRAGMA table_info(prediction_drafts)").all();
    assert.ok(columns.some((column) => column.name === "stage"));
    assert.ok(columns.some((column) => column.name === "confidence"));
    db.exec(predictionDraftsMigration);
  } finally {
    db.close();
  }
});

test("approved initiative award is 15 FP and idempotent", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(schema);
    db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (1, 'Founder')").run();
    db.prepare("INSERT INTO initiatives (slug, title, created_by) VALUES ('idea-one', 'Idea One', 1)").run();
    const award = db.prepare(`
      INSERT OR IGNORE INTO point_ledger (user_id, points, reason, reference_type, reference_id, idempotency_key, created_by)
      VALUES (?, 15, 'approved_initiative', 'initiative', ?, ?, ?)
    `);
    award.run(1, 1, "initiative:approved:1", 1);
    award.run(1, 1, "initiative:approved:1", 1);
    assert.equal(db.prepare("SELECT COALESCE(SUM(points), 0) AS points FROM point_ledger WHERE user_id = 1").get().points, 15);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM point_ledger WHERE idempotency_key = 'initiative:approved:1'").get().count, 1);
  } finally {
    db.close();
  }
});

test("leaderboard ranks active human contributors and hides usernames when absent", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(schema);
    db.prepare("INSERT INTO users (telegram_user_id, username) VALUES (1, 'alpha')").run();
    db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (2, 'Private name')").run();
    db.prepare("INSERT INTO users (telegram_user_id, username, is_bot) VALUES (3, 'a_bot', 1)").run();
    db.prepare("INSERT INTO point_ledger (user_id, points, reason) VALUES (1, 20, 'test'), (2, 35, 'test'), (3, 100, 'test')").run();
    const leaders = db.prepare(`
      SELECT CASE WHEN NULLIF(u.username, '') IS NOT NULL THEN '@' || u.username ELSE 'Community member' END AS label,
        SUM(pl.points) AS points,
        (SELECT COUNT(*) FROM predictions p WHERE p.user_id = u.id) AS forecasts
      FROM users u JOIN point_ledger pl ON pl.user_id = u.id
      WHERE u.status = 'active' AND u.is_bot = 0
      GROUP BY u.id HAVING SUM(pl.points) > 0
      ORDER BY points DESC, forecasts DESC, u.id ASC LIMIT 10
    `).all();
    assert.deepEqual(leaders.map((row) => [row.label, row.points]), [["Community member", 35], ["@alpha", 20]]);
  } finally {
    db.close();
  }
});

test("scheduled-post migration creates ten dated posts with real paragraph breaks", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration);
    db.exec(scheduledPostsMigration);
    db.exec(scheduledPostsMigration);
    const count = db.prepare("SELECT COUNT(*) AS count FROM scheduled_posts").get().count;
    const post = db.prepare("SELECT body, status FROM scheduled_posts WHERE slug = 'season-01-launch'").get();
    assert.equal(count, 10);
    assert.equal(post.status, "scheduled");
    assert.match(post.body, /\n\n/);
  } finally {
    db.close();
  }
});

test("launch post schedule is moved to the requested UTC instant", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration);
    db.exec(scheduledPostsMigration);
    db.exec(launchRescheduleMigration);
    assert.equal(
      db.prepare("SELECT scheduled_at FROM scheduled_posts WHERE slug = 'season-01-launch'").get().scheduled_at,
      "2026-12-08T18:00:00Z",
    );
  } finally {
    db.close();
  }
});

test("duplicate manually published posts are cancelled without removing their history", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration);
    db.exec(scheduledPostsMigration);
    db.exec(launchRescheduleMigration);
    db.exec(cancelDuplicatePostsMigration);
    const cancelled = db.prepare("SELECT COUNT(*) AS count FROM scheduled_posts WHERE cancelled_at IS NOT NULL").get().count;
    const queued = db.prepare("SELECT COUNT(*) AS count FROM scheduled_posts WHERE status = 'scheduled' AND cancelled_at IS NULL").get().count;
    const preserved = db.prepare("SELECT body FROM scheduled_posts WHERE slug = 'how-forecasts-work'").get();
    assert.equal(cancelled, 9);
    assert.equal(queued, 1);
    assert.ok(preserved.body.includes("How a FUTURE FACTORY forecast works"));
  } finally {
    db.close();
  }
});


test("AI content drafts migration is idempotent and preserves review states", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(migration);
    db.exec(aiContentDraftsMigration);
    db.exec(aiContentDraftsMigration);
    db.prepare("INSERT INTO users (telegram_user_id, first_name) VALUES (1, 'Admin')").run();
    db.prepare("INSERT INTO ai_content_drafts (topic, body, model, created_by) VALUES ('AI research', 'A draft post.', '@cf/zai-org/glm-4.7-flash', 1)").run();
    const draft = db.prepare("SELECT status, topic, body FROM ai_content_drafts WHERE id = 1").get();
    assert.equal(draft.status, "draft");
    assert.equal(draft.topic, "AI research");
    assert.equal(draft.body, "A draft post.");
    assert.throws(() => db.prepare("UPDATE ai_content_drafts SET status = 'live' WHERE id = 1").run());
  } finally {
    db.close();
  }
});
