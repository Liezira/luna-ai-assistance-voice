import crypto from "node:crypto";

export const MAX_MEMORY_CHARS = 3200;
export const LEARNING_CATEGORIES = ["preference", "lesson", "gotcha", "project"] as const;
export type LearningCategory = (typeof LEARNING_CATEGORIES)[number];

const SECONDARY_MEMORY_FILES = [
  "ACTIVE_PROJECTS.md",
  "DECISION_LOG.md",
  "BRAND_VOICE.md",
  "LEARNING_LOG.md"
] as const;

const SECRET_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "Google API key", regex: /\bAIza[0-9A-Za-z\-_]{10,}\b/ },
  { name: "GitHub token", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{10,}\b|\bgithub_pat_[0-9A-Za-z_]{10,}\b/ },
  { name: "API secret key", regex: /\bsk-[0-9A-Za-z\-_]{10,}\b/ },
  { name: "PostgreSQL connection URI", regex: /postgres(?:ql)?:\/\/[^\s]+/i },
  { name: "Private key PEM", regex: /BEGIN\s+[A-Z0-9 ]*PRIVATE KEY/i }
];

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
}

export interface DriveMemoryReadResult {
  configured: boolean;
  loadedFiles: string[];
  content: string;
  error?: string;
}

export interface DriveMemoryStatusResult {
  configured: boolean;
  status: "ready" | "unconfigured" | "error";
  folderIdConfigured: boolean;
  files: Array<{ name: string; mimeType: string; modifiedTime?: string }>;
  error?: string;
}

export interface AppendLearningResult {
  ok: boolean;
  entry?: string;
  fileName?: string;
  errorCode?: "INVALID_INPUT" | "SECRET_BLOCKED" | "UNCONFIGURED" | "DRIVE_ERROR";
  error?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
  cacheKey: string;
}

let cachedToken: CachedToken | null = null;

function getDriveConfig() {
  const folderId = (process.env.GOOGLE_DRIVE_FOLDER_ID || "").trim();
  const email = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || "").trim();
  const rawKey = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || "").trim();
  const privateKey = rawKey.replace(/\\n/g, "\n");
  return { folderId, email, privateKey };
}

export function isDriveMemoryConfigured(): boolean {
  const { folderId, email, privateKey } = getDriveConfig();
  return Boolean(folderId && email && privateKey.includes("BEGIN") && privateKey.includes("PRIVATE KEY"));
}

export function containsSensitiveSecret(text: string): { blocked: boolean; reason?: string } {
  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(text)) {
      return { blocked: true, reason: `Diblokir demi keamanan: terdeteksi pola kredensial (${rule.name}).` };
    }
  }
  return { blocked: false };
}

export function isValidLearningCategory(value: unknown): value is LearningCategory {
  return typeof value === "string" && (LEARNING_CATEGORIES as readonly string[]).includes(value);
}

export function formatLearningEntry(category: LearningCategory, summary: string, date = new Date()): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const cleanSummary = summary.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 260);
  return `- [${yyyy}-${mm}-${dd}] [${category}] ${cleanSummary}`;
}

export function parseQuickLearnTrigger(text: string): { category: LearningCategory; summary: string } | null {
  const match = text.trim().match(/^(?:ingat|catat)\s*:\s*([\s\S]+)$/i);
  if (!match) return null;
  const summary = match[1].replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  if (!summary) return null;

  let category: LearningCategory = "lesson";
  if (/\b(selalu|jangan|pakai|gunakan|lebih suka|prefer|gaya|bahasa|warna|tema|tone)\b/i.test(summary)) {
    category = "preference";
  } else if (/\b(proyek|project|repo|fitur|roadmap|sprint|launch|mvp)\b/i.test(summary)) {
    category = "project";
  } else if (/\b(bug|error|gagal|jebakan|gotcha|hati-hati|awas|hindari|crash)\b/i.test(summary)) {
    category = "gotcha";
  }
  return { category, summary };
}

