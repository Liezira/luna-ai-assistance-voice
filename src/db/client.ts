import { neon } from "@neondatabase/serverless";
import type { EncryptedSecret } from "../security/crypto.js";

export type SqlTag = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;

let sqlOverride: SqlTag | null = null;

/** Test seam: inject an in-process Postgres (PGlite) so SQL logic can be tested without Neon. */
export function __setSqlForTests(fn: SqlTag | null) {
  sqlOverride = fn;
}

export function getSql(): SqlTag {
  if (sqlOverride) return sqlOverride;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL (Neon PostgreSQL) belum dikonfigurasi.");
  return neon(url) as unknown as SqlTag;
}

export async function getActiveEncryptedKey() {
  const sql = getSql();
  const rows = await sql`
    SELECT slot, encrypted_key, key_iv, key_tag, key_last4, status, cooldown_until, updated_at
    FROM provider_keys
    WHERE slot = 'primary'
    LIMIT 1
  `;
  return rows[0] || null;
}

export async function upsertEncryptedKey(secret: EncryptedSecret) {
  const sql = getSql();
  await sql`
    INSERT INTO provider_keys (slot, encrypted_key, key_iv, key_tag, key_last4, status, cooldown_until, updated_at)
    VALUES ('primary', ${secret.encryptedKey}, ${secret.keyIv}, ${secret.keyTag}, ${secret.keyLast4}, 'healthy', NULL, NOW())
    ON CONFLICT (slot) DO UPDATE SET
      encrypted_key = EXCLUDED.encrypted_key,
      key_iv = EXCLUDED.key_iv,
      key_tag = EXCLUDED.key_tag,
      key_last4 = EXCLUDED.key_last4,
      status = 'healthy',
      cooldown_until = NULL,
      updated_at = NOW()
  `;
}

export async function markKeyStatus(status: "healthy" | "cooldown" | "misconfigured", cooldownSec = 0) {
  const sql = getSql();
  const until = cooldownSec > 0 ? new Date(Date.now() + cooldownSec * 1000).toISOString() : null;
  await sql`
    UPDATE provider_keys
    SET status = ${status}, cooldown_until = ${until}, updated_at = NOW()
    WHERE slot = 'primary'
  `;
}

export async function getBudgetTotals() {
  const sql = getSql();
  const rows = await sql`
    SELECT
      COALESCE(SUM(CASE WHEN created_at >= DATE_TRUNC('day', NOW()) THEN estimated_cost_idr ELSE 0 END), 0) AS daily_idr,
      COALESCE(SUM(CASE WHEN created_at >= DATE_TRUNC('month', NOW()) THEN estimated_cost_idr ELSE 0 END), 0) AS monthly_idr,
      COALESCE(SUM(CASE WHEN created_at >= DATE_TRUNC('day', NOW()) THEN input_tokens + output_tokens ELSE 0 END), 0) AS daily_tokens,
      COALESCE(SUM(CASE WHEN created_at >= DATE_TRUNC('month', NOW()) THEN input_tokens + output_tokens ELSE 0 END), 0) AS monthly_tokens,
      COALESCE(COUNT(CASE WHEN created_at >= DATE_TRUNC('month', NOW()) THEN 1 END), 0) AS monthly_requests
    FROM llm_usage
    WHERE status IN ('success', 'empty')
  `;
  return {
    dailySpentIdr: Number(rows[0]?.daily_idr || 0),
    monthlySpentIdr: Number(rows[0]?.monthly_idr || 0),
    dailyTokens: Number(rows[0]?.daily_tokens || 0),
    monthlyTokens: Number(rows[0]?.monthly_tokens || 0),
    monthlyRequests: Number(rows[0]?.monthly_requests || 0)
  };
}

export async function recordLlmUsage(entry: {
  id: string;
  requestId: string;
  taskId?: string;
  modelId: string;
  purpose: string;
  status: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostIdr: number;
  latencyMs: number;
}) {
  const sql = getSql();
  await sql`
    INSERT INTO llm_usage (id, request_id, task_id, model_id, purpose, status, input_tokens, output_tokens, estimated_cost_idr, latency_ms)
    VALUES (${entry.id}, ${entry.requestId}, ${entry.taskId || null}, ${entry.modelId}, ${entry.purpose}, ${entry.status}, ${entry.inputTokens}, ${entry.outputTokens}, ${entry.estimatedCostIdr}, ${entry.latencyMs})
  `;
}

