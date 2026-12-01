import crypto from "node:crypto";
import { listRecentAgentExecutions, pingDatabase, recordAgentExecution } from "../db/client.js";
import { callGeminiWithGuards } from "../llm/router.js";
import { getDriveMemoryStatus, loadDriveTeamAgent } from "../memory/drive-memory.js";
import { AGENT_REGISTRY, getAgentContract, selectAgentsForObjective, type LlmAgentId } from "./registry.js";
import { validateAgentOutputEnvelope, type AgentOutputEnvelope } from "./validator.js";

export interface AgentTraceStep {
  executionId: string;
  traceId: string;
  agentId: string;
  stage: string;
  status: "succeeded" | "failed";
  modelId?: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  output: string;
  envelope?: AgentOutputEnvelope;
  schemaAttempts?: number;
}

const memoryTraceLog: AgentTraceStep[] = [];

export async function invokeSingleSpecialist(params: {
  traceId: string;
  agentId: LlmAgentId;
  stage: string;
  objective: string;
  upstreamContext?: string;
  webSearch?: boolean;
  readOnly?: boolean;
  enforceEnvelope?: boolean;
}): Promise<AgentTraceStep> {
  const executionId = `exec_${params.agentId}_${crypto.randomUUID().slice(0, 8)}`;
  const start = Date.now();
  const driveAgent = await loadDriveTeamAgent(params.agentId).catch(() => ({ loadedAgents: [], agentPrompt: "" }));
  const contract = getAgentContract(params.agentId);
  const useEnvelope = Boolean(params.enforceEnvelope);

  const envelopeInstruction = useEnvelope
    ? `Kembalikan HANYA JSON valid dengan bentuk {"agentId":"${params.agentId}","executionId":"${executionId}","traceId":"${params.traceId}","status":"succeeded","summary":"...","findings":[{"id":"F1","claim":"...","evidenceClass":"VERIFIED|PARTIALLY_VERIFIED|UNVERIFIED|NOT_IMPLEMENTED|BLOCKED","evidenceRefs":["path:baris"],"severity":"P1"}],"confidence":0.8}. Setiap finding VERIFIED wajib memiliki minimal 1 evidenceRefs non-kosong.`
    : "Kembalikan output teknis ringkas, padat, objektif, dan terstruktur untuk diteruskan ke tahap orkestrasi berikutnya.";

  const systemPrompt = [
    `Kamu mengeksekusi subtask internal sebagai agen spesialis ${contract.name} (${contract.role}).`,
    envelopeInstruction,
    driveAgent.agentPrompt ? `[INSTRUKSI DRIVE ${contract.driveFile}]
${driveAgent.agentPrompt}` : ""
  ]
    .filter(Boolean)
    .join("\n\n");

  const baseUserPrompt = params.upstreamContext
    ? `Tugas: ${params.objective}

Konteks dari tahap sebelumnya:
${params.upstreamContext}`
    : `Tugas: ${params.objective}`;

  const allowWebSearch =
    params.webSearch !== undefined ? params.webSearch : contract.authorizedTools.includes("web_search_grounding");

  const maxSchemaAttempts = useEnvelope && contract.execution.retryOn.includes("schema_violation") ? 2 : 1;
  let totalIn = 0;
  let totalOut = 0;
  let lastModelId: string | undefined;
  let finalStatus: "succeeded" | "failed" = "failed";
  let finalOutput = "";
  let validEnvelope: AgentOutputEnvelope | undefined;
  let schemaAttempts = 0;
  let retryFeedback = "";

  for (let attempt = 1; attempt <= maxSchemaAttempts; attempt++) {
    schemaAttempts = attempt;
    const userPrompt = retryFeedback
      ? `${baseUserPrompt}

[PERBAIKAN SKEMA WAJIB]: Percobaan sebelumnya ditolak (${retryFeedback}). Kembalikan hanya JSON valid sesuai skema.`
      : baseUserPrompt;

    let res: Awaited<ReturnType<typeof callGeminiWithGuards>>;
    try {
      res = await callGeminiWithGuards({
        purpose: "specialist",
        systemPrompt,
        userPrompt,
        traceId: params.traceId,
        webSearch: allowWebSearch,
        precisionMode: true,
        timeoutMs: contract.execution.timeoutMs,
        maxOutputTokens: contract.model.maxOutputTokens
      });
    } catch (err: any) {
      res = { ok: false, errorCode: "PROVIDER_NETWORK_ERROR", errorMessage: err?.message || "Kesalahan tak terduga." };
    }

    if (!res.ok) {
      finalStatus = "failed";
      finalOutput = `ERROR: ${res.errorMessage}`;
      break;
    }

    lastModelId = res.modelId;
    totalIn += res.inputTokens;
    totalOut += res.outputTokens;

    if (!useEnvelope) {
      finalStatus = "succeeded";
      finalOutput = res.content;
      break;
    }

    const check = validateAgentOutputEnvelope(res.content, {
      agentId: params.agentId,
      executionId,
      traceId: params.traceId
    });
    if (check.ok) {
      finalStatus = "succeeded";
      validEnvelope = check.envelope;
      finalOutput = check.envelope.summary;
      break;
    }

    retryFeedback = `${check.code}: ${check.reason}`;
    finalStatus = "failed";
    finalOutput = `ERROR: ${retryFeedback}`;
  }

  const step: AgentTraceStep = {
    executionId,
    traceId: params.traceId,
    agentId: params.agentId,
    stage: params.stage,
    status: finalStatus,
    modelId: lastModelId,
    inputTokens: totalIn,
    outputTokens: totalOut,
    latencyMs: Date.now() - start,
    output: finalOutput,
    ...(validEnvelope ? { envelope: validEnvelope } : {}),
    ...(useEnvelope ? { schemaAttempts } : {})
  };

  memoryTraceLog.unshift(step);
  if (memoryTraceLog.length > 50) memoryTraceLog.pop();

  if (!params.readOnly && process.env.DATABASE_URL) {
    await recordAgentExecution({
      id: step.executionId,
      traceId: step.traceId,
      agentId: step.agentId,
      stage: step.stage,
      status: step.status,
      modelId: step.modelId,
      inputTokens: step.inputTokens,
      outputTokens: step.outputTokens,
      latencyMs: step.latencyMs,
      summary: step.output.slice(0, 280)
    }).catch(() => {});
  }
  return step;
}

