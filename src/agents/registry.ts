export type AgentId = "ayling" | "nia" | "izumi" | "akari" | "kei" | "aria" | "ray" | "codi";
export type LlmAgentId = Exclude<AgentId, "codi">;
export type PermissionLevel = "L0_READ" | "L1_GENERATE" | "L2_MODIFY" | "L3_SENSITIVE";
export type AgentOnErrorPolicy = "fail_step" | "skip_step" | "degrade_with_note";

export interface AgentContractExecution {
  timeoutMs: number;
  maxRetries: number;
  retryOn: Array<"5xx" | "timeout" | "schema_violation">;
}

export interface AgentContractModel {
  tier: "FAST" | "STRONG";
  temperature: number;
  maxOutputTokens: number;
}

export interface RegisteredAgent {
  id: AgentId;
  name: string;
  version: string;
  role: string;
  mission: string;
  capabilities: string[];
  driveFile: string | null;
  executionMode: "llm_callable" | "github_actions_worker";
  authorizedTools: string[];
  permissionLevel: PermissionLevel;
  requiresApprovalFor: string[];
  model: AgentContractModel;
  execution: AgentContractExecution;
  onError: AgentOnErrorPolicy;
  runsAfter: AgentId[];
  validateEnvelope?: boolean;
  canParticipateInWorkflow: boolean;
}

export type AgentDefinition = RegisteredAgent;

