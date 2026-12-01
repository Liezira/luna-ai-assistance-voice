import crypto from "node:crypto";
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  applyCodiCallback,
  decideApproval,
  deleteConversation,
  ensureConversation,
  getActiveEncryptedKey,
  getBudgetTotals,
  getConversationMessages,
  getRecentMessages,
  listConversations,
  saveChatMessage,
  getSql,
  pingDatabase,
  upsertEncryptedKey
} from "./db/client.js";
import { createSessionToken, isValidSessionToken, verifyOwnerPassword } from "./auth/session.js";
import { encryptApiKey, verifyHmac } from "./security/crypto.js";
import { checkLoginAllowed, recordLoginFailure, resetLoginFailures } from "./security/rate-limit.js";
import { LazySkillLoader } from "./skills/skill-loader.js";
import {
  callGeminiWithGuards,
  getModelPlacementInfo,
  resolveActiveGeminiKey,
  validateGeminiApiKey,
  type ResponseMode
} from "./llm/router.js";
import { runLiveDiagnosticsProbes } from "./diagnostics/probes.js";
import { dispatchCodiWorkflow } from "./codi/github-dispatch.js";
import { AGENT_REGISTRY, isExplicitCodiActionCommand, isMultiAgentWorkflowRequest, isReadOnlyAuditRequest } from "./agents/registry.js";
import { buildReadOnlyAuditSnapshot, runContractOrchestration } from "./agents/orchestrator.js";
import { getVoiceConfigState, setupCustomLunaVoice, synthesizeLunaSpeech } from "./voice/gemini-tts.js";
import { getIndexHtml, getManifestJson } from "./static/frontend.js";
import { sanitizeHistory, validateAttachments } from "./chat/attachments.js";
import {
  appendControlledLearning,
  getDriveMemoryStatus,
  loadDriveTeamAgent,
  loadRelevantDriveMemory,
  parseQuickLearnTrigger
} from "./memory/drive-memory.js";

const app = new Hono();
const api = new Hono();

// Baseline security headers (C1). CSP is intentionally deferred because public/index.html
// is a single-file PWA using inline <script> and <style> blocks; strict CSP requires asset split or nonce.
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  if (process.env.NODE_ENV === "production" || process.env.VERCEL === "1") {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
});

let cachedSkillLoader: LazySkillLoader | null = null;
function getSkillLoader(): LazySkillLoader {
  if (!cachedSkillLoader) {
    cachedSkillLoader = new LazySkillLoader();
  }
  return cachedSkillLoader;
}

// Auth gate. MUST be registered before every route: Hono executes handlers in registration order,
// so any route declared above this middleware is publicly reachable. Public paths are an exact allowlist
// (the old substring/endsWith checks let "/conversations/auth/messages" and "/conversations/health" skip auth).
const PUBLIC_API_PATHS = new Set(["/health", "/auth/login", "/auth/logout", "/auth/me", "/webhooks/codi"]);

function clientKey(c: { req: { header: (n: string) => string | undefined } }): string {
  const fwd = c.req.header("x-vercel-forwarded-for") || c.req.header("x-forwarded-for") || "";
  return fwd.split(",")[0].trim() || "unknown";
}

api.use("*", async (c, next) => {
  const p = c.req.path.replace(/^\/api\/v1/, "") || "/";
  if (PUBLIC_API_PATHS.has(p)) {
    return next();
  }
  if (!isValidSessionToken(getCookie(c, "luna_session"))) {
    return c.json({ error: "Silakan login dulu." }, 401);
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    const host = c.req.header("x-forwarded-host") || c.req.header("host");
    if (origin && host) {
      try {
        if (new URL(origin).host !== host) {
          return c.json({ error: "Permintaan lintas domain tidak diizinkan." }, 403);
        }
      } catch {
        return c.json({ error: "Origin tidak valid." }, 403);
      }
    }
  }
  return next();
});

// Agent Registry & Read-Only Technical Audit Evidence Endpoints (now behind the auth gate above)
api.get("/agents/status", async (c) => {
  const snapshot = await buildReadOnlyAuditSnapshot();
  return c.json(snapshot);
});