export interface OrchestrationResult {
  ok: boolean;
  degraded: boolean;
  traceId: string;
  steps: AgentTraceStep[];
  skipped: string[];
  selectedAgents?: LlmAgentId[];
  finalOutput: string;
}

const failureNote = (step: AgentTraceStep) => `[${step.agentId} GAGAL: ${step.output.replace(/^ERROR:\s*/, "")}]`;

/**
 * Computes execution waves from contract.runsAfter (topological ordering).
 * Guarantees dependencies like Ray running AFTER Ayling.
 */
export function buildExecutionWaves(selectedAgents: LlmAgentId[]): LlmAgentId[][] {
  const selectedSet = new Set<string>(selectedAgents);
  const completed = new Set<string>();
  const remaining = [...selectedAgents];
  const waves: LlmAgentId[][] = [];

  while (remaining.length > 0) {
    const ready = remaining.filter((id) => {
      const deps = getAgentContract(id).runsAfter.filter((d) => selectedSet.has(d));
      return deps.every((d) => completed.has(d));
    });
    const wave = ready.length > 0 ? ready : [remaining[0]];
    waves.push(wave);
    for (const id of wave) {
      completed.add(id);
      const idx = remaining.indexOf(id);
      if (idx >= 0) remaining.splice(idx, 1);
    }
  }
  return waves;
}

/**
 * Contract-driven orchestration (S2 + S3):
 * - Selects up to maxAgents (default 3) via capabilities (supports Nia & Akari).
 * - Orders execution by contract.runsAfter (Ray runs AFTER Ayling to challenge the plan).
 * - Honors contract.onError (fail_step halts downstream; degrade_with_note passes explicit note; skip_step continues).
 * - Enforces output envelope validation + 1 retry on agents with contract.validateEnvelope (Kei).
 */
