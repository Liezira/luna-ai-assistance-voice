import { GEMINI_API_BASE_URL } from "../llm/model-config.js";
import { getDriveMemoryStatus, readDriveFileText, type DriveFileMeta } from "../memory/drive-memory.js";

const PROBE_CACHE_TTL_MS = 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 4_000;
const DEFAULT_GEMINI_BASE = GEMINI_API_BASE_URL;

export interface ModelProbeDetail {
  ok: boolean;
  modelId: string;
  httpStatus?: number;
  error?: string;
}

export interface GeminiProbeResult {
  ready: boolean;
  status: "ready" | "error" | "unconfigured";
  fast?: ModelProbeDetail;
  strong?: ModelProbeDetail;
  verifiedBy: string;
}

export interface GithubProbeResult {
  ready: boolean;
  status: "ready" | "error" | "unconfigured";
  workflowFile: string;
  httpStatus?: number;
  error?: string;
  verifiedBy: string;
}

export interface DriveProbeResult {
  ready: boolean;
  status: "ready" | "error" | "unconfigured";
  fileCount: number;
  files: string[];
  folders: string[];
  sampledFile?: string;
  error?: string;
  verifiedBy: string;
}

export interface LiveProbesBundle {
  gemini: GeminiProbeResult;
  github: GithubProbeResult;
  drive: DriveProbeResult;
  cached: boolean;
  probedAt: string;
}

let cachedEntry: { key: string; expiresAt: number; bundle: Omit<LiveProbesBundle, "cached"> } | null = null;

export function __clearDiagnosticsProbeCacheForTests(): void {
  cachedEntry = null;
}

