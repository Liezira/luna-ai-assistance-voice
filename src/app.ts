import crypto from "node:crypto";
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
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
import { LazySkillLoader } from "./skills/skill-loader.js";
import {
  callGeminiWithGuards,
  getModelPlacementInfo,
  validateGeminiApiKey,
  type ResponseMode
} from "./llm/router.js";
import { dispatchCodiWorkflow } from "./codi/github-dispatch.js";
import { AGENT_REGISTRY, isExplicitCodiActionCommand, isMultiAgentWorkflowRequest, isReadOnlyAuditRequest } from "./agents/registry.js";
import { buildReadOnlyAuditSnapshot, runMultiAgentOrchestration } from "./agents/orchestrator.js";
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

let cachedSkillLoader: LazySkillLoader | null = null;
function getSkillLoader(): LazySkillLoader {
  if (!cachedSkillLoader) {
    cachedSkillLoader = new LazySkillLoader();
  }
  return cachedSkillLoader;
}

// Public health check

// Agent Registry & Read-Only Technical Audit Evidence Endpoints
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
    return c.json({ error: "Password belum cocok, coba periksa lagi ya." }, 401);
  }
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
  const sql = getSql();
  const taskStatus = data.status === "awaiting_approval" ? "awaiting_approval" : "failed";

  await sql`
    UPDATE tasks
    SET status = ${taskStatus}, pr_url = ${data.prUrl || null}, summary = ${data.summary || null},
        error_message = ${data.errorMessage || null}, updated_at = NOW()
    WHERE id = ${data.taskId}
  `;

  if (taskStatus === "awaiting_approval") {
    const preview = `${data.summary || "Draft PR siap ditinjau."}\nPR: ${data.prUrl || "-"}`;
    const digest = crypto.createHash("sha256").update(preview).digest("hex");
    await sql`
      INSERT INTO approvals (id, task_id, action_type, title, preview_summary, target_url, payload_digest, status)
      VALUES (${`apr_${crypto.randomUUID().slice(0, 8)}`}, ${data.taskId}, 'github_pr_merge',
              ${`Review PR Codi: ${data.featureBranch || data.taskId}`}, ${preview}, ${data.prUrl || null}, ${digest}, 'pending')
    `;
  }
  return c.json({ ok: true });
});