export function selectRelevantMemoryFile(query: string): (typeof SECONDARY_MEMORY_FILES)[number] {
  const q = query.toLowerCase();
  const scores: Record<(typeof SECONDARY_MEMORY_FILES)[number], number> = {
    "ACTIVE_PROJECTS.md": 0,
    "DECISION_LOG.md": 0,
    "BRAND_VOICE.md": 0,
    "LEARNING_LOG.md": 0
  };

  if (/\b(proyek|project|roadmap|progress|status|target|milestone|fitur|sprint|tugas|task|kerjaan)\b/i.test(q)) {
    scores["ACTIVE_PROJECTS.md"] += 3;
  }
  if (/\b(keputusan|decision|arsitektur|architecture|adr|kenapa|alasan|stack|database|vercel|neon|migrasi)\b/i.test(q)) {
    scores["DECISION_LOG.md"] += 3;
  }
  if (/\b(brand|suara|tone|gaya|copy|copywriting|artikel|konten|email|caption|iklan|marketing|komunikasi)\b/i.test(q)) {
    scores["BRAND_VOICE.md"] += 3;
  }
  if (/\b(ingat|pelajaran|lesson|preferensi|kebiasaan|gotcha|error|bug|kemarin|biasanya|tailwind|css|coding)\b/i.test(q)) {
    scores["LEARNING_LOG.md"] += 3;
  }

  let best: (typeof SECONDARY_MEMORY_FILES)[number] = "LEARNING_LOG.md";
  let bestScore = -1;
  for (const file of SECONDARY_MEMORY_FILES) {
    if (scores[file] > bestScore) {
      bestScore = scores[file];
      best = file;
    }
  }
  return bestScore > 0 ? best : "ACTIVE_PROJECTS.md";
}

/** Keeps the NEWEST lines of an append-only log (the head is the oldest history). */
export function takeTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const lines = text.split("\n");
  const kept: string[] = [];
  let used = 2; // room for the "…\n" marker
  for (let i = lines.length - 1; i >= 0; i--) {
    const cost = lines[i].length + 1;
    if (used + cost > maxChars) break;
    kept.unshift(lines[i]);
    used += cost;
  }
  if (kept.length === 0) return `…${text.slice(-Math.max(0, maxChars - 1))}`;
  return `…\n${kept.join("\n")}`;
}

export function truncateMemoryContent(
  chunks: Array<{ name: string; content: string; keep?: "head" | "tail" }>,
  maxChars = MAX_MEMORY_CHARS
): string {
  let out = "";
  for (const chunk of chunks) {
    const clean = chunk.content.trim();
    if (!clean) continue;
    const header = `### ${chunk.name}\n`;
    const remaining = maxChars - out.length;
    if (remaining <= header.length + 20) break;
    const separator = out ? "\n\n" : "";
    const available = remaining - separator.length - header.length;
    if (clean.length <= available) {
      out += `${separator}${header}${clean}`;
    } else if (chunk.keep === "tail") {
      out += `${separator}${header}${takeTail(clean, available)}`;
      break;
    } else {
      out += `${separator}${header}${clean.slice(0, Math.max(0, available - 3)).trimEnd()}...`;
      break;
    }
  }
  return out;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function createServiceAccountJwt(email: string, privateKey: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: email,
      scope: "https://www.googleapis.com/auth/drive",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600
    })
  );
  const unsigned = `${header}.${payload}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = base64UrlEncode(signer.sign(privateKey));
  return `${unsigned}.${signature}`;
}

async function getDriveAccessToken(fetchImpl: typeof fetch = fetch): Promise<string> {
  const { email, privateKey } = getDriveConfig();
  if (!email || !privateKey) {
    throw new Error("Kredensial Google Service Account belum dikonfigurasi.");
  }
  const cacheKey = `${email}:${crypto.createHash("sha256").update(privateKey).digest("hex").slice(0, 12)}`;
  if (cachedToken && cachedToken.cacheKey === cacheKey && cachedToken.expiresAtMs > Date.now() + 60_000) {
    return cachedToken.accessToken;
  }

  const assertion = createServiceAccountJwt(email, privateKey);
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion
  });

  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(10_000)
  });

  if (!res.ok) {
    throw new Error(`OAuth Service Account gagal (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error("Token akses Google Drive tidak diterima.");
  }
  cachedToken = {
    accessToken: data.access_token,
    expiresAtMs: Date.now() + Number(data.expires_in || 3600) * 1000,
    cacheKey
  };
  return data.access_token;
}

function normalizeFileLookupName(name: string): string {
  return name.trim().toLowerCase().replace(/\.(md|txt)$/i, "");
}