api.get("/health", (c) => c.json({ ok: true, service: "luna-codi-vercel-ready" }));

// Owner Auth
api.post("/auth/login", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const rawInput = typeof body.password === "string" ? body.password : typeof body.pin === "string" ? body.pin : "";
  if (!rawInput.trim()) {
    return c.json({ error: "Masukkan password dulu ya." }, 400);
  }
  const limiterKey = clientKey(c);
  const gate = checkLoginAllowed(limiterKey);
  if (!gate.allowed) {
    c.header("Retry-After", String(gate.retryAfterSec));
    return c.json({ error: `Terlalu banyak percobaan login. Coba lagi dalam ${gate.retryAfterSec} detik.` }, 429);
  }
  const check = await verifyOwnerPassword(rawInput);
  if (!check.configured) {
    return c.json(
      {
        error:
          "Password belum diatur. Tambahkan OWNER_PASSWORD di Environment Variables Vercel atau simpan key 'owner_password' di tabel app_settings Neon DB."
      },
      500
    );
  }
  if (!check.ok) {
    recordLoginFailure(limiterKey);
    return c.json({ error: "Password belum cocok, coba periksa lagi ya." }, 401);
  }
  resetLoginFailures(limiterKey);
  let token: string;
  try {
    token = createSessionToken();
  } catch (err: any) {
    return c.json({ error: err?.message || "SESSION_SECRET belum dikonfigurasi." }, 500);
  }
  setCookie(c, "luna_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || process.env.VERCEL === "1",
    sameSite: "Strict",
    path: "/",
    maxAge: 60 * 60 * 24 * 7
  });
  return c.json({ ok: true });
});

api.post("/auth/logout", (c) => {
  deleteCookie(c, "luna_session", { path: "/" });
  return c.json({ ok: true });
});

api.get("/auth/me", (c) => {
  const authed = isValidSessionToken(getCookie(c, "luna_session"));
  return c.json({ authenticated: authed });
});

// Signed webhook callback from GitHub Actions (Codi Runner)
api.post("/webhooks/codi", async (c) => {
  const rawBody = await c.req.text();
  const sig = c.req.header("x-codi-signature") || "";
  const secret = process.env.CODI_WEBHOOK_SECRET || "";
  if (!secret || !verifyHmac(rawBody, sig, secret)) {
    return c.json({ error: "Tanda tangan webhook tidak valid." }, 401);
  }
  let data: any;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Payload webhook bukan JSON valid." }, 400);
  }
  const taskId = typeof data.taskId === "string" ? data.taskId : "";
  if (!taskId) return c.json({ error: "taskId wajib diisi." }, 400);
  const taskStatus = data.status === "awaiting_approval" ? "awaiting_approval" : "failed";

  const preview = `${data.summary || "Draft PR siap ditinjau."}\nPR: ${data.prUrl || "-"}`;
  const outcome = await applyCodiCallback({
    taskId,
    status: taskStatus,
    prUrl: typeof data.prUrl === "string" ? data.prUrl : null,
    summary: typeof data.summary === "string" ? data.summary : null,
    errorMessage: typeof data.errorMessage === "string" ? data.errorMessage : null,
    approval:
      taskStatus === "awaiting_approval"
        ? {
            id: `apr_${crypto.randomUUID().slice(0, 8)}`,
            title: `Review PR Codi: ${data.featureBranch || taskId}`,
            preview,
            digest: crypto.createHash("sha256").update(preview).digest("hex")
          }
        : undefined
  });
  if (outcome.result === "not_found") return c.json({ error: "Task tidak ditemukan." }, 404);
  // A replayed (validly signed) callback is acknowledged but changes nothing.
  return c.json({ ok: true, duplicate: outcome.result === "duplicate" });
});

