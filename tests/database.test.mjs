import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
const migration = readFileSync(new URL("../db/migrations/0001_initial.sql", import.meta.url), "utf8");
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
