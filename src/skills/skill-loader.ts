import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUNDLED_SKILL_FILES,
  BUNDLED_SKILL_REGISTRY,
  type SkillDef,
  type SkillId
} from "./bundled-skills.js";

export type { SkillId };

export interface LazySkillLoaderOptions {
  maxSkillTokens?: number;
  skillsDir?: string;
}

function resolveDefaultSkillsDir(): string | null {
  const candidates: string[] = [];
  try {
    candidates.push(path.dirname(fileURLToPath(import.meta.url)));
  } catch {
    // Ignore if import.meta.url cannot be converted to a file path in bundled runtimes.
  }
  try {
    candidates.push(path.join(process.cwd(), "src", "skills"));
  } catch {
    // Ignore if process.cwd() is unavailable.
  }
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, "registry.json"))) {
        return dir;
      }
    } catch {
      // Try next candidate directory.
    }
  }
  return null;
}

const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export class LazySkillLoader {
  private readonly skills: SkillDef[];
  private readonly cache = new Map<string, string>();
  private readonly fullCorpusTokens: number;
  private readonly maxSkillTokens: number;
  private readonly skillsDir: string | null;

  constructor(optionsOrMaxTokens?: number | LazySkillLoaderOptions) {
    const opts: LazySkillLoaderOptions =
      typeof optionsOrMaxTokens === "number"
        ? { maxSkillTokens: optionsOrMaxTokens }
        : (optionsOrMaxTokens ?? {});

    this.maxSkillTokens = opts.maxSkillTokens ?? Number(process.env.MAX_SKILL_TOKENS || 1400);
    this.skillsDir = opts.skillsDir !== undefined ? opts.skillsDir : resolveDefaultSkillsDir();
    this.skills = this.loadRegistry();
    this.fullCorpusTokens = this.skills.reduce((acc, s) => {
      let t = estimateTokens(this.read(s.corePath));
      for (const r of s.references) t += estimateTokens(this.read(r.path));
      return acc + t;
    }, 0);
  }

  private loadRegistry(): SkillDef[] {
    if (this.skillsDir) {
      try {
        const regPath = path.join(this.skillsDir, "registry.json");
        if (fs.existsSync(regPath)) {
          const raw = JSON.parse(fs.readFileSync(regPath, "utf-8"));
          if (Array.isArray(raw?.skills)) {
            return raw.skills;
          }
        }
      } catch {
        // Fall through to bundled registry.
      }
    }
    return BUNDLED_SKILL_REGISTRY.skills;
  }

  private read(rel: string): string {
    if (this.cache.has(rel)) return this.cache.get(rel)!;

    let text: string | undefined;
    if (this.skillsDir) {
      try {
        const diskPath = path.join(this.skillsDir, rel);
        if (fs.existsSync(diskPath)) {
          text = fs.readFileSync(diskPath, "utf-8").trim();
        }
      } catch {
        // Fall through to bundled skill corpus.
      }
    }

    if (text === undefined) {
      const bundled = BUNDLED_SKILL_FILES[rel];
      if (bundled === undefined) {
        throw new Error(`Skill asset '${rel}' tidak ditemukan.`);
      }
      text = bundled.trim();
    }

    this.cache.set(rel, text);
    return text;
  }

  public resolve(userText: string, explicit: SkillId[] = []) {
    const lower = userText.toLowerCase();
    const matched = new Set<SkillId>(explicit);
    for (const s of this.skills) {
      if (s.triggers.some((t) => lower.includes(t))) matched.add(s.id);
    }
    if (matched.has("nia") || matched.has("izumi")) matched.add("antislop");

    const ordered = this.skills.filter((s) => matched.has(s.id)).sort((a, b) => a.priority - b.priority);
    const loadedSkills: SkillId[] = [];
    const loadedReferences: string[] = [];
    const chunks: string[] = [];
    let used = 0;

    for (const s of ordered) {
      const txt = this.read(s.corePath);
      const cost = estimateTokens(txt);
      if (used + cost > this.maxSkillTokens) continue;
      chunks.push(txt);
      loadedSkills.push(s.id);
      used += cost;
    }

    for (const s of ordered) {
      if (!loadedSkills.includes(s.id)) continue;
      for (const r of s.references) {
        if (!r.triggers.some((t) => lower.includes(t))) continue;
        const txt = this.read(r.path);
        const cost = estimateTokens(txt);
        if (used + cost > this.maxSkillTokens) continue;
        chunks.push(txt);
        loadedReferences.push(r.path);
        used += cost;
      }
    }

    const systemAppendix = chunks.join("\n\n");
    const bundleHash = crypto.createHash("sha256").update(systemAppendix || "none").digest("hex").slice(0, 16);
    return {
      loadedSkills,
      loadedReferences,
      estimatedTokens: used,
      tokensSavedVsFullLoad: Math.max(0, this.fullCorpusTokens - used),
      bundleHash,
      systemAppendix
    };
  }
}