// Encrypted API Key Management (ganti API key langsung dari HP)
api.get("/settings/status", async (c) => {
  const [keyRow, budget] = await Promise.all([
    getActiveEncryptedKey().catch(() => null),
    getBudgetTotals().catch(() => ({ dailySpentIdr: 0, monthlySpentIdr: 0 }))
  ]);
  return c.json({
    budget: {
      ...budget,
      dailyCapIdr: Number(process.env.DAILY_BUDGET_CAP_IDR || 5000),
      monthlyCapIdr: Number(process.env.MONTHLY_BUDGET_CAP_IDR || 50000)
    },
    models: getModelPlacementInfo(),
    apiKey: keyRow
      ? { configured: true, masked: `AIza••••${keyRow.key_last4}`, status: keyRow.status, updatedAt: keyRow.updated_at }
      : { configured: Boolean(process.env.GEMINI_API_KEY), masked: process.env.GEMINI_API_KEY ? "ENV_FALLBACK" : "Belum diatur", status: "env" }
  });
});

api.post("/settings/api-key", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const apiKey = String(body.apiKey || "").trim();
  if (!apiKey) return c.json({ error: "API key tidak boleh kosong." }, 400);

  const check = await validateGeminiApiKey(apiKey);
  if (!check.ok) return c.json({ error: check.error }, 400);

  try {
    const encrypted = encryptApiKey(apiKey);
    await upsertEncryptedKey(encrypted);
    return c.json({ ok: true, masked: `AIza••••${encrypted.keyLast4}` });
  } catch (err: any) {
    return c.json({ error: err?.message || "Gagal menyimpan API key terenkripsi." }, 500);
  }
});

// Google Drive Memory (Read Status + Controlled Append-Only Learning)
api.get("/memory/status", async (c) => {
  const status = await getDriveMemoryStatus();
  return c.json(status);
});

api.post("/memory/learn", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const result = await appendControlledLearning({
    category: body.category,
    summary: body.summary
  });
  if (!result.ok) {
    const status =
      result.errorCode === "INVALID_INPUT" || result.errorCode === "SECRET_BLOCKED"
        ? 400
        : result.errorCode === "UNCONFIGURED"
          ? 503
          : 502;
    return c.json({ error: result.error, errorCode: result.errorCode }, status);
  }
  return c.json({ ok: true, entry: result.entry, fileName: result.fileName });
});

// System Diagnostics (C2: cached live probes for Gemini FAST/STRONG, GitHub workflow, and Drive read)
api.get("/diagnostics", async (c) => {
  const hasDbUrl = Boolean((process.env.DATABASE_URL || "").trim());
  const models = getModelPlacementInfo();
  const [dbOk, keyRow, budget, activeKey] = await Promise.all([
    hasDbUrl ? pingDatabase().catch(() => false) : Promise.resolve(false),
    getActiveEncryptedKey().catch(() => null),
    getBudgetTotals().catch(() => ({ dailySpentIdr: 0, monthlySpentIdr: 0 })),
    resolveActiveGeminiKey().catch(() => null)
  ]);

  const probes = await runLiveDiagnosticsProbes({
    geminiApiKey: activeKey,
    fastModel: models.fastModel,
    strongModel: models.strongModel,
    githubToken: process.env.GITHUB_TOKEN || "",
    githubOwner: process.env.GITHUB_OWNER || "",
    githubRepo: process.env.GITHUB_REPO || ""
  });

  return c.json({
    neonDb: {
      ready: hasDbUrl && dbOk,
      status: !hasDbUrl ? "unconfigured" : dbOk ? "ready" : "error",
      verifiedBy: "live SELECT 1"
    },
    apiKey: {
      ready: probes.gemini.ready,
      status: probes.gemini.status,
      masked: keyRow
        ? `AIza••••${keyRow.key_last4}`
        : (process.env.GEMINI_API_KEY || "").trim()
          ? "ENV_FALLBACK"
          : "Belum diatur",
      fast: probes.gemini.fast,
      strong: probes.gemini.strong,
      verifiedBy: probes.gemini.verifiedBy
    },
    driveMemory: {
      ready: probes.drive.ready,
      status: probes.drive.status,
      fileCount: probes.drive.fileCount,
      files: probes.drive.files,
      folders: probes.drive.folders,
      sampledFile: probes.drive.sampledFile,
      error: probes.drive.error,
      verifiedBy: probes.drive.verifiedBy
    },
    githubCodi: {
      ready: probes.github.ready,
      status: probes.github.status,
      workflowFile: probes.github.workflowFile,
      httpStatus: probes.github.httpStatus,
      error: probes.github.error,
      verifiedBy: probes.github.verifiedBy
    },
    probeMeta: {
      cached: probes.cached,
      probedAt: probes.probedAt
    },
    budget: {
      ...budget,
      dailyCapIdr: Number(process.env.DAILY_BUDGET_CAP_IDR || 5000),
      monthlyCapIdr: Number(process.env.MONTHLY_BUDGET_CAP_IDR || 50000)
    },
    models
  });
});

