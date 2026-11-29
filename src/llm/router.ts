import crypto from "node:crypto";
import { getActiveEncryptedKey, getBudgetTotals, markKeyStatus, recordLlmUsage } from "../db/client.js";
import { decryptApiKey } from "../security/crypto.js";

export type LLMPurpose = "voice_triage" | "specialist" | "coding";

async function resolveActiveGeminiKey(): Promise<string> {
  const row = await getActiveEncryptedKey().catch(() => null);
  if (row) {
    if (row.status === "misconfigured") throw new Error("API key tersimpan berstatus misconfigured. Perbarui lewat Drawer.");
    if (row.status === "cooldown" && row.cooldown_until && new Date(row.cooldown_until).getTime() > Date.now()) {
      throw new Error("API key sedang cooldown (429). Coba lagi sebentar lagi atau ganti key di Drawer.");
    }
    return decryptApiKey({ encryptedKey: row.encrypted_key, keyIv: row.key_iv, keyTag: row.key_tag });
  }
  const envKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!envKey) throw new Error("Belum ada Gemini API key. Simpan API key kamu lewat Drawer Settings.");
  return envKey;
}

export async function validateGeminiApiKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  const model = process.env.GEMINI_MODEL_FAST || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (res.ok) return { ok: true };
  if (res.status === 401 || res.status === 403) return { ok: false, error: "API key tidak valid atau tidak punya izin." };
  return { ok: false, error: `Validasi key gagal (HTTP ${res.status}).` };
}

export async function callGeminiWithGuards(params: {
  purpose: LLMPurpose;
  systemPrompt: string;
  userPrompt: string;
  taskId?: string;
}) {
  const requestId = `req_${crypto.randomUUID().slice(0, 8)}`;
  const start = Date.now();
  const dailyCap = Number(process.env.DAILY_BUDGET_CAP_IDR || 5000);
  const monthlyCap = Number(process.env.MONTHLY_BUDGET_CAP_IDR || 50000);

  // 1. Deterministic Cost Guard (DB-backed, aman di Vercel Serverless)
  const spent = await getBudgetTotals().catch(() => ({ dailySpentIdr: 0, monthlySpentIdr: 0 }));
  if (spent.dailySpentIdr >= dailyCap || spent.monthlySpentIdr >= monthlyCap) {
    return {
      ok: false as const,
      errorCode: "BUDGET_LIMIT_REACHED",
      errorMessage: `Batas budget tercapai (Harian Rp${spent.dailySpentIdr}/${dailyCap}, Bulanan Rp${spent.monthlySpentIdr}/${monthlyCap}).`
    };
  }

  // 2. Model-Tier Placement
  const modelId =
    params.purpose === "voice_triage"
      ? process.env.GEMINI_MODEL_FAST || "gemini-3.5-flash-lite"
      : process.env.GEMINI_MODEL_STRONG || "gemini-3.8-flash";

  let apiKey: string;
  try {
    apiKey = await resolveActiveGeminiKey();
  } catch (err: any) {
    return { ok: false as const, errorCode: "KEY_UNAVAILABLE", errorMessage: err.message };
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: params.systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: params.userPrompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
    }),
    signal: AbortSignal.timeout(25_000)
  });

  const latencyMs = Date.now() - start;
  if (res.status === 401 || res.status === 403) {
    await markKeyStatus("misconfigured").catch(() => {});
    return { ok: false as const, errorCode: "PROVIDER_MISCONFIGURED", errorMessage: "API key ditolak (401/403). Silakan ganti key di Drawer." };
  }
  if (res.status === 429) {
    const retrySec = Math.max(30, Number(res.headers.get("retry-after") || "60"));
    await markKeyStatus("cooldown", retrySec).catch(() => {});
    return { ok: false as const, errorCode: "QUOTA_EXHAUSTED", errorMessage: `Kuota/rate limit tercapai (429). Cooldown ${retrySec} detik atau ganti key di Drawer.` };
  }
  if (!res.ok) {
    return { ok: false as const, errorCode: "PROVIDER_UNAVAILABLE", errorMessage: `Provider mengembalikan HTTP ${res.status}.` };
  }

  const data = (await res.json()) as any;
  const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || "").join("") || "";
  const inputTokens = Number(data?.usageMetadata?.promptTokenCount || 0);
  const outputTokens = Number(data?.usageMetadata?.candidatesTokenCount || 0);
  const estimatedCostIdr = Number((((inputTokens + outputTokens) / 1000) * 12).toFixed(2));

  await recordLlmUsage({
    id: `use_${crypto.randomUUID().slice(0, 8)}`,
    requestId,
    taskId: params.taskId,
    modelId,
    purpose: params.purpose,
    status: "success",
    inputTokens,
    outputTokens,
    estimatedCostIdr,
    latencyMs
  }).catch(() => {});

  return { ok: true as const, content: text, modelId, inputTokens, outputTokens, estimatedCostIdr, latencyMs };
}
