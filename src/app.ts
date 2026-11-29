import crypto from "node:crypto";
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { getActiveEncryptedKey, getBudgetTotals, getSql, upsertEncryptedKey } from "./db/client.js";
import { createSessionToken, isValidSessionToken, verifyOwnerPassword } from "./auth/session.js";
import { encryptApiKey, verifyHmac } from "./security/crypto.js";
import { LazySkillLoader } from "./skills/skill-loader.js";
import { callGeminiWithGuards, validateGeminiApiKey } from "./llm/router.js";
import { dispatchCodiWorkflow } from "./codi/github-dispatch.js";
import { getIndexHtml, getManifestJson } from "./static/frontend.js";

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

// Main Luna Chat + Voice Dispatch
api.post("/chat", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const text = String(body.text || "").trim();
  if (!text) return c.json({ error: "Pesan kosong." }, 400);

  const wantsCoding = /\b(codi|coding|buat fitur|fix bug|github|pull request|pr)\b/i.test(text);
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

  const bundle = getSkillLoader().resolve(text);
  const baseSystem = "Kamu adalah Luna, asisten pribadi yang hangat, ramah, natural, dan langsung ke inti dalam Bahasa Indonesia. Berbicaralah sebagai dirimu sendiri (Luna) tanpa menyebut nama agen atau worker internal.";
  const systemPrompt = bundle.systemAppendix ? `${baseSystem}\n\n${bundle.systemAppendix}` : baseSystem;

  const llm = await callGeminiWithGuards({
    purpose: bundle.loadedSkills.length > 0 ? "specialist" : "voice_triage",
    systemPrompt,
    userPrompt: text
  });

  if (!llm.ok) {
    return c.json({ reply: `Maaf, aku belum bisa memproses pesanmu sekarang: ${llm.errorMessage}`, errorCode: llm.errorCode }, 200);
  }

  return c.json({
    reply: llm.content,
    meta: {
      modelId: llm.modelId,
      latencyMs: llm.latencyMs,
      loadedSkills: bundle.loadedSkills,
      tokensSaved: bundle.tokensSavedVsFullLoad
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