export async function getAppSetting(key: string): Promise<string | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT value
    FROM app_settings
    WHERE key = ${key}
    LIMIT 1
  `;
  const val = rows[0]?.value;
  return typeof val === "string" ? val : null;
}

/**
 * Sliding-window history for ONE conversation. (Previously this read the 6 newest messages across
 * ALL conversations, which leaked the previous chat into every new chat.)
 */
export async function getRecentMessages(
  limit: number,
  conversationId: string
): Promise<Array<{ role: "user" | "model"; text: string }>> {
  const safeLimit = Math.max(1, Math.min(6, Math.floor(limit)));
  const sql = getSql();
  const rows = await sql`
    SELECT role, content
    FROM messages
    WHERE conversation_id = ${conversationId} AND role IN ('user', 'assistant')
    ORDER BY created_at DESC, id DESC
    LIMIT ${safeLimit}
  `;
  return rows
    .reverse()
    .map((r: any) => ({
      role: (r.role === "assistant" ? "model" : "user") as "user" | "model",
      text: typeof r.content === "string" ? r.content : ""
    }))
    .filter((r: { role: "user" | "model"; text: string }) => r.text.trim().length > 0);
}

export async function pingDatabase(): Promise<boolean> {
  const sql = getSql();
  await sql`SELECT 1 AS ok`;
  return true;
}

export async function setAppSetting(key: string, value: string): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (${key}, ${value}, NOW())
    ON CONFLICT (key) DO UPDATE SET
      value = EXCLUDED.value,
      updated_at = NOW()
  `;
}

export async function listConversations(limit = 30) {
  const sql = getSql();
  const rows = await sql`
    SELECT c.id, c.title, c.created_at,
           COALESCE(MAX(m.created_at), c.created_at) AS last_active_at,
           COUNT(m.id)::int AS message_count
    FROM conversations c
    LEFT JOIN messages m ON m.conversation_id = c.id
    GROUP BY c.id, c.title, c.created_at
    ORDER BY last_active_at DESC
    LIMIT ${limit}
  `;
  return rows;
}

export async function ensureConversation(id: string, title: string) {
  const sql = getSql();
  const safeTitle = (title || "Obrolan baru").replace(/[\r\n]+/g, " ").trim().slice(0, 72) || "Obrolan baru";
  await sql`
    INSERT INTO conversations (id, title, created_at)
    VALUES (${id}, ${safeTitle}, NOW())
    ON CONFLICT (id) DO NOTHING
  `;
}

export async function saveChatMessage(params: {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  inputMode: "text" | "voice";
  content: string;
  linkedTaskId?: string;
}) {
  const sql = getSql();
  await sql`
    INSERT INTO messages (id, conversation_id, role, input_mode, content, linked_task_id, created_at)
    VALUES (${params.id}, ${params.conversationId}, ${params.role}, ${params.inputMode}, ${params.content}, ${params.linkedTaskId || null}, NOW())
  `;
}

export async function getConversationMessages(conversationId: string) {
  const sql = getSql();
  // Newest 120 messages, returned oldest-first (previously: the OLDEST 120, hiding recent turns).
  return await sql`
    SELECT * FROM (
      SELECT id, role, input_mode, content, linked_task_id, created_at
      FROM messages
      WHERE conversation_id = ${conversationId}
      ORDER BY created_at DESC, id DESC
      LIMIT 120
    ) recent
    ORDER BY created_at ASC, id ASC
  `;
}

export async function deleteConversation(conversationId: string) {
  const sql = getSql();
  await sql`DELETE FROM conversations WHERE id = ${conversationId}`;
}