export const AGENT_REGISTRY: RegisteredAgent[] = [
  {
    id: "ayling",
    name: "Ayling",
    version: "1.0.0",
    role: "Product Management & System Architecture",
    mission: "Menyusun rencana teknis, spesifikasi, dan arsitektur modular yang sederhana dan dapat diuji.",
    capabilities: ["planning", "architecture", "system_design", "spec", "wbs"],
    driveFile: "AGENTS/AGENT_AYLING.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "repo_read", "db_read"],
    permissionLevel: "L1_GENERATE",
    requiresApprovalFor: [],
    model: { tier: "STRONG", temperature: 0.15, maxOutputTokens: 800 },
    execution: { timeoutMs: 45_000, maxRetries: 2, retryOn: ["5xx", "timeout"] },
    onError: "fail_step",
    runsAfter: ["aria"],
    canParticipateInWorkflow: true
  },
  {
    id: "nia",
    name: "Nia",
    version: "1.0.0",
    role: "UI/UX Design",
    mission: "Merancang antarmuka, hierarki visual, design token, dan aksesibilitas antarmuka tanpa AI slop.",
    capabilities: ["ui_ux", "design_system", "layout", "accessibility", "frontend_design"],
    driveFile: "AGENTS/AGENT_NIA.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "repo_read"],
    permissionLevel: "L1_GENERATE",
    requiresApprovalFor: [],
    model: { tier: "STRONG", temperature: 0.2, maxOutputTokens: 750 },
    execution: { timeoutMs: 40_000, maxRetries: 2, retryOn: ["5xx", "timeout"] },
    onError: "degrade_with_note",
    runsAfter: [],
    canParticipateInWorkflow: true
  },
  {
    id: "izumi",
    name: "Izumi",
    version: "1.0.0",
    role: "Documentation & Copywriting",
    mission: "Menyusun dokumentasi teknis dan tulisan terstruktur dengan jejak bukti nyata tanpa klise.",
    capabilities: ["documentation", "copywriting", "changelog", "summary"],
    driveFile: "AGENTS/AGENT_IZUMI.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "repo_read"],
    permissionLevel: "L1_GENERATE",
    requiresApprovalFor: [],
    model: { tier: "STRONG", temperature: 0.15, maxOutputTokens: 800 },
    execution: { timeoutMs: 40_000, maxRetries: 2, retryOn: ["5xx", "timeout"] },
    onError: "degrade_with_note",
    runsAfter: ["ayling", "ray"],
    canParticipateInWorkflow: true
  },
  {
    id: "akari",
    name: "Akari",
    version: "1.0.0",
    role: "Business & Marketing Strategy",
    mission: "Mengevaluasi nilai bisnis, ICP, monetisasi MVP, dan strategi konten berbasis data nyata.",
    capabilities: ["business_value", "pricing", "monetization", "marketing", "icp"],
    driveFile: "AGENTS/AGENT_AKARI.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "web_search_grounding"],
    permissionLevel: "L1_GENERATE",
    requiresApprovalFor: [],
    model: { tier: "STRONG", temperature: 0.2, maxOutputTokens: 750 },
    execution: { timeoutMs: 40_000, maxRetries: 2, retryOn: ["5xx", "timeout"] },
    onError: "degrade_with_note",
    runsAfter: [],
    canParticipateInWorkflow: true
  },
  {
    id: "kei",
    name: "Kei",
    version: "1.0.0",
    role: "Quality Assurance & Security",
    mission: "Menilai risiko keamanan, celah otorisasi, dan regresi secara objektif berbasis bukti.",
    capabilities: ["security_review", "qa_audit", "regression_review"],
    driveFile: "AGENTS/AGENT_KEI.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "repo_read"],
    permissionLevel: "L1_GENERATE",
    requiresApprovalFor: [],
    model: { tier: "STRONG", temperature: 0.15, maxOutputTokens: 900 },
    execution: { timeoutMs: 40_000, maxRetries: 2, retryOn: ["5xx", "timeout", "schema_violation"] },
    onError: "degrade_with_note",
    runsAfter: [],
    validateEnvelope: true,
    canParticipateInWorkflow: true
  },
  {
    id: "aria",
    name: "Aria",
    version: "1.0.0",
    role: "Research & Technical Intelligence",
    mission: "Mengumpulkan fakta teknis dan referensi resmi terverifikasi melalui pencarian web.",
    capabilities: ["web_research", "tech_evaluation", "benchmark"],
    driveFile: "AGENTS/AGENT_ARIA.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "web_search_grounding"],
    permissionLevel: "L0_READ",
    requiresApprovalFor: [],
    model: { tier: "STRONG", temperature: 0.15, maxOutputTokens: 700 },
    execution: { timeoutMs: 40_000, maxRetries: 2, retryOn: ["5xx", "timeout"] },
    onError: "degrade_with_note",
    runsAfter: [],
    canParticipateInWorkflow: true
  },
  {
    id: "ray",
    name: "Ray",
    version: "1.0.0",
    role: "Strategic Advisor",
    mission: "Menantang rencana arsitektur dan prioritas bisnis untuk mencegah over-engineering.",
    capabilities: ["strategic_challenge", "risk_challenge", "go_no_go"],
    driveFile: "AGENTS/AGENT_RAY.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read"],
    permissionLevel: "L1_GENERATE",
    requiresApprovalFor: [],
    model: { tier: "STRONG", temperature: 0.15, maxOutputTokens: 700 },
    execution: { timeoutMs: 40_000, maxRetries: 2, retryOn: ["5xx", "timeout"] },
    onError: "degrade_with_note",
    runsAfter: ["ayling"],
    canParticipateInWorkflow: true
  },
  {
    id: "codi",
    name: "Codi",
    version: "1.0.0",
    role: "Coding & GitHub Automation",
    mission: "Menyiapkan rencana perubahan di branch feat/* dan membuka Draft PR lewat GitHub Actions.",
    capabilities: ["implement_change", "github_draft_pr"],
    driveFile: null,
    executionMode: "github_actions_worker",
    authorizedTools: ["repo_read", "github_draft_pr"],
    permissionLevel: "L2_MODIFY",
    requiresApprovalFor: ["github_merge"],
    model: { tier: "STRONG", temperature: 0.15, maxOutputTokens: 1500 },
    execution: { timeoutMs: 600_000, maxRetries: 1, retryOn: ["timeout"] },
    onError: "fail_step",
    runsAfter: ["ayling"],
    canParticipateInWorkflow: true
  }
];

export function getAgentContract(id: AgentId): RegisteredAgent {
  const found = AGENT_REGISTRY.find((a) => a.id === id);
  if (!found) throw new Error(`Agent tidak ditemukan di registry: ${id}`);
  return found;
}

