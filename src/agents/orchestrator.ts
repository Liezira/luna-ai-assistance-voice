import crypto from "node:crypto";
import { listRecentAgentExecutions, pingDatabase, recordAgentExecution } from "../db/client.js";
import { callGeminiWithGuards } from "../llm/router.js";
import { getDriveMemoryStatus, loadDriveTeamAgent } from "../memory/drive-memory.js";
import { AGENT_REGISTRY } from "./registry.js";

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
}

const memoryTraceLog: AgentTraceStep[] = [];

async function invokeSingleSpecialist(params: {
  traceId: string;
  agentId: "ayling" | "nia" | "izumi" | "akari" | "kei" | "aria" | "ray";
  stage: string;
  objective: string;
  upstreamContext?: string;
  webSearch?: boolean;
  readOnly?: boolean;
}): Promise<AgentTraceStep> {
  const executionId = `exec_${params.agentId}_${crypto.randomUUID().slice(0, 8)}`;
  const start = Date.now();
  const driveAgent = await loadDriveTeamAgent(params.agentId).catch(() => ({ loadedAgents: [], agentPrompt: "" }));
  const agentMeta = AGENT_REGISTRY.find((a) => a.id === params.agentId);

  const systemPrompt = [
    `Kamu mengeksekusi subtask internal sebagai agen spesialis ${agentMeta?.name || params.agentId} (${agentMeta?.role || ""}).`,
    "Kembalikan output teknis ringkas, padat, objektif, dan terstruktur untuk diteruskan ke tahap orkestrasi berikutnya.",
    driveAgent.agentPrompt ? `[INSTRUKSI DRIVE ${agentMeta?.driveFile}]\n${driveAgent.agentPrompt}` : ""
  ]
    .filter(Boolean)
    .join("\n\n");

  const userPrompt = params.upstreamContext
    ? `Tugas: ${params.objective}\n\nKonteks dari tahap sebelumnya:\n${params.upstreamContext}`
    : `Tugas: ${params.objective}`;

  const res = await callGeminiWithGuards({
    purpose: "specialist",
    systemPrompt,
    userPrompt,
    webSearch: Boolean(params.webSearch),
    precisionMode: true,
    maxOutputTokens: 700
  });

  const step: AgentTraceStep = {
    executionId,
    traceId: params.traceId,
    agentId: params.agentId,
    stage: params.stage,
    status: res.ok ? "succeeded" : "failed",
    modelId: res.ok ? res.modelId : undefined,
    inputTokens: res.ok ? res.inputTokens : 0,
    outputTokens: res.ok ? res.outputTokens : 0,
    latencyMs: Date.now() - start,
    output: res.ok ? res.content : `ERROR: ${res.errorMessage}`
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

/**
 * Real Multi-Agent Orchestration:
 * Stage 1 (Parallel): Aria (Research) + Ray (Strategy) + Kei (Security/QA)
 * Stage 2 (Sequential): Ayling (Planning Synthesis)
 * Stage 3 (Sequential): Izumi (Final Structured Documentation)
 */
export async function runMultiAgentOrchestration(params: {
  objective: string;
  readOnly?: boolean;
}): Promise<{ traceId: string; steps: AgentTraceStep[]; finalOutput: string }> {
  const traceId = `trace_${crypto.randomUUID().slice(0, 10)}`;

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

  const stage1Context = [
    `[Aria (${ariaStep.executionId})]:\n${ariaStep.output}`,
    `[Ray (${rayStep.executionId})]:\n${rayStep.output}`,
    `[Kei (${keiStep.executionId})]:\n${keiStep.output}`
  ].join("\n\n");

  // Stage 2: Sequential synthesis by Ayling
  const aylingStep = await invokeSingleSpecialist({
    traceId,
    agentId: "ayling",
    stage: "2_sequential_planning",
    objective: params.objective,
    upstreamContext: stage1Context,
    readOnly: params.readOnly
  });

  // Stage 3: Sequential final structuring by Izumi
  const izumiStep = await invokeSingleSpecialist({
    traceId,
    agentId: "izumi",
    stage: "3_sequential_documentation",
    objective: "Susun hasil sintesis Ayling, Aria, Ray, dan Kei menjadi dokumen perencanaan proyek yang rapi, jelas, dan ringkas.",
    upstreamContext: `[Ayling (${aylingStep.executionId})]:\n${aylingStep.output}\n\n${stage1Context}`,
    readOnly: params.readOnly
  });

  const steps = [ariaStep, rayStep, keiStep, aylingStep, izumiStep];
  return { traceId, steps, finalOutput: izumiStep.output };
}

/**
 * Read-Only Runtime Audit Evidence Snapshot (ZERO DB/Drive writes).
 * Memberikan bukti teknis nyata ke Luna saat menerima prompt Technical Audit.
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
      routerAndLlm: "src/llm/router.ts",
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
    orchestrationCapabilities: {
      intentBasedRouting: "implemented (src/agents/registry.ts + src/memory/drive-memory.ts)",
      dynamicAgentSelection: "implemented (AGENT_TRIGGERS + isMultiAgentWorkflowRequest)",
      contextPassingBetweenAgents: "implemented (stage1Context -> Ayling -> Izumi in src/agents/orchestrator.ts)",
      structuredTaskDelegation: "implemented (Codi workflow_dispatch + invokeSingleSpecialist)",
      sequentialExecution: "implemented (Stage 2 Ayling -> Stage 3 Izumi)",
      parallelExecution: "implemented (Promise.all for Aria, Ray, Kei in Stage 1)",
      resultAggregation: "implemented (runMultiAgentOrchestration)",
      agentToAgentDirectMessaging: "not_implemented (hub-and-spoke via orchestrator only)",
      workflowStatePersistence: "implemented (tasks + agent_executions tables in Neon)",
      errorHandlingAndRetry: "partially_implemented (Codi workflow retry + 429 cooldown; LLM specialist fallback fails gracefully without multi-retry)",
      agentExecutionTracing: "implemented (traceId + executionId in agent_executions table & memoryTraceLog)",
      humanApprovalIntegration: "implemented (approvals table with SHA-256 payload_digest in src/app.ts)"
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