function findDriveFile(files: DriveFileMeta[], targetName: string): DriveFileMeta | undefined {
  const exact = files.find((f) => f.name.toLowerCase() === targetName.toLowerCase());
  if (exact) return exact;
  const targetBase = normalizeFileLookupName(targetName);
  return files.find((f) => normalizeFileLookupName(f.name) === targetBase);
}

export async function listDriveMemoryFiles(fetchImpl: typeof fetch = fetch): Promise<DriveFileMeta[]> {
  const { folderId } = getDriveConfig();
  if (!folderId) return [];
  const token = await getDriveAccessToken(fetchImpl);
  const safeFolderId = folderId.replace(/'/g, "");
  const query = encodeURIComponent(`'${safeFolderId}' in parents and trashed = false`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name,mimeType,modifiedTime)&pageSize=50&supportsAllDrives=true&includeItemsFromAllDrives=true`;

  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) {
    throw new Error(`Gagal membaca daftar file Google Drive (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return Array.isArray(data.files) ? data.files : [];
}

export async function readDriveFileText(file: DriveFileMeta, fetchImpl: typeof fetch = fetch): Promise<string> {
  const token = await getDriveAccessToken(fetchImpl);
  const isGoogleDoc = file.mimeType === "application/vnd.google-apps.document";
  const url = isGoogleDoc
    ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=text%2Fplain`
    : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;

  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000)
  });
  if (!res.ok) {
    throw new Error(`Gagal membaca isi ${file.name} (HTTP ${res.status}).`);
  }
  return (await res.text()).replace(/^\uFEFF/, "");
}

export async function getDriveMemoryStatus(fetchImpl: typeof fetch = fetch): Promise<DriveMemoryStatusResult> {
  const { folderId } = getDriveConfig();
  if (!isDriveMemoryConfigured()) {
    return {
      configured: false,
      status: "unconfigured",
      folderIdConfigured: Boolean(folderId),
      files: []
    };
  }
  try {
    const files = await listDriveMemoryFiles(fetchImpl);
    return {
      configured: true,
      status: "ready",
      folderIdConfigured: true,
      files: files.map((f) => ({ name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime }))
    };
  } catch (err: any) {
    return {
      configured: true,
      status: "error",
      folderIdConfigured: true,
      files: [],
      error: err?.message || "Gagal terhubung ke Google Drive."
    };
  }
}

export async function loadRelevantDriveMemory(
  query: string,
  fetchImpl: typeof fetch = fetch
): Promise<DriveMemoryReadResult> {
  if (!isDriveMemoryConfigured()) {
    return { configured: false, loadedFiles: [], content: "" };
  }

  try {
    const files = await listDriveMemoryFiles(fetchImpl);
    if (files.length === 0) {
      return { configured: true, loadedFiles: [], content: "" };
    }

    const indexFile = findDriveFile(files, "INDEX.md");
    const targetSecondaryName = selectRelevantMemoryFile(query);
    let secondaryFile = findDriveFile(files, targetSecondaryName);
    if (!secondaryFile) {
      for (const fallbackName of SECONDARY_MEMORY_FILES) {
        secondaryFile = findDriveFile(files, fallbackName);
        if (secondaryFile) break;
      }
    }

    const selected: DriveFileMeta[] = [];
    if (indexFile) selected.push(indexFile);
    if (secondaryFile && (!indexFile || secondaryFile.id !== indexFile.id)) {
      selected.push(secondaryFile);
    }

    const contents = await Promise.all(
      selected.map(async (f) => ({
        name: f.name,
        content: await readDriveFileText(f, fetchImpl).catch(() => ""),
        // LEARNING_LOG is append-only: the newest entries are at the END, so keep the tail when over budget.
        keep: /^LEARNING_LOG/i.test(f.name) ? ("tail" as const) : ("head" as const)
      }))
    );

    const nonEmpty = contents.filter((c) => c.content.trim().length > 0);
    const merged = truncateMemoryContent(nonEmpty, MAX_MEMORY_CHARS);

    return {
      configured: true,
      loadedFiles: nonEmpty.map((c) => c.name),
      content: merged
    };
  } catch (err: any) {
    return {
      configured: true,
      loadedFiles: [],
      content: "",
      error: err?.message || "Gagal memuat memori Drive."
    };
  }
}

export async function appendControlledLearning(
  params: { category: unknown; summary: unknown },
  fetchImpl: typeof fetch = fetch
): Promise<AppendLearningResult> {
  const category: LearningCategory = isValidLearningCategory(params.category) ? params.category : "lesson";
  const summary = typeof params.summary === "string" ? params.summary.trim() : "";

  if (!summary) {
    return { ok: false, errorCode: "INVALID_INPUT", error: "Ringkasan memori tidak boleh kosong." };
  }

  const secretCheck = containsSensitiveSecret(summary);
  if (secretCheck.blocked) {
    return { ok: false, errorCode: "SECRET_BLOCKED", error: secretCheck.reason };
  }

  if (!isDriveMemoryConfigured()) {
    return {
      ok: false,
      errorCode: "UNCONFIGURED",
      error: "Google Drive Memory belum dikonfigurasi di Environment Variables Vercel."
    };
  }

  const entry = formatLearningEntry(category, summary);

  try {
    const token = await getDriveAccessToken(fetchImpl);
    const { folderId } = getDriveConfig();
    const files = await listDriveMemoryFiles(fetchImpl);
    const learningFile = findDriveFile(files, "LEARNING_LOG.md");

    if (learningFile) {
      const existing = await readDriveFileText(learningFile, fetchImpl).catch(() => "");
      const updatedBody = existing.trimEnd() ? `${existing.trimEnd()}\n${entry}\n` : `# Learning Log\n\n${entry}\n`;
      const patchUrl = `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(learningFile.id)}?uploadType=media&supportsAllDrives=true`;
      const patchRes = await fetchImpl(patchUrl, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "text/plain; charset=utf-8"
        },
        body: updatedBody,
        signal: AbortSignal.timeout(12_000)
      });
      if (!patchRes.ok) {
        return {
          ok: false,
          errorCode: "DRIVE_ERROR",
          error: `Gagal menyimpan ke ${learningFile.name} (HTTP ${patchRes.status}).`
        };
      }
      return { ok: true, entry, fileName: learningFile.name };
    }

    // Create LEARNING_LOG.md in folder if not yet present
    const boundary = `luna_mem_${crypto.randomUUID().slice(0, 8)}`;
    const metadata = JSON.stringify({
      name: "LEARNING_LOG.md",
      parents: [folderId],
      mimeType: "text/markdown"
    });
    const contentBody = `# Learning Log\n\n${entry}\n`;
    const multipartBody = [
      `--${boundary}`,
      "Content-Type: application/json; charset=UTF-8",
      "",
      metadata,
      `--${boundary}`,
      "Content-Type: text/markdown; charset=UTF-8",
      "",
      contentBody,
      `--${boundary}--`
    ].join("\r\n");

    const createRes = await fetchImpl(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`
        },
        body: multipartBody,
        signal: AbortSignal.timeout(12_000)
      }
    );

    if (!createRes.ok) {
      return {
        ok: false,
        errorCode: "DRIVE_ERROR",
        error: `Gagal membuat LEARNING_LOG.md di Drive (HTTP ${createRes.status}).`
      };
    }

    return { ok: true, entry, fileName: "LEARNING_LOG.md" };
  } catch (err: any) {
    return {
      ok: false,
      errorCode: "DRIVE_ERROR",
      error: err?.message || "Gagal menulis ke Google Drive."
    };
  }
}

// --- Dynamic Read-Only Team Agents Loader (AGENTS/ subfolder) ---
const agentFileCache = new Map<string, { content: string; expiresAtMs: number }>();
let cachedAgentsFolderId: { id: string; expiresAtMs: number } | null = null;
const AGENT_CACHE_TTL_MS = 5 * 60 * 1000;

const AGENT_TRIGGERS: Array<{ name: string; file: string; pattern: RegExp }> = [
  { name: "Ayling", file: "AGENT_AYLING.md", pattern: /\b(ayling|blueprint|arsitektur|architecture|schema|database|adr|roadmap|spec|wbs|rencana)\b/i },
  { name: "Nia", file: "AGENT_NIA.md", pattern: /\b(nia|ui|ux|desain|design|wireframe|layout|token|tailwind|dashboard|komponen|visual|tampilan)\b/i },
  { name: "Izumi", file: "AGENT_IZUMI.md", pattern: /\b(izumi|dokumentasi|docs|readme|changelog|copywriting|caption|artikel|thread|skrip)\b/i },
  { name: "Akari", file: "AGENT_AKARI.md", pattern: /\b(akari|bisnis|business|pricing|harga|monetisasi|icp|kompetitor|pasar|marketing|brand|konten)\b/i },
  { name: "Kei", file: "AGENT_KEI.md", pattern: /\b(kei|qa|qc|test|testing|bug|audit|keamanan|security|review|diff|celah)\b/i },
  { name: "Aria", file: "AGENT_ARIA.md", pattern: /\b(aria|riset|research|bandingkan|benchmark|tren|alternatif|referensi)\b/i },
  { name: "Ray", file: "AGENT_RAY.md", pattern: /\b(ray|advisor|risiko|prioritas|strategi|kritik|evaluasi)\b/i }
];

async function findAgentsSubfolderId(token: string, rootFolderId: string): Promise<string | null> {
  if (cachedAgentsFolderId && Date.now() < cachedAgentsFolderId.expiresAtMs) return cachedAgentsFolderId.id;
  const q = encodeURIComponent(
    `'${rootFolderId}' in parents and name = 'AGENTS' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=1`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { files?: Array<{ id: string }> };
  const id = json.files?.[0]?.id || null;
  if (id) cachedAgentsFolderId = { id, expiresAtMs: Date.now() + AGENT_CACHE_TTL_MS };
  return id;
}

export async function loadDriveTeamAgent(userText: string): Promise<{ loadedAgents: string[]; agentPrompt: string }> {
  if (!isDriveMemoryConfigured()) return { loadedAgents: [], agentPrompt: "" };
  const matched = AGENT_TRIGGERS.find((a) => a.pattern.test(userText));
  if (!matched) return { loadedAgents: [], agentPrompt: "" };

  // Pola arsitektur Luna -> Ayling -> spesialis: Ayling ikut sebagai koordinator teknis bila tugas bukan sekadar obrolan ringan
  const targets: Array<{ name: string; file: string }> = [];
  if (matched.file !== "AGENT_AYLING.md" && ["AGENT_NIA.md", "AGENT_KEI.md", "AGENT_AKARI.md"].includes(matched.file)) {
    targets.push({ name: "Ayling", file: "AGENT_AYLING.md" });
  }
  targets.push({ name: matched.name, file: matched.file });
  if (matched.file === "AGENT_NIA.md" || matched.file === "AGENT_IZUMI.md") {
    targets.push({ name: "Anti-Slop", file: "AGENT_ANTISLOP.md" });
  }

  const { folderId } = getDriveConfig();
  const token = await getDriveAccessToken();
  const agentsFolderId = await findAgentsSubfolderId(token, folderId);
  if (!agentsFolderId) return { loadedAgents: [], agentPrompt: "" };

  const loadedAgents: string[] = [];
  const chunks: string[] = [];

  for (const item of targets) {
    const cached = agentFileCache.get(item.file);
    if (cached && Date.now() < cached.expiresAtMs) {
      loadedAgents.push(item.name);
      chunks.push(cached.content);
      continue;
    }
    const q = encodeURIComponent(`'${agentsFolderId}' in parents and name = '${item.file}' and trashed = false`);
    const listRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType)&pageSize=1`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!listRes.ok) continue;
    const listJson = (await listRes.json()) as { files?: DriveFileMeta[] };
    const meta = listJson.files?.[0];
    if (!meta) continue;

    const isDoc = meta.mimeType === "application/vnd.google-apps.document";
    const readUrl = isDoc
      ? `https://www.googleapis.com/drive/v3/files/${meta.id}/export?mimeType=text/plain`
      : `https://www.googleapis.com/drive/v3/files/${meta.id}?alt=media`;
    const fileRes = await fetch(readUrl, { headers: { Authorization: `Bearer ${token}` } });
    if (!fileRes.ok) continue;

    const text = (await fileRes.text()).trim().slice(0, 1800);
    agentFileCache.set(item.file, { content: text, expiresAtMs: Date.now() + AGENT_CACHE_TTL_MS });
    loadedAgents.push(item.name);
    chunks.push(text);
  }

  return { loadedAgents, agentPrompt: chunks.join("\n\n") };
}
