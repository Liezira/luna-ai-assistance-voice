import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type SkillId = "ayling" | "nia" | "izumi" | "akari" | "antislop";

interface SkillDef {
  id: SkillId;
  corePath: string;
  priority: number;
  triggers: string[];
  references: Array<{ path: string; triggers: string[] }>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export class LazySkillLoader {
  private readonly skills: SkillDef[];
  private readonly cache = new Map<string, string>();
  private readonly fullCorpusTokens: number;

  constructor(private readonly maxSkillTokens = Number(process.env.MAX_SKILL_TOKENS || 1400)) {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "registry.json"), "utf-8"));
    this.skills = raw.skills;
    this.fullCorpusTokens = this.skills.reduce((acc, s) => {
      let t = estimateTokens(this.read(s.corePath));
      for (const r of s.references) t += estimateTokens(this.read(r.path));
      return acc + t;
    }, 0);
  }

  private read(rel: string): string {
    if (this.cache.has(rel)) return this.cache.get(rel)!;
    const text = fs.readFileSync(path.join(__dirname, rel), "utf-8").trim();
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