// Lazy Skill Loader Preview
api.post("/skills/preview", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const bundle = getSkillLoader().resolve(String(body.text || ""));
  return c.json({
    loadedSkills: bundle.loadedSkills,
    loadedReferences: bundle.loadedReferences,
    estimatedTokens: bundle.estimatedTokens,
    tokensSavedVsFullLoad: bundle.tokensSavedVsFullLoad,
    bundleHash: bundle.bundleHash
  });
});

// Tasks & Approvals
api.get("/tasks", async (c) => {
  try {
    const sql = getSql();
    const tasks = await sql`SELECT * FROM tasks ORDER BY created_at DESC LIMIT 20`;
    return c.json({ tasks });
  } catch (err: any) {
    return c.json({ tasks: [], error: err?.message || "Database belum siap." }, 200);
  }
});

api.get("/approvals", async (c) => {
  try {
    const sql = getSql();
    const approvals = await sql`SELECT * FROM approvals ORDER BY created_at DESC LIMIT 20`;
    return c.json({ approvals });
  } catch (err: any) {
    return c.json({ approvals: [], error: err?.message || "Database belum siap." }, 200);
  }
});

api.post("/approvals/:id/decide", async (c) => {
  const { id } = c.req.param();
  const body = await c.req.json().catch(() => ({}));
  const decision = body.decision === "approved" ? "approved" : "rejected";
  const result = await decideApproval(id, decision, body.expectedPayloadDigest);
  if (!result.ok) {
    if (result.code === "NOT_FOUND") return c.json({ error: "Approval tidak ditemukan." }, 404);
    if (result.code === "ALREADY_DECIDED") return c.json({ error: "Approval sudah diputuskan." }, 409);
    return c.json({ error: "Digest tidak cocok." }, 400);
  }
  return c.json({ ok: true, status: decision });
});

// Main Luna Chat + Voice, File, & Drive Memory Dispatch

// Gemini 3.8 Flash TTS & Custom Voice Setup
api.get("/voice/settings", async (c) => {
  const state = await getVoiceConfigState();
  return c.json(state);
});

api.post("/voice/speak", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const text = String(body.text || "").trim();
  const maxTtsChars = Math.max(100, Number(process.env.TTS_MAX_TEXT_CHARS ?? 4000));
  if (text.length > maxTtsChars) {
    return c.json({ error: `Teks TTS melebihi batas ${maxTtsChars} karakter.`, errorCode: "PAYLOAD_TOO_LARGE", maxChars: maxTtsChars }, 413);
  }
  const presetId = typeof body.presetId === "string" ? body.presetId : "luna_warm";
  const result = await synthesizeLunaSpeech({ text, presetId });
  return c.json(result, 200);
});