// Middleware proteksi untuk semua endpoint owner
api.use("*", async (c, next) => {
  const p = c.req.path;
  if (p.endsWith("/health") || p.includes("/auth/") || p.endsWith("/webhooks/codi")) {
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

// System Diagnostics (for Setup & Key Drawer Checklist)
api.get("/diagnostics", async (c) => {
  const hasDbUrl = Boolean((process.env.DATABASE_URL || "").trim());
  const [dbOk, keyRow, budget, driveStatus] = await Promise.all([
    hasDbUrl ? pingDatabase().catch(() => false) : Promise.resolve(false),
    getActiveEncryptedKey().catch(() => null),
    getBudgetTotals().catch(() => ({ dailySpentIdr: 0, monthlySpentIdr: 0 })),
    getDriveMemoryStatus()
  ]);

  const githubReady = Boolean(
    (process.env.GITHUB_TOKEN || "").trim() &&
      (process.env.GITHUB_OWNER || "").trim() &&
      (process.env.GITHUB_REPO || "").trim()
  );

  const apiKeyReady = Boolean(keyRow?.status === "healthy" || (!keyRow && (process.env.GEMINI_API_KEY || "").trim()));
  const apiKeyStatus = keyRow
    ? keyRow.status
    : (process.env.GEMINI_API_KEY || "").trim()
      ? "ready"
      : "unconfigured";

  return c.json({
    neonDb: {
      ready: hasDbUrl && dbOk,
      status: !hasDbUrl ? "unconfigured" : dbOk ? "ready" : "error"
    },
    apiKey: {
      ready: apiKeyReady,
      status: apiKeyStatus,
      masked: keyRow
        ? `AIza••••${keyRow.key_last4}`
        : (process.env.GEMINI_API_KEY || "").trim()
          ? "ENV_FALLBACK"
          : "Belum diatur"
    },
    driveMemory: {
      ready: driveStatus.status === "ready",
      status: driveStatus.status,
      fileCount: driveStatus.files.length,
      files: driveStatus.files.map((f) => f.name),
      error: driveStatus.error
    },
    githubCodi: {
      ready: githubReady,
      status: githubReady ? "ready" : "unconfigured"
    },
    budget: {
      ...budget,
      dailyCapIdr: Number(process.env.DAILY_BUDGET_CAP_IDR || 5000),
      monthlyCapIdr: Number(process.env.MONTHLY_BUDGET_CAP_IDR || 50000)
    },
    models: getModelPlacementInfo()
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
  const sql = getSql();
  const rows = await sql`SELECT * FROM approvals WHERE id = ${id} LIMIT 1`;
  const apr = rows[0];
  if (!apr) return c.json({ error: "Approval tidak ditemukan." }, 404);
  if (apr.status !== "pending") return c.json({ error: "Approval sudah diputuskan." }, 400);
  if (apr.payload_digest !== body.expectedPayloadDigest) {
    return c.json({ error: "Digest tidak cocok." }, 400);
  }
  await sql`UPDATE approvals SET status = ${decision}, decided_at = NOW() WHERE id = ${id}`;
  await sql`UPDATE tasks SET status = ${decision === "approved" ? "succeeded" : "cancelled"}, updated_at = NOW() WHERE id = ${apr.task_id}`;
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
  const presetId = typeof body.presetId === "string" ? body.presetId : "luna_warm";
  const result = await synthesizeLunaSpeech({ text, presetId });
  return c.json(result, 200);
});

api.post("/voice/custom", async (c) => {
  const body = await c.req.json().catch(() => ({}));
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

api.post("/chat", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const responseMode: ResponseMode = body.responseMode === "voice" ? "voice" : "text";
  const conversationId = typeof body.conversationId === "string" && body.conversationId.trim() ? body.conversationId.trim() : `conv_${crypto.randomUUID().slice(0, 10)}`;
  const precisionMode = Boolean(body.precisionMode);
  let webSearch = Boolean(body.webSearch);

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
        return c.json({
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
      return c.json({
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
      return c.json({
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
      "[VERIFIED RUNTIME AUDIT SNAPSHOT - READ-ONLY]\n" +
      JSON.stringify(snapshot, null, 2);

    const auditLlm = await callGeminiWithGuards({
      purpose: "specialist",
      systemPrompt: auditSystem,
      userPrompt: text,
      precisionMode: true,
      maxOutputTokens: 3500
    });

    if (!auditLlm.ok) {
      return c.json({ reply: `Audit belum bisa dijalankan: ${auditLlm.errorMessage}`, errorCode: auditLlm.errorCode }, 200);
    }
    return c.json({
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

  // 2) Real Multi-Agent Orchestration (Parallel Aria/Ray/Kei -> Sequential Ayling -> Izumi)
  if (isMultiAgentWorkflowRequest(text)) {
    const orch = await runMultiAgentOrchestration({ objective: text, readOnly: false });
    const traceSummary = orch.steps
      .map((s) => `- ${s.agentId} (${s.stage}) | ${s.executionId} | ${s.status} | ${s.latencyMs}ms`)
      .join("\n");
    const finalReply = `${orch.finalOutput}\n\n### Jejak Orkestrasi (${orch.traceId})\n${traceSummary}`;
    return c.json({
      conversationId,
      reply: finalReply,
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
    history.length === 0 && process.env.DATABASE_URL ? getRecentMessages(6).catch(() => []) : Promise.resolve([])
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
    webSearch,
    precisionMode
  });

  if (!llm.ok) {
    return c.json({ reply: `Maaf, aku belum bisa memproses pesanmu sekarang: ${llm.errorMessage}`, errorCode: llm.errorCode }, 200);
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

  return c.json({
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
  console.error("[Luna App Error]", err);
  return c.json({ error: err?.message || "Terjadi kesalahan internal pada server." }, 500);
});

export default app;