export async function recordAgentExecution(entry: {
  id: string;
  traceId: string;
  agentId: string;
  stage: string;
  status: "running" | "succeeded" | "failed";
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  summary?: string;
}) {
  const sql = getSql();
  await sql`
    INSERT INTO agent_executions (id, trace_id, agent_id, stage, status, model_id, input_tokens, output_tokens, latency_ms, summary)
    VALUES (${entry.id}, ${entry.traceId}, ${entry.agentId}, ${entry.stage}, ${entry.status}, ${entry.modelId || null}, ${entry.inputTokens || 0}, ${entry.outputTokens || 0}, ${entry.latencyMs || 0}, ${entry.summary || null})
    ON CONFLICT (id) DO UPDATE SET
      status = EXCLUDED.status,
      model_id = EXCLUDED.model_id,
      input_tokens = EXCLUDED.input_tokens,
      output_tokens = EXCLUDED.output_tokens,
      latency_ms = EXCLUDED.latency_ms,
      summary = EXCLUDED.summary
  `;
}

export async function listRecentAgentExecutions(limit = 20) {
  const sql = getSql();
  return await sql`
    SELECT id, trace_id, agent_id, stage, status, model_id, input_tokens, output_tokens, latency_ms, summary, created_at
    FROM agent_executions
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
}

export type ApprovalDecisionResult =
  | { ok: true; taskId: string }
  | { ok: false; code: "NOT_FOUND" | "ALREADY_DECIDED" | "DIGEST_MISMATCH" };

/** Race-safe: the UPDATE only succeeds while the row is still 'pending', so double-submit cannot decide twice. */
export async function decideApproval(
  id: string,
  decision: "approved" | "rejected",
  expectedPayloadDigest: unknown
): Promise<ApprovalDecisionResult> {
  const sql = getSql();
  const rows = await sql`SELECT id, status, payload_digest FROM approvals WHERE id = ${id} LIMIT 1`;
  const apr = rows[0];
  if (!apr) return { ok: false, code: "NOT_FOUND" };
  if (apr.status !== "pending") return { ok: false, code: "ALREADY_DECIDED" };
  if (apr.payload_digest !== expectedPayloadDigest) return { ok: false, code: "DIGEST_MISMATCH" };

  const updated = await sql`
    UPDATE approvals
    SET status = ${decision}, decided_at = NOW()
    WHERE id = ${id} AND status = 'pending'
    RETURNING task_id
  `;
  if (updated.length === 0) return { ok: false, code: "ALREADY_DECIDED" };
  const taskId = String(updated[0].task_id);
  // D1 = B: Approve records manual owner review ('approved'); PR merge is performed manually on GitHub.
  await sql`
    UPDATE tasks
    SET status = ${decision === "approved" ? "approved" : "cancelled"}, updated_at = NOW()
    WHERE id = ${taskId}
  `;
  return { ok: true, taskId };
}

export type CodiCallbackResult = { result: "applied" | "duplicate" | "not_found"; status?: string };

/**
 * Idempotent webhook application: a task only moves out of queued/running once, so a replayed
 * (validly signed) callback cannot create duplicate approvals or overwrite a later state.
 */
export async function applyCodiCallback(p: {
  taskId: string;
  status: "awaiting_approval" | "failed";
  prUrl: string | null;
  summary: string | null;
  errorMessage: string | null;
  approval?: { id: string; title: string; preview: string; digest: string };
}): Promise<CodiCallbackResult> {
  const sql = getSql();
  const updated = await sql`
    UPDATE tasks
    SET status = ${p.status}, pr_url = ${p.prUrl}, summary = ${p.summary},
        error_message = ${p.errorMessage}, updated_at = NOW()
    WHERE id = ${p.taskId} AND status IN ('queued', 'running')
    RETURNING id
  `;
  if (updated.length === 0) {
    const existing = await sql`SELECT status FROM tasks WHERE id = ${p.taskId} LIMIT 1`;
    if (!existing[0]) return { result: "not_found" };
    return { result: "duplicate", status: String(existing[0].status) };
  }
  if (p.status === "awaiting_approval" && p.approval) {
    await sql`
      INSERT INTO approvals (id, task_id, action_type, title, preview_summary, target_url, payload_digest, status)
      VALUES (${p.approval.id}, ${p.taskId}, 'github_pr_merge', ${p.approval.title}, ${p.approval.preview},
              ${p.prUrl}, ${p.approval.digest}, 'pending')
    `;
  }
  return { result: "applied", status: p.status };
}
