export type EvidenceClass = "VERIFIED" | "PARTIALLY_VERIFIED" | "UNVERIFIED" | "NOT_IMPLEMENTED" | "BLOCKED";

export interface AgentFinding {
  id: string;
  claim: string;
  evidenceClass: EvidenceClass;
  evidenceRefs?: string[];
  severity?: "P0" | "P1" | "P2" | "P3";
}

export interface AgentOutputEnvelope {
  agentId: string;
  executionId: string;
  traceId: string;
  status: "succeeded" | "failed" | "needs_clarification";
  summary: string;
  findings: AgentFinding[];
  confidence: number;
}

export type EnvelopeValidationResult =
  | { ok: true; envelope: AgentOutputEnvelope }
  | { ok: false; code: "INVALID_JSON" | "SCHEMA_VIOLATION" | "VERIFIED_MISSING_EVIDENCE"; reason: string };

const VALID_STATUS = new Set(["succeeded", "failed", "needs_clarification"]);
const VALID_EVIDENCE = new Set(["VERIFIED", "PARTIALLY_VERIFIED", "UNVERIFIED", "NOT_IMPLEMENTED", "BLOCKED"]);
const VALID_SEVERITY = new Set(["P0", "P1", "P2", "P3"]);

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fence ? fence[1].trim() : trimmed;
}

/**
 * Validates structured agent output envelope (AGENT_CONTRACT_STANDARD.md section 3 & S3).
 * Rule: any finding marked VERIFIED must carry at least one non-empty evidenceRef.
 */
export function validateAgentOutputEnvelope(
  rawText: string,
  expected: { agentId: string; executionId: string; traceId: string }
): EnvelopeValidationResult {
  let parsed: any;
  try {
    parsed = JSON.parse(extractJsonText(rawText));
  } catch {
    return { ok: false, code: "INVALID_JSON", reason: "Output bukan JSON valid." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, code: "SCHEMA_VIOLATION", reason: "Amplop output harus berupa objek JSON." };
  }
  if (!VALID_STATUS.has(parsed.status)) {
    return { ok: false, code: "SCHEMA_VIOLATION", reason: "Field status tidak valid." };
  }
  if (typeof parsed.summary !== "string" || !parsed.summary.trim() || parsed.summary.length > 1200) {
    return { ok: false, code: "SCHEMA_VIOLATION", reason: "Field summary wajib string non-kosong maks 1200 karakter." };
  }
  if (!Array.isArray(parsed.findings)) {
    return { ok: false, code: "SCHEMA_VIOLATION", reason: "Field findings wajib array." };
  }
  if (typeof parsed.confidence !== "number" || Number.isNaN(parsed.confidence) || parsed.confidence < 0 || parsed.confidence > 1) {
    return { ok: false, code: "SCHEMA_VIOLATION", reason: "Field confidence wajib angka 0 sampai 1." };
  }

  for (let i = 0; i < parsed.findings.length; i++) {
    const f = parsed.findings[i];
    if (!f || typeof f !== "object") {
      return { ok: false, code: "SCHEMA_VIOLATION", reason: `findings[${i}] bukan objek.` };
    }
    if (typeof f.id !== "string" || !f.id.trim() || typeof f.claim !== "string" || !f.claim.trim()) {
      return { ok: false, code: "SCHEMA_VIOLATION", reason: `findings[${i}] wajib memiliki id dan claim.` };
    }
    if (!VALID_EVIDENCE.has(f.evidenceClass)) {
      return { ok: false, code: "SCHEMA_VIOLATION", reason: `findings[${i}].evidenceClass tidak valid.` };
    }
    if (f.severity !== undefined && !VALID_SEVERITY.has(f.severity)) {
      return { ok: false, code: "SCHEMA_VIOLATION", reason: `findings[${i}].severity tidak valid.` };
    }
    if (f.evidenceClass === "VERIFIED") {
      const refs = Array.isArray(f.evidenceRefs)
        ? f.evidenceRefs.filter((r: unknown) => typeof r === "string" && r.trim().length > 0)
        : [];
      if (refs.length === 0) {
        return {
          ok: false,
          code: "VERIFIED_MISSING_EVIDENCE",
          reason: `findings[${i}] (${f.id}) berstatus VERIFIED tetapi tidak memiliki evidenceRefs.`
        };
      }
    }
  }

  return {
    ok: true,
    envelope: {
      agentId: expected.agentId,
      executionId: expected.executionId,
      traceId: expected.traceId,
      status: parsed.status,
      summary: parsed.summary.trim(),
      findings: parsed.findings,
      confidence: parsed.confidence
    }
  };
}
