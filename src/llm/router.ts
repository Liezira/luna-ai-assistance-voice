import crypto from "node:crypto";
import { getActiveEncryptedKey, getBudgetTotals, markKeyStatus, recordLlmUsage } from "../db/client.js";
import { decryptApiKey } from "../security/crypto.js";
import { buildGeminiUserParts, type ChatHistoryTurn, type ValidatedAttachment } from "../chat/attachments.js";

export type LLMPurpose = "voice_triage" | "specialist" | "coding";
export type ResponseMode = "text" | "voice";

import { getModelConfig } from "./model-config.js";

const RETRYABLE_STATUS = new Set([500, 502, 503, 504]);
const PER_ATTEMPT_TIMEOUT_MS = 45_000;

export function getModelPlacementInfo() {
  const { fastModel, strongModel, ttsModel } = getModelConfig();
  return { fastModel, strongModel, ttsModel };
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

/** API key travels in a header, never in the URL (URLs end up in proxy/provider logs and error traces). */
export function geminiHeaders(apiKey: string): Record<string, string> {
  return { "Content-Type": "application/json", "x-goog-api-key": apiKey };
}

export async function validateGeminiApiKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  const { fastModel, apiBaseUrl } = getModelConfig();
  const url = `${apiBaseUrl}/models/${encodeURIComponent(fastModel)}`;
  try {
    const res = await fetch(url, { headers: { "x-goog-api-key": apiKey.trim() }, signal: AbortSignal.timeout(10_000) });
    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 403) return { ok: false, error: "API key tidak valid atau tidak punya izin." };
    if (res.status === 404) return { ok: false, error: `Model "${fastModel}" tidak ditemukan untuk key ini (HTTP 404). Periksa GEMINI_MODEL_FAST.` };
    return { ok: false, error: `Validasi key gagal (HTTP ${res.status}).` };
  } catch (err: any) {
    return { ok: false, error: err?.name === "TimeoutError" ? "Validasi key timeout. Coba lagi." : "Validasi key gagal: tidak bisa menghubungi Gemini." };
  }
}