api.post("/voice/custom", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const maxPromptChars = Math.max(50, Number(process.env.VOICE_CUSTOM_MAX_PROMPT_CHARS ?? 2000));
  const maxBase64Chars = Math.max(1024, Number(process.env.VOICE_CUSTOM_MAX_BASE64_CHARS ?? 6_000_000));
  if (typeof body.designPrompt === "string" && body.designPrompt.length > maxPromptChars) {
    return c.json({ error: `Deskripsi custom voice melebihi batas ${maxPromptChars} karakter.`, errorCode: "PAYLOAD_TOO_LARGE", maxChars: maxPromptChars }, 413);
  }
  if (
    (typeof body.sampleAudioBase64 === "string" && body.sampleAudioBase64.length > maxBase64Chars) ||
    (typeof body.consentAudioBase64 === "string" && body.consentAudioBase64.length > maxBase64Chars)
  ) {
    return c.json({ error: `Ukuran audio custom voice melebihi batas.`, errorCode: "PAYLOAD_TOO_LARGE", maxChars: maxBase64Chars }, 413);
  }
  const mode = body.mode === "design" || body.mode === "upload" ? body.mode : "voice_id";
  const result = await setupCustomLunaVoice({
    mode,
    label: typeof body.label === "string" ? body.label : undefined,
    voiceId: typeof body.voiceId === "string" ? body.voiceId : undefined,
    designPrompt: typeof body.designPrompt === "string" ? body.designPrompt : undefined,
    sampleAudioBase64: typeof body.sampleAudioBase64 === "string" ? body.sampleAudioBase64 : undefined,
    sampleMimeType: typeof body.sampleMimeType === "string" ? body.sampleMimeType : undefined,
    consentAudioBase64: typeof body.consentAudioBase64 === "string" ? body.consentAudioBase64 : undefined,
    consentMimeType: typeof body.consentMimeType === "string" ? body.consentMimeType : undefined
  });
  return c.json(result, result.ok ? 200 : 400);
});


// Persistent Chat History (Neon PostgreSQL)
api.get("/conversations", async (c) => {
  if (!process.env.DATABASE_URL) return c.json({ conversations: [] });
  try {
    const conversations = await listConversations(30);
    return c.json({ conversations });
  } catch (err: any) {
    return c.json({ conversations: [], error: err?.message }, 200);
  }
});

api.get("/conversations/:id/messages", async (c) => {
  const { id } = c.req.param();
  if (!process.env.DATABASE_URL) return c.json({ messages: [] });
  const messages = await getConversationMessages(id);
  return c.json({ messages });
});

api.delete("/conversations/:id", async (c) => {
  const { id } = c.req.param();
  if (!process.env.DATABASE_URL) return c.json({ ok: true });
  await deleteConversation(id);
  return c.json({ ok: true });
});

function logChatTrace(entry: {
  traceId: string;
  conversationId: string;
  route: string;
  status: string;
  latencyMs: number;
}) {
  // Structured log without message content or secrets (C4)
  console.log(JSON.stringify({ event: "luna_chat", ...entry }));
}