export async function runContractOrchestration(params: {
  objective: string;
  selectedAgents?: LlmAgentId[];
  maxAgents?: number;
  readOnly?: boolean;
  traceId?: string;
}): Promise<OrchestrationResult> {
  const traceId = params.traceId?.trim() || `trace_${crypto.randomUUID().slice(0, 10)}`;
  const selectedAgents =
    params.selectedAgents && params.selectedAgents.length > 0
      ? params.selectedAgents.slice(0, params.maxAgents ?? 3)
      : selectAgentsForObjective(params.objective, params.maxAgents ?? 3);

  const waves = buildExecutionWaves(selectedAgents);
  const completedSteps: AgentTraceStep[] = [];
  const skipped: string[] = [];

  for (let w = 0; w < waves.length; w++) {
    const wave = waves[w];
    const upstreamContext = completedSteps
      .map((s) => (s.status === "succeeded" ? `[${s.agentId} (${s.executionId})]:
${s.output}` : failureNote(s)))
      .join("\n\n");

    const waveResults = await Promise.all(
      wave.map((agentId) => {
        const contract = getAgentContract(agentId);
        return invokeSingleSpecialist({
          traceId,
          agentId,
          stage: `wave_${w + 1}_${agentId}`,
          objective: params.objective,
          upstreamContext: upstreamContext || undefined,
          readOnly: params.readOnly,
          enforceEnvelope: Boolean(contract.validateEnvelope)
        });
      })
    );

    completedSteps.push(...waveResults);

    const fatalFailure = waveResults.find((s) => s.status === "failed" && getAgentContract(s.agentId as LlmAgentId).onError === "fail_step");
    const allWaveFailed = waveResults.every((s) => s.status === "failed");

    if ((fatalFailure || allWaveFailed) && w < waves.length - 1) {
      for (let rest = w + 1; rest < waves.length; rest++) {
        skipped.push(...waves[rest]);
      }
      const trigger = fatalFailure || waveResults[0];
      return {
        ok: false,
        degraded: true,
        traceId,
        steps: completedSteps,
        skipped,
        selectedAgents,
        finalOutput: `Orkestrasi dihentikan: tahap ${trigger.agentId} gagal. ${failureNote(trigger)}`
      };
    }
  }

  const lastSucceeded = [...completedSteps].reverse().find((s) => s.status === "succeeded");
  const ok = Boolean(lastSucceeded);
  const degraded = !ok || completedSteps.some((s) => s.status === "failed");
  const finalOutput = ok
    ? completedSteps
        .filter((s) => s.status === "succeeded")
        .map((s) => `### ${getAgentContract(s.agentId as LlmAgentId).name}
${s.output}`)
        .join("\n\n")
    : `Orkestrasi gagal: semua agen gagal. ${failureNote(completedSteps[0])}`;

  return {
    ok,
    degraded,
    traceId,
    steps: completedSteps,
    skipped,
    selectedAgents,
    finalOutput
  };
}

/**
 * Legacy 5-agent pipeline preserved for S1 backward compatibility.
 */
export async function runMultiAgentOrchestration(params: {
  objective: string;
  readOnly?: boolean;
  traceId?: string;
}): Promise<OrchestrationResult> {
  const traceId = params.traceId?.trim() || `trace_${crypto.randomUUID().slice(0, 10)}`;

  // Stage 1: Parallel specialist execution
  const [ariaStep, rayStep, keiStep] = await Promise.all([
    invokeSingleSpecialist({
      traceId,
      agentId: "aria",
      stage: "1_parallel_research",
      objective: params.objective,
      webSearch: true,
      readOnly: params.readOnly
    }),
    invokeSingleSpecialist({
      traceId,
      agentId: "ray",
      stage: "1_parallel_strategy",
      objective: params.objective,
      readOnly: params.readOnly
    }),
    invokeSingleSpecialist({
      traceId,
      agentId: "kei",
      stage: "1_parallel_security_qa",
      objective: params.objective,
      readOnly: params.readOnly
    })
  ]);
  const stage1 = [ariaStep, rayStep, keiStep];

  if (stage1.every((s) => s.status === "failed")) {
    return {
      ok: false,
      degraded: true,
      traceId,
      steps: stage1,
      skipped: ["ayling", "izumi"],
      finalOutput: `Orkestrasi dihentikan: Aria, Ray, dan Kei semuanya gagal. ${failureNote(ariaStep)}`
    };
  }

  const stage1Context = stage1
    .map((s) => (s.status === "succeeded" ? `[${s.agentId} (${s.executionId})]:
${s.output}` : failureNote(s)))
    .join("\n\n");

  // Stage 2: Sequential synthesis by Ayling
  const aylingStep = await invokeSingleSpecialist({
    traceId,
    agentId: "ayling",
    stage: "2_sequential_planning",
    objective: params.objective,
    upstreamContext: stage1Context,
    readOnly: params.readOnly
  });

  if (aylingStep.status === "failed") {
    return {
      ok: false,
      degraded: true,
      traceId,
      steps: [...stage1, aylingStep],
      skipped: ["izumi"],
      finalOutput: `Orkestrasi dihentikan: sintesis Ayling gagal. ${failureNote(aylingStep)}`
    };
  }

  // Stage 3: Sequential final structuring by Izumi
  const izumiStep = await invokeSingleSpecialist({
    traceId,
    agentId: "izumi",
    stage: "3_sequential_documentation",
    objective: "Susun hasil sintesis Ayling, Aria, Ray, dan Kei menjadi dokumen perencanaan proyek yang rapi, jelas, dan ringkas.",
    upstreamContext: `[Ayling (${aylingStep.executionId})]:
${aylingStep.output}

${stage1Context}`,
    readOnly: params.readOnly
  });

  const steps = [...stage1, aylingStep, izumiStep];
  const ok = izumiStep.status === "succeeded";
  return {
    ok,
    degraded: !ok || steps.some((s) => s.status === "failed"),
    traceId,
    steps,
    skipped: [],
    finalOutput: ok ? izumiStep.output : `Orkestrasi selesai sebagian: dokumentasi Izumi gagal. ${failureNote(izumiStep)}`
  };
}

