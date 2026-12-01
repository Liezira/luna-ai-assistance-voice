import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  __setSqlForTests,
  applyCodiCallback,
  decideApproval,
  getBudgetTotals,
  getConversationMessages,
  getRecentMessages,
  ensureConversation,
  saveChatMessage,
  recordLlmUsage,
  getSql
} from "../src/db/client.js";

// Runs the REAL query code in src/db/client.ts against an in-process Postgres loaded with db/schema.sql.
const pg = new PGlite();

before(async () => {
  await pg.exec(fs.readFileSync(path.resolve("db/schema.sql"), "utf-8"));
  __setSqlForTests(async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ""), "");
    const r = await pg.query(text, values as any[]);
    return r.rows as any[];
  });
});

async function seedTask(id: string, status = "queued") {
  await getSql()`INSERT INTO tasks (id, agent, status, objective, feature_branch, repo_full_name) VALUES (${id}, 'codi', ${status}, 'obj', 'feat/x-y-z', 'o/r')`;
}
const count = async (table: string, where = "TRUE") => Number((await pg.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${where}`)).rows[0].n);

test("db/schema.sql applies cleanly and defines the 8 expected tables", async () => {
  const r = await pg.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1`);
  assert.deepEqual(r.rows.map((x: any) => x.table_name), [
    "agent_executions", "app_settings", "approvals", "conversations", "llm_usage", "messages", "provider_keys", "tasks"
  ]);
});

test("history window is scoped to ONE conversation (regression: new chats inherited another chat's messages)", async () => {
  await ensureConversation("conv_A", "A");
  await ensureConversation("conv_B", "B");
  await saveChatMessage({ id: "a1", conversationId: "conv_A", role: "user", inputMode: "text", content: "A question" });
  await saveChatMessage({ id: "a2", conversationId: "conv_A", role: "assistant", inputMode: "text", content: "A answer" });
  await saveChatMessage({ id: "b1", conversationId: "conv_B", role: "user", inputMode: "text", content: "B secret topic" });

  const histA = await getRecentMessages(6, "conv_A");
  assert.deepEqual(histA.map((m) => m.text), ["A question", "A answer"]);
  assert.deepEqual(histA.map((m) => m.role), ["user", "model"]);
  assert.ok(!histA.some((m) => m.text.includes("B secret")));
  assert.deepEqual(await getRecentMessages(6, "conv_does_not_exist"), []);
});

test("loading a long conversation returns the NEWEST 120 messages, oldest-first (regression: returned the oldest 120)", async () => {
  await ensureConversation("conv_long", "long");
  for (let i = 1; i <= 150; i++) {
    await saveChatMessage({ id: `m_${String(i).padStart(3, "0")}`, conversationId: "conv_long", role: i % 2 ? "user" : "assistant", inputMode: "text", content: `msg ${i}` });
  }
  const rows = await getConversationMessages("conv_long");
  assert.equal(rows.length, 120);
  assert.equal(rows[0].content, "msg 31");
  assert.equal(rows[119].content, "msg 150");
});

test("approval decision is race-safe: two concurrent decisions -> exactly one wins; wrong digest changes nothing", async () => {
  await seedTask("task_1", "awaiting_approval");
  await getSql()`INSERT INTO approvals (id, task_id, action_type, title, preview_summary, payload_digest) VALUES ('apr_1','task_1','github_pr_merge','t','p','digest-1')`;

  assert.deepEqual(await decideApproval("apr_nope", "approved", "digest-1"), { ok: false, code: "NOT_FOUND" });
  assert.deepEqual(await decideApproval("apr_1", "approved", "WRONG"), { ok: false, code: "DIGEST_MISMATCH" });
  assert.equal((await pg.query(`SELECT status FROM approvals WHERE id='apr_1'`)).rows[0].status, "pending");

  const [x, y] = await Promise.all([decideApproval("apr_1", "approved", "digest-1"), decideApproval("apr_1", "rejected", "digest-1")]);
  const wins = [x, y].filter((r) => r.ok);
  assert.equal(wins.length, 1, "exactly one concurrent decision may succeed");
  assert.equal([x, y].find((r) => !r.ok && r.code === "ALREADY_DECIDED") !== undefined, true);
  const final = (await pg.query(`SELECT status FROM approvals WHERE id='apr_1'`)).rows[0].status;
  assert.ok(final === "approved" || final === "rejected");
  assert.deepEqual(await decideApproval("apr_1", "approved", "digest-1"), { ok: false, code: "ALREADY_DECIDED" });
});

test("Codi webhook is idempotent: replay creates no duplicate approval and cannot overwrite a later state", async () => {
  await seedTask("task_2", "queued");
  const cb = (status: "awaiting_approval" | "failed", approvalId: string) =>
    applyCodiCallback({
      taskId: "task_2", status, prUrl: "https://github.com/o/r/pull/1", summary: "s", errorMessage: null,
      approval: status === "awaiting_approval" ? { id: approvalId, title: "Review", preview: "p", digest: "d" } : undefined
    });

  assert.deepEqual(await cb("awaiting_approval", "apr_a"), { result: "applied", status: "awaiting_approval" });
  assert.equal(await count("approvals", "task_id='task_2'"), 1);

  assert.deepEqual(await cb("awaiting_approval", "apr_b"), { result: "duplicate", status: "awaiting_approval" });
  assert.equal(await count("approvals", "task_id='task_2'"), 1, "replay must not add a second approval");

  assert.deepEqual(await cb("failed", "apr_c"), { result: "duplicate", status: "awaiting_approval" });
  assert.equal((await pg.query(`SELECT status FROM tasks WHERE id='task_2'`)).rows[0].status, "awaiting_approval");

  assert.deepEqual(await applyCodiCallback({ taskId: "task_missing", status: "failed", prUrl: null, summary: null, errorMessage: "x" }), { result: "not_found" });
});

test("budget totals count success + empty responses (tokens were spent) but not failed calls", async () => {
  const base = { requestId: "r", modelId: "m", purpose: "specialist", latencyMs: 1 };
  await recordLlmUsage({ ...base, id: "u1", status: "success", inputTokens: 100, outputTokens: 50, estimatedCostIdr: 1.8 });
  await recordLlmUsage({ ...base, id: "u2", status: "empty", inputTokens: 200, outputTokens: 0, estimatedCostIdr: 2.4 });
  await recordLlmUsage({ ...base, id: "u3", status: "error_503", inputTokens: 0, outputTokens: 0, estimatedCostIdr: 0 });
  const t = await getBudgetTotals();
  assert.equal(t.monthlyRequests, 2);
  assert.equal(t.monthlyTokens, 350);
});