async function probeSingleGeminiModel(params: {
  apiKey: string;
  modelId: string;
  apiBaseUrl: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<ModelProbeDetail> {
  const url = `${params.apiBaseUrl}/models/${encodeURIComponent(params.modelId)}`;
  try {
    const res = await params.fetchImpl(url, {
      method: "GET",
      headers: { "x-goog-api-key": params.apiKey },
      signal: AbortSignal.timeout(params.timeoutMs)
    });
    if (res.ok) {
      return { ok: true, modelId: params.modelId, httpStatus: res.status };
    }
    return {
      ok: false,
      modelId: params.modelId,
      httpStatus: res.status,
      error: `HTTP ${res.status}`
    };
  } catch (err: any) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return {
      ok: false,
      modelId: params.modelId,
      error: timedOut ? "timeout" : "network_error"
    };
  }
}

export async function probeGeminiModels(params: {
  apiKey: string | null;
  fastModel: string;
  strongModel: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<GeminiProbeResult> {
  const verifiedBy = "live GET /models/{id} (FAST + STRONG, cached 60s)";
  if (!params.apiKey || !params.apiKey.trim()) {
    return { ready: false, status: "unconfigured", verifiedBy };
  }
  const fetchImpl = params.fetchImpl || fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const apiBaseUrl = params.apiBaseUrl || DEFAULT_GEMINI_BASE;
  const [fast, strong] = await Promise.all([
    probeSingleGeminiModel({ apiKey: params.apiKey.trim(), modelId: params.fastModel, apiBaseUrl, fetchImpl, timeoutMs }),
    probeSingleGeminiModel({ apiKey: params.apiKey.trim(), modelId: params.strongModel, apiBaseUrl, fetchImpl, timeoutMs })
  ]);
  const ready = fast.ok && strong.ok;
  return {
    ready,
    status: ready ? "ready" : "error",
    fast,
    strong,
    verifiedBy
  };
}

export async function probeGithubWorkflow(params: {
  token: string;
  owner: string;
  repo: string;
  workflowFile?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<GithubProbeResult> {
  const workflowFile = params.workflowFile || process.env.GITHUB_CODI_WORKFLOW || "codi-worker.yml";
  const verifiedBy = `live GET GitHub workflow ${workflowFile} (cached 60s)`;
  if (!params.token.trim() || !params.owner.trim() || !params.repo.trim()) {
    return { ready: false, status: "unconfigured", workflowFile, verifiedBy };
  }
  const fetchImpl = params.fetchImpl || fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const url = `https://api.github.com/repos/${encodeURIComponent(params.owner.trim())}/${encodeURIComponent(params.repo.trim())}/actions/workflows/${encodeURIComponent(workflowFile)}`;
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${params.token.trim()}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "luna-diagnostics"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.ok) {
      return { ready: true, status: "ready", workflowFile, httpStatus: res.status, verifiedBy };
    }
    return {
      ready: false,
      status: "error",
      workflowFile,
      httpStatus: res.status,
      error: `HTTP ${res.status}`,
      verifiedBy
    };
  } catch (err: any) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return {
      ready: false,
      status: "error",
      workflowFile,
      error: timedOut ? "timeout" : "network_error",
      verifiedBy
    };
  }
}

export async function probeDriveRead(params?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<DriveProbeResult> {
  const verifiedBy = "live Drive folder listing + small file read (cached 60s)";
  const fetchImpl = params?.fetchImpl || fetch;
  const timeoutMs = params?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  const timedFetch: typeof fetch = (input, init) => {
    const signal = init?.signal || AbortSignal.timeout(timeoutMs);
    return fetchImpl(input, { ...init, signal });
  };

  const driveStatus = await getDriveMemoryStatus(timedFetch).catch((err: any) => ({
    configured: true,
    status: "error" as const,
    files: [] as DriveFileMeta[],
    error: err?.name === "TimeoutError" ? "timeout" : "Drive probe gagal."
  }));

  const nonFolders = driveStatus.files.filter((f) => f.mimeType !== "application/vnd.google-apps.folder");
  const folders = driveStatus.files.filter((f) => f.mimeType === "application/vnd.google-apps.folder");

  if (driveStatus.status !== "ready") {
    return {
      ready: false,
      status: driveStatus.status === "unconfigured" ? "unconfigured" : "error",
      fileCount: nonFolders.length,
      files: nonFolders.map((f) => f.name),
      folders: folders.map((f) => f.name),
      error: driveStatus.error,
      verifiedBy
    };
  }

  const sampleTarget = nonFolders.find((f) => /^INDEX(\.md)?$/i.test(f.name)) || nonFolders[0];
  if (!sampleTarget) {
    return {
      ready: false,
      status: "error",
      fileCount: 0,
      files: [],
      folders: folders.map((f) => f.name),
      error: "Tidak ada file memori untuk diuji baca.",
      verifiedBy
    };
  }

  try {
    const sampleText = await readDriveFileText(sampleTarget, timedFetch);
    const ok = sampleText.trim().length > 0;
    return {
      ready: ok,
      status: ok ? "ready" : "error",
      fileCount: nonFolders.length,
      files: nonFolders.map((f) => f.name),
      folders: folders.map((f) => f.name),
      sampledFile: sampleTarget.name,
      error: ok ? undefined : "File sampel kosong.",
      verifiedBy
    };
  } catch (err: any) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return {
      ready: false,
      status: "error",
      fileCount: nonFolders.length,
      files: nonFolders.map((f) => f.name),
      folders: folders.map((f) => f.name),
      sampledFile: sampleTarget.name,
      error: timedOut ? "timeout" : "Gagal membaca file sampel Drive.",
      verifiedBy
    };
  }
}

export async function runLiveDiagnosticsProbes(params: {
  geminiApiKey: string | null;
  fastModel: string;
  strongModel: string;
  apiBaseUrl?: string;
  githubToken: string;
  githubOwner: string;
  githubRepo: string;
  workflowFile?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  bypassCache?: boolean;
}): Promise<LiveProbesBundle> {
  const cacheKey = [
    params.fastModel,
    params.strongModel,
    params.geminiApiKey ? `g:${params.geminiApiKey.slice(-4)}` : "g:none",
    params.githubOwner,
    params.githubRepo,
    params.githubToken ? "gh:set" : "gh:none",
    process.env.GOOGLE_DRIVE_FOLDER_ID || "drv:none"
  ].join("|");

  const now = Date.now();
  if (!params.bypassCache && cachedEntry && cachedEntry.key === cacheKey && cachedEntry.expiresAt > now) {
    return { ...cachedEntry.bundle, cached: true };
  }

  const [gemini, github, drive] = await Promise.all([
    probeGeminiModels({
      apiKey: params.geminiApiKey,
      fastModel: params.fastModel,
      strongModel: params.strongModel,
      apiBaseUrl: params.apiBaseUrl,
      fetchImpl: params.fetchImpl,
      timeoutMs: params.timeoutMs
    }),
    probeGithubWorkflow({
      token: params.githubToken,
      owner: params.githubOwner,
      repo: params.githubRepo,
      workflowFile: params.workflowFile,
      fetchImpl: params.fetchImpl,
      timeoutMs: params.timeoutMs
    }),
    probeDriveRead({
      fetchImpl: params.fetchImpl,
      timeoutMs: params.timeoutMs
    })
  ]);

  const bundle: Omit<LiveProbesBundle, "cached"> = {
    gemini,
    github,
    drive,
    probedAt: new Date(now).toISOString()
  };
  cachedEntry = { key: cacheKey, expiresAt: now + PROBE_CACHE_TTL_MS, bundle };
  return { ...bundle, cached: false };
}
