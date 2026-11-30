export const MAX_ATTACHMENTS = 4;
export const MAX_FILE_BYTES = 2.5 * 1024 * 1024; // 2.5 MB per file (aman untuk batas body 4.5 MB Vercel)
export const MAX_TOTAL_BYTES = 3 * 1024 * 1024; // 3 MB total sebelum encoding base64
export const MAX_TEXT_CHARS_PER_FILE = 40_000;
export const MAX_HISTORY_TURNS = 6;
export const MAX_HISTORY_CHARS = 4_000;

export const ALLOWED_BINARY_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
  "audio/mp4"
]);

export const ALLOWED_TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "text/css",
  "text/javascript",
  "application/json",
  "application/xml",
  "text/xml",
  "application/x-yaml",
  "text/yaml",
  "application/javascript",
  "application/typescript"
]);

export const ALLOWED_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".sql",
  ".xml",
  ".yaml",
  ".yml",
  ".log",
  ".env",
  ".sh"
]);

export interface IncomingAttachment {
  name?: unknown;
  mimeType?: unknown;
  size?: unknown;
  dataBase64?: unknown;
  textContent?: unknown;
}

export interface ValidatedAttachment {
  name: string;
  mimeType: string;
  size: number;
  kind: "binary" | "text";
  dataBase64?: string;
  textContent?: string;
}

export interface ChatHistoryTurn {
  role: "user" | "model";
  text: string;
}

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export function sanitizeFileName(raw: unknown): string {
  const str = typeof raw === "string" ? raw : "lampiran";
  const cleaned = str.replace(/[/\\?%*:|"<>]/g, "_").replace(/\s+/g, " ").trim();
  return (cleaned || "lampiran").slice(0, 120);
}

export function getFileExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx).toLowerCase();
}

export function isSupportedTextAttachment(name: string, mimeType: string): boolean {
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
  if (ALLOWED_TEXT_MIME_TYPES.has(normalized) || normalized.startsWith("text/")) {
    return true;
  }
  return ALLOWED_TEXT_EXTENSIONS.has(getFileExtension(name));
}

export function isSupportedBinaryAttachment(mimeType: string): boolean {
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
  return ALLOWED_BINARY_MIME_TYPES.has(normalized);
}