const CAPABILITY_KEYWORDS: Array<{ capability: string; pattern: RegExp }> = [
  { capability: "ui_ux", pattern: /(ui|ux|desain|design|wireframe|layout|token|tailwind|komponen|tampilan|visual)/i },
  { capability: "business_value", pattern: /(bisnis|business|pricing|harga|monetisasi|icp|nilai fitur|value|revenue|marketing|pasar|roi)/i },
  { capability: "security_review", pattern: /(keamanan|security|qa|audit|celah|auth|csrf|xss|validasi|regresi|risiko teknis)/i },
  { capability: "web_research", pattern: /(riset|research|benchmark|bandingkan|referensi|tren|dokumentasi terbaru)/i },
  { capability: "planning", pattern: /(arsitektur|architecture|rencana|plan|roadmap|spec|wbs|schema|migrasi)/i },
  { capability: "strategic_challenge", pattern: /(tantang|challenge|go no go|prioritas|keputusan|over-engineering|trade-off|strategi)/i },
  { capability: "documentation", pattern: /(dokumentasi|docs|readme|changelog|ringkasan dokumen|copywriting)/i }
];

/**
 * Capability-based agent selector (S2): picks up to maxAgents (default 3) LLM agents.
 * Explicit mentions of agent names are honored first, then capability keyword matches.
 */
export function selectAgentsForObjective(objective: string, maxAgents = 3): LlmAgentId[] {
  const cap = Math.max(1, Math.min(5, maxAgents));
  const selected: LlmAgentId[] = [];
  const llmAgents = AGENT_REGISTRY.filter((a) => a.executionMode === "llm_callable");

  const add = (id: LlmAgentId) => {
    if (!selected.includes(id) && selected.length < cap) selected.push(id);
  };

  // 1. Explicit agent names mentioned by user
  for (const agent of llmAgents) {
    if (new RegExp(`\b${agent.id}\b`, "i").test(objective)) {
      add(agent.id as LlmAgentId);
    }
  }

  // 2. Capability-based matches
  for (const rule of CAPABILITY_KEYWORDS) {
    if (selected.length >= cap) break;
    if (rule.pattern.test(objective)) {
      const match = llmAgents.find((a) => a.capabilities.includes(rule.capability));
      if (match) add(match.id as LlmAgentId);
    }
  }

  // 3. If Ray is selected to challenge, ensure Ayling is present when room permits
  if (selected.includes("ray") && !selected.includes("ayling") && selected.length < cap) {
    add("ayling");
  }

  if (selected.length === 0) {
    add("ayling");
  }
  return selected.slice(0, cap);
}

/**
 * Strict Codi intent detector:
 * Hanya aktif jika user SECARA EKSPLISIT memerintahkan aksi coding/PR/push GitHub,
 * dan SELALU FALSE untuk prompt audit, evaluasi, atau read-only.
 */
export function isExplicitCodiActionCommand(text: string): boolean {
  const lower = text.toLowerCase().trim();
  if (/(audit|do not modify|read-only|tanpa mengubah|evaluasi|status integrasi|jangan ubah)/i.test(lower)) {
    return false;
  }
  return /^(?:codi[:,\s]|suruh codi|minta codi|jalankan codi|buatkan pr|buka pr|push ke github|buat fitur di repo|fix bug di repo)/i.test(
    lower
  );
}

export function isReadOnlyAuditRequest(text: string): boolean {
  return /(internal agent integration|orchestration audit|audit objectives|audit phase 1|agent integration matrix)/i.test(
    text
  );
}

export function isMultiAgentWorkflowRequest(text: string): boolean {
  const lower = text.toLowerCase();
  const mentioned = ["ayling", "aria", "ray", "kei", "izumi", "nia", "akari"].filter((n) =>
    new RegExp(`\b${n}\b`, "i").test(lower)
  );
  return mentioned.length >= 2 && !isReadOnlyAuditRequest(text);
}