/**
 * Read-Only Runtime Audit Evidence Snapshot (ZERO DB/Drive writes).
 */
export async function buildReadOnlyAuditSnapshot() {
  const [dbOk, driveStatus, recentDbTraces] = await Promise.all([
    process.env.DATABASE_URL ? pingDatabase().catch(() => false) : Promise.resolve(false),
    getDriveMemoryStatus().catch(() => ({ configured: false, status: "error", files: [] })),
    process.env.DATABASE_URL ? listRecentAgentExecutions(15).catch(() => []) : Promise.resolve([])
  ]);

  const githubConfigured = Boolean(
    (process.env.GITHUB_TOKEN || "").trim() &&
      (process.env.GITHUB_OWNER || "").trim() &&
      (process.env.GITHUB_REPO || "").trim()
  );

  return {
    auditedAt: new Date().toISOString(),
    runtime: "Vercel Serverless (Hono TypeScript)",
    sourceFiles: {
      registry: "src/agents/registry.ts",
      orchestrator: "src/agents/orchestrator.ts",
      validator: "src/agents/validator.ts",
      routerAndLlm: "src/llm/router.ts",
      modelConfig: "src/llm/model-config.ts",
      diagnosticsProbes: "src/diagnostics/probes.ts",
      driveMemoryAndAgents: "src/memory/drive-memory.ts",
      codiDispatch: "src/codi/github-dispatch.ts",
      codiWorkflow: ".github/workflows/codi-worker.yml",
      codiRunner: "scripts/codi-runner.mjs",
      dbSchema: "db/schema.sql",
      apiEntrypoint: "src/app.ts"
    },
    databaseTables: [
      "conversations",
      "messages",
      "tasks",
      "approvals",
      "llm_usage",
      "provider_keys",
      "app_settings",
      "agent_executions"
    ],
    neonDbConnected: dbOk,
    driveMemoryStatus: driveStatus,
    githubActionsCodiConfigured: githubConfigured,
    registeredAgents: AGENT_REGISTRY,
    declaredCapabilities: {
      intentBasedRouting: "partial (regex + capability keyword selector in registry.ts)",
      dynamicAgentSelection: "implemented (selectAgentsForObjective max 3 agents; Nia and Akari selectable; Codi via explicit command)",
      contextPassingBetweenAgents: "partial (upstream text concatenation; Kei output validated via JSON envelope)",
      structuredTaskDelegation: "partial (Codi via workflow_dispatch; contract fields read by orchestrator)",
      sequentialExecution: "implemented (topological waves via contract.runsAfter; Ray runs after Ayling)",
      parallelExecution: "implemented (Promise.all per wave)",
      resultAggregation: "partial (Kei envelope validated with 1 retry; VERIFIED requires evidenceRefs)",
      agentToAgentDirectMessaging: "not_implemented (hub-and-spoke via orchestrator only)",
      workflowStatePersistence: "partial (tasks table is Codi-only; agent_executions is append-only log)",
      errorHandlingAndRetry: "partial (bounded retry in model gateway + 1 schema retry for Kei)",
      agentExecutionTracing: "implemented (end-to-end traceId across /chat, llm_usage.request_id, agent_executions.trace_id)",
      humanApprovalIntegration: "partial (atomic decision + digest check; manual PR merge per D1=B)",
      toolPermissionEnforcement: "not_implemented (S4 invokeTool not yet implemented)"
    },
    recentMemoryTraces: memoryTraceLog.slice(0, 10).map((t) => ({
      executionId: t.executionId,
      traceId: t.traceId,
      agentId: t.agentId,
      stage: t.stage,
      status: t.status,
      modelId: t.modelId,
      latencyMs: t.latencyMs
    })),
    recentDbTraces
  };
}
