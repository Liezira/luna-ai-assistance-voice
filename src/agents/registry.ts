export interface RegisteredAgent {
  id: "ayling" | "nia" | "izumi" | "akari" | "kei" | "aria" | "ray" | "codi";
  name: string;
  role: string;
  driveFile: string | null;
  executionMode: "llm_callable" | "github_actions_worker";
  authorizedTools: string[];
  canParticipateInWorkflow: boolean;
}

export const AGENT_REGISTRY: RegisteredAgent[] = [
  {
    id: "ayling",
    name: "Ayling",
    role: "Product Management & System Architecture",
    driveFile: "AGENTS/AGENT_AYLING.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "orchestrator_plan"],
    canParticipateInWorkflow: true
  },
  {
    id: "nia",
    name: "Nia",
    role: "UI/UX Design",
    driveFile: "AGENTS/AGENT_NIA.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "antislop_gate"],
    canParticipateInWorkflow: true
  },
  {
    id: "izumi",
    name: "Izumi",
    role: "Documentation & Copywriting",
    driveFile: "AGENTS/AGENT_IZUMI.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "antislop_gate"],
    canParticipateInWorkflow: true
  },
  {
    id: "akari",
    name: "Akari",
    role: "Business & Marketing Strategy",
    driveFile: "AGENTS/AGENT_AKARI.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read"],
    canParticipateInWorkflow: true
  },
  {
    id: "kei",
    name: "Kei",
    role: "Quality Assurance & Security",
    driveFile: "AGENTS/AGENT_KEI.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "security_audit"],
    canParticipateInWorkflow: true
  },
  {
    id: "aria",
    name: "Aria",
    role: "Research & Technical Intelligence",
    driveFile: "AGENTS/AGENT_ARIA.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read", "google_search_grounding"],
    canParticipateInWorkflow: true
  },
  {
    id: "ray",
    name: "Ray",
    role: "Strategic Advisor",
    driveFile: "AGENTS/AGENT_RAY.md",
    executionMode: "llm_callable",
    authorizedTools: ["drive_memory_read"],
    canParticipateInWorkflow: true
  },
  {
    id: "codi",
    name: "Codi",
    role: "Coding & GitHub Automation",
    driveFile: null,
    executionMode: "github_actions_worker",
    authorizedTools: ["github_workflow_dispatch", "git_branch_guard", "github_draft_pr"],
    canParticipateInWorkflow: true
  }
];

/**
 * Strict Codi intent detector:
 * Hanya aktif jika user SECARA EKSPLISIT memerintahkan aksi coding/PR/push GitHub,
 * dan SELALU FALSE untuk prompt audit, evaluasi, atau read-only.
 */
export function isExplicitCodiActionCommand(text: string): boolean {
  const lower = text.toLowerCase().trim();
  if (/\b(audit|do not modify|read-only|tanpa mengubah|evaluasi|status integrasi|jangan ubah)\b/i.test(lower)) {
    return false;
  }
  return /^(?:codi[:,\s]|suruh codi|minta codi|jalankan codi|buatkan pr|buka pr|push ke github|buat fitur di repo|fix bug di repo)/i.test(
    lower
  );
}

export function isReadOnlyAuditRequest(text: string): boolean {
  return /\b(internal agent integration|orchestration audit|audit objectives|audit phase 1|agent integration matrix)\b/i.test(
    text
  );
}

export function isMultiAgentWorkflowRequest(text: string): boolean {
  const lower = text.toLowerCase();
  const mentioned = ["ayling", "aria", "ray", "kei", "izumi", "nia", "akari"].filter((n) =>
    new RegExp(`\\b${n}\\b`, "i").test(lower)
  );
  return mentioned.length >= 2 && !isReadOnlyAuditRequest(text);
}