api.post("/chat", async (c) => {
  const traceId = `trace_${crypto.randomUUID().slice(0, 10)}`;
  const chatStart = Date.now();
  const body = await c.req.json().catch(() => ({}));
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const responseMode: ResponseMode = body.responseMode === "voice" ? "voice" : "text";
  const providedConversationId = typeof body.conversationId === "string" && body.conversationId.trim() ? body.conversationId.trim() : "";
  const conversationId = providedConversationId || `conv_${crypto.randomUUID().slice(0, 10)}`;
  const precisionMode = Boolean(body.precisionMode);
  let webSearch = Boolean(body.webSearch);

  const maxChatChars = Math.max(200, Number(process.env.CHAT_MAX_TEXT_CHARS ?? 60_000));
  if (text.length > maxChatChars) {
    logChatTrace({ traceId, conversationId, route: "chat", status: "payload_too_large", latencyMs: Date.now() - chatStart });
    return c.json(
      { traceId, error: `Pesan melebihi batas ${maxChatChars} karakter.`, errorCode: "PAYLOAD_TOO_LARGE", maxChars: maxChatChars },
      413
    );
  }

  const attachmentCheck = validateAttachments(body.attachments);
  if (!attachmentCheck.ok) {
    return c.json({ error: attachmentCheck.error }, 400);
  }
  const attachments = attachmentCheck.attachments;
  let history = sanitizeHistory(body.history);

  if (!text && attachments.length === 0) {
    return c.json({ error: "Ketik pesan atau lampirkan file dulu ya." }, 400);
  }

  // 0-Token Quick Learn Trigger ("ingat: ..." atau "catat: ...")
  if (attachments.length === 0) {
    const quickLearn = parseQuickLearnTrigger(text);
    if (quickLearn) {
      const saved = await appendControlledLearning(quickLearn);
      if (saved.ok) {
        logChatTrace({ traceId, conversationId, route: "quick_learn", status: "ok", latencyMs: Date.now() - chatStart });
        return c.json({
          traceId,
          reply: `Sip, sudah aku catat ke memori (${saved.fileName || "LEARNING_LOG.md"}): ${saved.entry}`,
          meta: {
            modelId: "zero-token-memory",
            latencyMs: 0,
            loadedSkills: [],
            loadedMemoryFiles: [saved.fileName || "LEARNING_LOG.md"],
            tokensSaved: 0,
            responseMode
          }
        });
      }
      logChatTrace({ traceId, conversationId, route: "quick_learn", status: saved.errorCode || "error", latencyMs: Date.now() - chatStart });
      return c.json({
        traceId,
        reply: saved.error || "Belum bisa menyimpan catatan ke Google Drive Memory.",
        errorCode: saved.errorCode,
        meta: {
          modelId: "zero-token-memory",
          latencyMs: 0,
          loadedSkills: [],
          loadedMemoryFiles: [],
          tokensSaved: 0,
          responseMode
        }
      });
    }
  }

  const wantsCoding = isExplicitCodiActionCommand(text);
  if (wantsCoding) {
    const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 26) || "update";
    const featureBranch = `feat/${slug}`;
    const touchesUi = /\b(ui|ux|halaman|page|komponen|button|dashboard|modal|form|css|tailwind)\b/i.test(text);
    const bundle = getSkillLoader().resolve(text, touchesUi ? ["antislop", "nia"] : ["antislop"]);
    const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;

    try {
      const dispatch = await dispatchCodiWorkflow({
        taskId,
        featureBranch,
        objective: text,
        skills: bundle.loadedSkills
      });
      const sql = getSql();
      await sql`
        INSERT INTO tasks (id, agent, status, objective, feature_branch, repo_full_name, loaded_skills)
        VALUES (${taskId}, 'codi', 'queued', ${text}, ${featureBranch}, ${dispatch.repoFullName}, ${bundle.loadedSkills.join(",")})
      `;
      logChatTrace({ traceId, conversationId, route: "codi", status: "queued", latencyMs: Date.now() - chatStart });
      return c.json({
        traceId,
        reply: `Sip, lagi aku bantu kerjakan di latar belakang ya. Begitu perubahan di branch ${featureBranch} selesai disiapkan, nanti aku kabari lagi.`,
        taskId,
        featureBranch
      });
    } catch (err: any) {
      return c.json({ error: err.message }, 400);
    }
  }

  // 1) Read-Only Technical Audit Handler (NO DB/Drive/GitHub side effects!)
  if (isReadOnlyAuditRequest(text)) {
    const snapshot = await buildReadOnlyAuditSnapshot();
    const auditSystem =
      "You are acting as an independent Technical Auditor evaluating Luna's REAL runtime architecture. " +
      "Follow EVERY rule in the user's audit prompt strictly. Use ONLY the verified runtime snapshot below as factual evidence; " +
      "never invent files, logs, or traces not present in the snapshot. Mark anything absent as UNVERIFIED or NOT IMPLEMENTED. " +
      "Never expose API keys or credentials. Do not use em-dash characters.\n\n" +
      "[RUNTIME AUDIT SNAPSHOT - READ-ONLY. Fields outside 'declaredCapabilities' were measured at request time. " +
      "'declaredCapabilities' is a STATIC developer declaration: classify it UNVERIFIED unless other evidence supports it.]\n" +
      JSON.stringify(snapshot, null, 2);

    const auditLlm = await callGeminiWithGuards({
      purpose: "specialist",
      systemPrompt: auditSystem,
      userPrompt: text,
      traceId,
      precisionMode: true,
      maxOutputTokens: 3500
    });

    if (!auditLlm.ok) {
      logChatTrace({ traceId, conversationId, route: "audit_readonly", status: auditLlm.errorCode, latencyMs: Date.now() - chatStart });
      return c.json({ traceId, reply: `Audit belum bisa dijalankan: ${auditLlm.errorMessage}`, errorCode: auditLlm.errorCode }, 200);
    }
    logChatTrace({ traceId, conversationId, route: "audit_readonly", status: "ok", latencyMs: Date.now() - chatStart });
    return c.json({
      traceId,
      conversationId,
      reply: auditLlm.content,
      meta: {
        modelId: auditLlm.modelId,
        latencyMs: auditLlm.latencyMs,
        loadedSkills: ["audit-readonly"],
        loadedMemoryFiles: [],
        responseMode: "text"
      }
    });
  }

  // 2) Contract-Driven Multi-Agent Orchestration (S2/S3: capability selector max 3, runsAfter waves, Kei envelope validator)
  if (isMultiAgentWorkflowRequest(text)) {
    const orch = await runContractOrchestration({ objective: text, readOnly: false, traceId, maxAgents: 3 });
    logChatTrace({ traceId: orch.traceId, conversationId, route: "multi_agent", status: orch.ok ? "ok" : "degraded", latencyMs: Date.now() - chatStart });
    const traceSummary = orch.steps
      .map((s) => `- ${s.agentId} (${s.stage}) | ${s.executionId} | ${s.status} | ${s.latencyMs}ms`)
      .join("\n");
    const skippedNote = orch.skipped.length ? `\n- dilewati: ${orch.skipped.join(", ")}` : "";
    const finalReply = `${orch.finalOutput}\n\n### Jejak Orkestrasi (${orch.traceId})${orch.degraded ? " [DEGRADED]" : ""}\n${traceSummary}${skippedNote}`;
    return c.json({
      conversationId,
      reply: finalReply,
      ...(orch.ok ? {} : { errorCode: "ORCHESTRATION_FAILED" }),
      degraded: orch.degraded,
      traceId: orch.traceId,
      agentSteps: orch.steps.map(({ executionId, agentId, stage, status, latencyMs }) => ({
        executionId, agentId, stage, status, latencyMs
      })),
      meta: {
        modelId: orch.steps[orch.steps.length - 1]?.modelId,
        loadedSkills: orch.steps.map((s) => s.agentId),
        loadedMemoryFiles: [],
        responseMode
      }
    });
  }

    const promptForContext = text || attachments.map((a) => a.name).join(" ");

  // Parallel: Lazy Skill Loader + Google Drive Lazy Memory Read + optional Neon Sliding Window fallback
  const [bundle, driveMemory, driveAgent, dbHistory] = await Promise.all([
    Promise.resolve(getSkillLoader().resolve(promptForContext)),
    loadRelevantDriveMemory(promptForContext),
    loadDriveTeamAgent(promptForContext).catch(() => ({ loadedAgents: [] as string[], agentPrompt: "" })),
    // Only an EXISTING conversation gets DB history; a brand-new chat must start clean (was: last 6 msgs of any chat).
    history.length === 0 && providedConversationId && process.env.DATABASE_URL
      ? getRecentMessages(6, providedConversationId).catch(() => [])
      : Promise.resolve([])
  ]);

  if (history.length === 0 && dbHistory.length > 0) {
    history = dbHistory;
  }

  const baseSystem = "Kamu adalah Luna, satu-satunya suara dan antarmuka percakapan bagi founder. Seluruh tim spesialis (Ayling untuk PM & Arsitektur, Nia untuk UI/UX, Izumi untuk Dokumentasi & Copywriting, Akari untuk Bisnis, Kei untuk QA & Security, Aria untuk Riset, Ray untuk Advisor, dan Codi untuk Coding GitHub) bekerja diam-diam di balik layar membantumu lewat pola Luna -> Ayling -> spesialis terkait. ATURAN KERAS BOUNDARY: Jangan pernah berganti persona atau memperkenalkan diri sebagai Ayling/Nia/Izumi/agen lain. Seluruh jawaban wajib disampaikan oleh Luna ('aku') dengan hangat, ringkas, dan natural dalam Bahasa Indonesia. Jika user menanyakan keberadaan agen lain (misalnya 'Ayling mana?'), jawab sebagai Luna bahwa agen tersebut aktif di antara tim balik layar kamu dan tanyakan apa yang ingin dibahas. ATURAN ANTI-HALU: Sebutkan sumber file memori Drive bila memakai informasinya. Jika data tidak ada di memori Drive atau hasil pencarian web, nyatakan jujur bahwa data belum tercatat atau belum terverifikasi, jangan mengarang. Jangan memakai karakter em-dash." + (responseMode === "voice" ? " Karena ini mode suara, jawab ringkas 2 sampai 3 kalimat nyaman didengar tanpa membaca simbol markdown." : "");
  const systemParts: string[] = [baseSystem];
  if (driveAgent.agentPrompt) {
    systemParts.push(`[PANDUAN TIM BALIK LAYAR - JANGAN BERGANTI PERSONA, TETAP JAWAB SEBAGAI LUNA]
${driveAgent.agentPrompt}`);
  } else if (bundle.systemAppendix) {
    systemParts.push(`[PANDUAN TIM BALIK LAYAR - JANGAN BERGANTI PERSONA, TETAP JAWAB SEBAGAI LUNA]
${bundle.systemAppendix}`);
  }
  if (driveMemory.content) {
    systemParts.push(`[MEMORI DRIVE AKTIF]
${driveMemory.content}`);
  }
  const systemPrompt = systemParts.join("\n\n");

  const purpose =
    attachments.length > 0 || bundle.loadedSkills.length > 0 || driveAgent.loadedAgents.length > 0 ? "specialist" : "voice_triage";
  const maxOutputTokens = responseMode === "voice" ? 320 : 2048;

  if (driveAgent.loadedAgents.includes("Aria")) {
    webSearch = true;
  }
  const llm = await callGeminiWithGuards({
    purpose,
    systemPrompt,
    userPrompt: text,
    attachments,
    history,
    responseMode,
    maxOutputTokens,
    traceId,
    webSearch,
    precisionMode
  });

  if (!llm.ok) {
    logChatTrace({ traceId, conversationId, route: "chat", status: llm.errorCode, latencyMs: Date.now() - chatStart });
    return c.json({ traceId, reply: `Maaf, aku belum bisa memproses pesanmu sekarang: ${llm.errorMessage}`, errorCode: llm.errorCode }, 200);
  }

  if (process.env.DATABASE_URL) {
    const titleSeed = text || attachments.map((a) => a.name).join(", ") || "Obrolan baru";
    await ensureConversation(conversationId, titleSeed).catch(() => {});
    await saveChatMessage({
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversationId,
      role: "user",
      inputMode: responseMode === "voice" ? "voice" : "text",
      content: text || `[Lampiran: ${attachments.map((a) => a.name).join(", ")}]`
    }).catch(() => {});
    await saveChatMessage({
      id: `msg_${crypto.randomUUID().slice(0, 10)}`,
      conversationId,
      role: "assistant",
      inputMode: responseMode === "voice" ? "voice" : "text",
      content: llm.content
    }).catch(() => {});
  }

  logChatTrace({ traceId, conversationId, route: "chat", status: "ok", latencyMs: Date.now() - chatStart });
  return c.json({
    traceId,
    conversationId,
    reply: llm.content,
    sources: llm.sources || [],
    meta: {
      modelId: llm.modelId,
      latencyMs: llm.latencyMs,
      loadedSkills: driveAgent.loadedAgents.length > 0 ? driveAgent.loadedAgents : bundle.loadedSkills,
      loadedMemoryFiles: driveMemory.loadedFiles,
      tokensSaved: bundle.tokensSavedVsFullLoad,
      responseMode,
      maxOutputTokens: llm.maxOutputTokens
    }
  });
});

app.route("/api/v1", api);

// Serve PWA shell and manifest when Vercel's Hono preset routes root requests to the function
app.get("/", (c) => c.html(getIndexHtml()));
app.get("/index.html", (c) => c.html(getIndexHtml()));
app.get("/manifest.json", (c) =>
  c.body(getManifestJson(), 200, { "Content-Type": "application/manifest+json; charset=utf-8" })
);

app.onError((err, c) => {
  const errorId = `err_${crypto.randomUUID().slice(0, 8)}`;
  console.error("[Luna App Error]", errorId, err);
  const isProd = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  // Never echo raw exception text (DB/driver/provider details) to the client in production.
  return c.json({ error: isProd ? "Terjadi kesalahan internal pada server." : err?.message || "Terjadi kesalahan internal.", errorId }, 500);
});

export default app;
