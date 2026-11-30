import crypto from "node:crypto";
import { getActiveEncryptedKey, getBudgetTotals, markKeyStatus, recordLlmUsage } from "../db/client.js";
import { decryptApiKey } from "../security/crypto.js";
import { buildGeminiUserParts, type ChatHistoryTurn, type ValidatedAttachment } from "../chat/attachments.js";

export type LLMPurpose = "voice_triage" | "specialist" | "coding";
export type ResponseMode = "text" | "voice";

export function getModelPlacementInfo() {
  return {
    fastModel: process.env.GEMINI_MODEL_FAST || "gemini-3.5-flash-lite",
    strongModel: process.env.GEMINI_MODEL_STRONG || "gemini-3.8-flash"
  };
}

export function resolveOutputTokenLimit(params: {
  purpose: LLMPurpose;
  responseMode?: ResponseMode;
  maxOutputTokens?: number;
}): number {
  if (typeof params.maxOutputTokens === "number" && Number.isFinite(params.maxOutputTokens)) {
    return Math.max(64, Math.min(4096, Math.floor(params.maxOutputTokens)));
  }
  if (params.responseMode === "voice") {
    return 320;
  }
  if (params.responseMode === "text") {
    return 2048;
  }
  return params.purpose === "voice_triage" ? 320 : 2048;
}

export async function resolveActiveGeminiKey(): Promise<string> {
  const row = await getActiveEncryptedKey().catch(() => null);
  if (row) {
    if (row.status === "misconfigured") throw new Error("API key tersimpan perlu diperiksa kembali. Perbarui lewat tab Setup & Key.");
    if (row.status === "cooldown" && row.cooldown_until && new Date(row.cooldown_until).getTime() > Date.now()) {
      throw new Error("Koneksi AI sedang jeda sementara karena batas kuota. Coba lagi sebentar lagi ya.");
    }
    return decryptApiKey({ encryptedKey: row.encrypted_key, keyIv: row.key_iv, keyTag: row.key_tag });
  }
  const envKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!envKey) throw new Error("Belum ada API key yang terpasang. Simpan API key kamu lewat tab Setup & Key dulu ya.");
  return envKey;
}

export async function validateGeminiApiKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  const { fastModel } = getModelPlacementInfo();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(fastModel)}?key=${encodeURIComponent(apiKey.trim())}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (res.ok) return { ok: true };
  if (res.status === 401 || res.status === 403) return { ok: false, error: "API key tidak valid atau tidak punya izin." };
  return { ok: false, error: `Validasi key gagal (HTTP ${res.status}).` };
}

export async function callGeminiWithGuards(params: {
  purpose: LLMPurpose;
  systemPrompt: string;
  userPrompt: string;
  attachments?: ValidatedAttachment[];
  history?: ChatHistoryTurn[];
  responseMode?: ResponseMode;
  maxOutputTokens?: number;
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
      errorMessage: `Batas pemakaian tercapai (Hari ini Rp${spent.dailySpentIdr}/${dailyCap}, Bulan ini Rp${spent.monthlySpentIdr}/${monthlyCap}).`
    };
  }

  // 2. Model-Tier Placement & Output Cap
  const { fastModel, strongModel } = getModelPlacementInfo();
  const hasAttachments = Boolean(params.attachments && params.attachments.length > 0);
  const modelId = params.purpose === "voice_triage" && !hasAttachments ? fastModel : strongModel;
  const maxOutputTokens = resolveOutputTokenLimit({
    purpose: params.purpose,
    responseMode: params.responseMode,
    maxOutputTokens: params.maxOutputTokens
  });

  let apiKey: string;
  try {
    apiKey = await resolveActiveGeminiKey();
  } catch (err: any) {
    return { ok: false as const, errorCode: "KEY_UNAVAILABLE", errorMessage: err.message };
  }

  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
  if (params.history && params.history.length > 0) {
    for (const turn of params.history.slice(-6)) {
      contents.push({ role: turn.role, parts: [{ text: turn.text }] });
    }
  }
  const userParts = buildGeminiUserParts(params.userPrompt, params.attachments || []);
  contents.push({ role: "user", parts: userParts as Array<Record<string, unknown>> });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: params.systemPrompt }] },
      contents,
      generationConfig: { temperature: 0.4, maxOutputTokens }
    }),
    signal: AbortSignal.timeout(45_000)
  });

  const latencyMs = Date.now() - start;
  if (res.status === 401 || res.status === 403) {
    await markKeyStatus("misconfigured").catch(() => {});
    return { ok: false as const, errorCode: "PROVIDER_MISCONFIGURED", errorMessage: "API key ditolak (401/403). Silakan perbarui di tab Setup & Key." };
  }
  if (res.status === 429) {
    const retrySec = Math.max(30, Number(res.headers.get("retry-after") || "60"));
    await markKeyStatus("cooldown", retrySec).catch(() => {});
    return { ok: false as const, errorCode: "QUOTA_EXHAUSTED", errorMessage: `Kuota sedang penuh (429). Coba lagi dalam ${retrySec} detik atau ganti API key di Setup & Key.` };
  }
  if (!res.ok) {
    return { ok: false as const, errorCode: "PROVIDER_UNAVAILABLE", errorMessage: `Layanan AI sedang bermasalah (HTTP ${res.status}).` };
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

  return { ok: true as const, content: text, modelId, inputTokens, outputTokens, estimatedCostIdr, latencyMs, maxOutputTokens };
}