function retryConfig() {
  const maxRetries = Math.max(0, Math.min(3, Number(process.env.LLM_MAX_RETRIES ?? 2)));
  const baseMs = Math.max(0, Number(process.env.LLM_RETRY_BASE_MS ?? 400));
  const totalBudgetMs = Math.max(5_000, Number(process.env.LLM_TOTAL_BUDGET_MS ?? 55_000));
  return { maxRetries, baseMs, totalBudgetMs };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const backoffMs = (baseMs: number, attempt: number) => baseMs * 2 ** (attempt - 1) + Math.floor(Math.random() * baseMs);

type GuardFailure = {
  ok: false;
  errorCode:
    | "KEY_UNAVAILABLE"
    | "PROVIDER_MISCONFIGURED"
    | "QUOTA_EXHAUSTED"
    | "PROVIDER_UNAVAILABLE"
    | "PROVIDER_TIMEOUT"
    | "PROVIDER_NETWORK_ERROR"
    | "EMPTY_RESPONSE";
  errorMessage: string;
  upstreamStatus?: number;
  attempts?: number;
  requestId?: string;
};

/**
 * Single gateway for text generation. Contract: NEVER throws; always resolves to {ok:true|false}.
 * Bounded retry (5xx/network/timeout only) inside a total time budget; 4xx/429 are not retried.
 */
export async function callGeminiWithGuards(params: {
  purpose: LLMPurpose;
  systemPrompt: string;
  userPrompt: string;
  attachments?: ValidatedAttachment[];
  history?: ChatHistoryTurn[];
  responseMode?: ResponseMode;
  maxOutputTokens?: number;
  timeoutMs?: number;
  webSearch?: boolean;
  precisionMode?: boolean;
  taskId?: string;
  traceId?: string;
}) {
  const requestId = params.traceId?.trim() || `req_${crypto.randomUUID().slice(0, 8)}`;
  const start = Date.now();
  const { maxRetries, baseMs, totalBudgetMs } = retryConfig();
  const effectiveBudgetMs = params.timeoutMs ? Math.max(1_000, Math.min(totalBudgetMs, params.timeoutMs)) : totalBudgetMs;
  const perAttemptCapMs = params.timeoutMs ? Math.max(1_000, Math.min(PER_ATTEMPT_TIMEOUT_MS, params.timeoutMs)) : PER_ATTEMPT_TIMEOUT_MS;
  const deadline = start + effectiveBudgetMs;

  // 1. Cost & Token Tracker Only (tanpa hard block sesuai preferensi owner)

  // 2. Model-Tier Placement & Output Cap
  const { fastModel, strongModel } = getModelPlacementInfo();
  const hasAttachments = Boolean(params.attachments && params.attachments.length > 0);
  const modelId = params.precisionMode || params.webSearch || hasAttachments || params.purpose !== "voice_triage" ? strongModel : fastModel;
  const temperature = params.precisionMode ? 0.15 : 0.35;
  const maxOutputTokens = resolveOutputTokenLimit({
    purpose: params.purpose,
    responseMode: params.responseMode,
    maxOutputTokens: params.maxOutputTokens
  });

  const recordFailure = async (status: string) => {
    await recordLlmUsage({
      id: `use_${crypto.randomUUID().slice(0, 8)}`,
      requestId,
      taskId: params.taskId,
      modelId,
      purpose: params.purpose,
      status,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostIdr: 0,
      latencyMs: Date.now() - start
    }).catch(() => {});
  };
  const fail = (f: Omit<GuardFailure, "ok" | "requestId">): GuardFailure => ({ ok: false, requestId, ...f });

  let apiKey: string;
  try {
    apiKey = await resolveActiveGeminiKey();
  } catch (err: any) {
    return fail({ errorCode: "KEY_UNAVAILABLE", errorMessage: err.message });
  }

  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
  if (params.history && params.history.length > 0) {
    for (const turn of params.history.slice(-6)) {
      contents.push({ role: turn.role, parts: [{ text: turn.text }] });
    }
  }
  const userParts = buildGeminiUserParts(params.userPrompt, params.attachments || []);
  contents.push({ role: "user", parts: userParts as Array<Record<string, unknown>> });

  const { apiBaseUrl } = getModelConfig();
  const url = `${apiBaseUrl}/models/${encodeURIComponent(modelId)}:generateContent`;
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: params.systemPrompt }] },
    contents,
    ...(params.webSearch ? { tools: [{ google_search: {} }] } : {}),
    generationConfig: { temperature, maxOutputTokens }
  });

  let res: Response | null = null;
  let attempt = 0;
  for (;;) {
    const remaining = deadline - Date.now();
    try {
      res = await fetch(url, {
        method: "POST",
        headers: geminiHeaders(apiKey),
        body,
        signal: AbortSignal.timeout(Math.max(1_000, Math.min(perAttemptCapMs, remaining)))
      });
    } catch (err: any) {
      const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
      if (attempt < maxRetries && deadline - Date.now() > 3_000) {
        attempt++;
        await sleep(backoffMs(baseMs, attempt));
        continue;
      }
      await recordFailure(timedOut ? "error_timeout" : "error_network");
      return fail({
        errorCode: timedOut ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR",
        errorMessage: timedOut
          ? "Layanan AI tidak merespons tepat waktu. Coba lagi sebentar lagi ya."
          : "Tidak bisa terhubung ke layanan AI. Cek koneksi lalu coba lagi.",
        attempts: attempt + 1
      });
    }

    if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries && deadline - Date.now() > 3_000) {
      await res.body?.cancel().catch(() => {});
      attempt++;
      await sleep(backoffMs(baseMs, attempt));
      continue;
    }
    break;
  }

  const latencyMs = Date.now() - start;
  const attempts = attempt + 1;
  if (res.status === 401 || res.status === 403) {
    await markKeyStatus("misconfigured").catch(() => {});
    await recordFailure(`error_${res.status}`);
    return fail({ errorCode: "PROVIDER_MISCONFIGURED", errorMessage: "API key ditolak (401/403). Silakan perbarui di tab Setup & Key.", upstreamStatus: res.status, attempts });
  }
  if (res.status === 429) {
    const retrySec = Math.max(30, Number(res.headers.get("retry-after") || "60"));
    await markKeyStatus("cooldown", retrySec).catch(() => {});
    await recordFailure("error_429");
    return fail({ errorCode: "QUOTA_EXHAUSTED", errorMessage: `Kuota sedang penuh (429). Coba lagi dalam ${retrySec} detik atau ganti API key di Setup & Key.`, upstreamStatus: 429, attempts });
  }
  if (!res.ok) {
    await recordFailure(`error_${res.status}`);
    return fail({
      errorCode: "PROVIDER_UNAVAILABLE",
      errorMessage: `Layanan AI sedang bermasalah (HTTP ${res.status}).${attempts > 1 ? ` Sudah dicoba ${attempts}x.` : ""}`,
      upstreamStatus: res.status,
      attempts
    });
  }

  const data = (await res.json().catch(() => null)) as any;
  const candidate = data?.candidates?.[0];
  const text = candidate?.content?.parts?.map((p: any) => p.text || "").join("") || "";
  const inputTokens = Number(data?.usageMetadata?.promptTokenCount || 0);
  const outputTokens = Number(data?.usageMetadata?.candidatesTokenCount || 0);
  const estimatedCostIdr = Number((((inputTokens + outputTokens) / 1000) * 12).toFixed(2));

  if (!text.trim()) {
    const reason = data?.promptFeedback?.blockReason || candidate?.finishReason || "tanpa alasan dari model";
    await recordLlmUsage({
      id: `use_${crypto.randomUUID().slice(0, 8)}`,
      requestId,
      taskId: params.taskId,
      modelId,
      purpose: params.purpose,
      status: "empty",
      inputTokens,
      outputTokens,
      estimatedCostIdr,
      latencyMs
    }).catch(() => {});
    return fail({ errorCode: "EMPTY_RESPONSE", errorMessage: `Model tidak mengembalikan jawaban (${reason}). Coba ulangi atau ubah pertanyaannya.`, attempts });
  }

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

  const chunks = candidate?.groundingMetadata?.groundingChunks || [];
  const sources = Array.isArray(chunks)
    ? chunks
        .map((ch: any) => ({ title: ch?.web?.title || "", url: ch?.web?.uri || "" }))
        .filter((s: any) => s.url)
        .slice(0, 5)
    : [];
  return { ok: true as const, content: text, modelId, inputTokens, outputTokens, estimatedCostIdr, latencyMs, maxOutputTokens, sources, attempts, requestId };
}