export function validateAttachments(
  rawList: unknown
): { ok: true; attachments: ValidatedAttachment[] } | { ok: false; error: string } {
  if (rawList === undefined || rawList === null) {
    return { ok: true, attachments: [] };
  }
  if (!Array.isArray(rawList)) {
    return { ok: false, error: "Format lampiran tidak valid." };
  }
  if (rawList.length > MAX_ATTACHMENTS) {
    return { ok: false, error: `Maksimal ${MAX_ATTACHMENTS} file per pesan ya.` };
  }

  const validated: ValidatedAttachment[] = [];
  let totalBytes = 0;

  for (const item of rawList) {
    if (!item || typeof item !== "object") {
      return { ok: false, error: "Ada lampiran yang formatnya tidak valid." };
    }
    const raw = item as IncomingAttachment;
    const name = sanitizeFileName(raw.name);
    const mimeType = typeof raw.mimeType === "string" ? raw.mimeType.toLowerCase().split(";")[0].trim() : "";

    if (typeof raw.textContent === "string" && isSupportedTextAttachment(name, mimeType || "text/plain")) {
      const byteLen = Buffer.byteLength(raw.textContent, "utf8");
      if (byteLen > MAX_FILE_BYTES) {
        return { ok: false, error: `Ukuran "${name}" melebihi batas 2,5 MB.` };
      }
      totalBytes += byteLen;
      if (totalBytes > MAX_TOTAL_BYTES) {
        return { ok: false, error: "Total ukuran semua lampiran melebihi batas 3 MB." };
      }
      validated.push({
        name,
        mimeType: mimeType || "text/plain",
        size: byteLen,
        kind: "text",
        textContent: raw.textContent.slice(0, MAX_TEXT_CHARS_PER_FILE)
      });
      continue;
    }

    if (typeof raw.dataBase64 === "string" && isSupportedBinaryAttachment(mimeType)) {
      const cleanedBase64 = raw.dataBase64.replace(/\s+/g, "");
      if (!cleanedBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanedBase64)) {
        return { ok: false, error: `Data file "${name}" tidak valid.` };
      }
      const byteLen = Math.floor((cleanedBase64.length * 3) / 4);
      if (byteLen > MAX_FILE_BYTES) {
        return { ok: false, error: `Ukuran "${name}" melebihi batas 2,5 MB.` };
      }
      totalBytes += byteLen;
      if (totalBytes > MAX_TOTAL_BYTES) {
        return { ok: false, error: "Total ukuran semua lampiran melebihi batas 3 MB." };
      }
      validated.push({
        name,
        mimeType,
        size: byteLen,
        kind: "binary",
        dataBase64: cleanedBase64
      });
      continue;
    }

    // Fallback: base64-encoded text/code file
    if (typeof raw.dataBase64 === "string" && isSupportedTextAttachment(name, mimeType)) {
      const cleanedBase64 = raw.dataBase64.replace(/\s+/g, "");
      if (!cleanedBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanedBase64)) {
        return { ok: false, error: `Data file "${name}" tidak valid.` };
      }
      const decoded = Buffer.from(cleanedBase64, "base64").toString("utf8");
      const byteLen = Buffer.byteLength(decoded, "utf8");
      if (byteLen > MAX_FILE_BYTES) {
        return { ok: false, error: `Ukuran "${name}" melebihi batas 2,5 MB.` };
      }
      totalBytes += byteLen;
      if (totalBytes > MAX_TOTAL_BYTES) {
        return { ok: false, error: "Total ukuran semua lampiran melebihi batas 3 MB." };
      }
      validated.push({
        name,
        mimeType: mimeType || "text/plain",
        size: byteLen,
        kind: "text",
        textContent: decoded.slice(0, MAX_TEXT_CHARS_PER_FILE)
      });
      continue;
    }

    return {
      ok: false,
      error: `Format file "${name}" belum didukung. Coba lampirkan gambar, PDF, audio, atau file teks/kode.`
    };
  }

  return { ok: true, attachments: validated };
}

export function buildGeminiUserParts(userPrompt: string, attachments: ValidatedAttachment[]): GeminiPart[] {
  const parts: GeminiPart[] = [];

  for (const file of attachments) {
    if (file.kind === "binary" && file.dataBase64) {
      parts.push({
        inlineData: {
          mimeType: file.mimeType,
          data: file.dataBase64
        }
      });
    } else if (file.kind === "text" && file.textContent !== undefined) {
      parts.push({
        text: `[Lampiran file: ${file.name}]\n\`\`\`\n${file.textContent}\n\`\`\``
      });
    }
  }

  const trimmedPrompt = userPrompt.trim();
  if (trimmedPrompt) {
    parts.push({ text: trimmedPrompt });
  } else if (attachments.length > 0) {
    parts.push({ text: "Tolong bantu pahami dan jelaskan isi file yang kulampirkan ini ya." });
  }

  return parts;
}

export function sanitizeHistory(rawHistory: unknown): ChatHistoryTurn[] {
  if (!Array.isArray(rawHistory)) return [];
  const turns: ChatHistoryTurn[] = [];
  for (const entry of rawHistory.slice(-MAX_HISTORY_TURNS)) {
    if (!entry || typeof entry !== "object") continue;
    const role = (entry as any).role === "model" || (entry as any).role === "assistant" ? "model" : "user";
    const text = typeof (entry as any).text === "string" ? (entry as any).text.trim() : "";
    if (!text) continue;
    turns.push({ role, text: text.slice(0, MAX_HISTORY_CHARS) });
  }
  return turns;
}
