import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { __setSqlForTests, decideApproval } from "../src/db/client.js";

test("Tahap E (D1=B): additive migration 0001 adds 'approved', decideApproval sets 'approved' (not 'succeeded'), and rollback restores old constraint", async () => {
  const pg = new PGlite();
  const upSql = fs.readFileSync(path.resolve("db/migrations/0001_task_status_approved.sql"), "utf-8");
  const downSql = fs.readFileSync(path.resolve("db/migrations/0001_task_status_approved.down.sql"), "utf-8");

  // 1. Seed pre-migration baseline schema (without 'approved')
  await pg.exec(`
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      agent TEXT NOT NULL CHECK (agent IN ('codi')),
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled')),
      objective TEXT NOT NULL,
      feature_branch TEXT NOT NULL,
      repo_full_name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE approvals (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      action_type TEXT NOT NULL,
      title TEXT NOT NULL,
      preview_summary TEXT NOT NULL,
      target_url TEXT,
      payload_digest TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      decided_at TIMESTAMPTZ
    );
  `);

  __setSqlForTests(async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ""), "");
    const r = await pg.query(text, values as any[]);
    return r.rows as any[];
  });

  try {
    // Before migration: 'approved' must fail CHECK constraint
    await assert.rejects(
      pg.query(`INSERT INTO tasks (id, agent, status, objective, feature_branch, repo_full_name) VALUES ('t_pre', 'codi', 'approved', 'o', 'feat/a', 'o/r')`)
    );

    // 2. Apply additive UP migration
    await pg.exec(upSql);
    await pg.query(`INSERT INTO tasks (id, agent, status, objective, feature_branch, repo_full_name) VALUES ('t_d1b', 'codi', 'awaiting_approval', 'o', 'feat/b', 'o/r')`);
    await pg.query(`INSERT INTO approvals (id, task_id, action_type, title, preview_summary, payload_digest) VALUES ('apr_d1b', 't_d1b', 'github_pr_merge', 'Review', 'p', 'dig_1')`);

    // 3. decideApproval -> 'approved' (NOT 'succeeded')
    const res = await decideApproval("apr_d1b", "approved", "dig_1");
    assert.deepEqual(res, { ok: true, taskId: "t_d1b" });
    const afterApprove = (await pg.query(`SELECT status FROM tasks WHERE id = 't_d1b'`)).rows[0].status;
    assert.equal(afterApprove, "approved", "D1=B requires tasks.status = 'approved', not 'succeeded'");

    // 4. Apply ROLLBACK migration -> converts 'approved' back to 'awaiting_approval' and restores old constraint
    await pg.exec(downSql);
    const afterRollback = (await pg.query(`SELECT status FROM tasks WHERE id = 't_d1b'`)).rows[0].status;
    assert.equal(afterRollback, "awaiting_approval");
    await assert.rejects(
      pg.query(`UPDATE tasks SET status = 'approved' WHERE id = 't_d1b'`)
    );
  } finally {
    __setSqlForTests(null);
  }
});
