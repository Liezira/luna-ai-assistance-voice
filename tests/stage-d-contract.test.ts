import test from "node:test";
import assert from "node:assert/strict";

process.env.GEMINI_API_KEY = "AIzaSyStageDFakeKey1234567890";
process.env.LLM_RETRY_BASE_MS = "1";
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

const { AGENT_REGISTRY, getAgentContract, selectAgentsForObjective } = await import("../src/agents/registry.js");
const { buildExecutionWaves, invokeSingleSpecialist, runContractOrchestration, runMultiAgentOrchestration } = await import("../src/agents/orchestrator.js");
const { validateAgentOutputEnvelope } = await import("../src/agents/validator.js");

const realFetch = globalThis.fetch;
const geminiOk = (text: string) =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10 }
    }),
    { status: 200 }
  );

test("S1: all 8 agents define contract fields and legacy pipeline keeps backward-compatible output", async () => {
  assert.equal(AGENT_REGISTRY.length, 8);
  for (const a of AGENT_REGISTRY) {
    assert.ok(a.version && a.mission && a.capabilities.length > 0);
    assert.ok(a.execution.timeoutMs > 0);
    assert.ok(["fail_step", "skip_step", "degrade_with_note"].includes(a.onError));
  }
  assert.deepEqual(getAgentContract("ray").runsAfter, ["ayling"]);

  try {
    globalThis.fetch = (async () => geminiOk("legacy output")) as any;
    const legacy = await runMultiAgentOrchestration({ objective: "rencana proyek", readOnly: true });
    assert.equal(legacy.ok, true);
    assert.equal(legacy.steps.length, 5);
    assert.equal(legacy.finalOutput, "legacy output");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("S2: capability selector picks max 3 agents (including Nia for UI/UX and Akari for business value) and Ray runs AFTER Ayling", async () => {
  const uiPick = selectAgentsForObjective("Tolong evaluasi desain UI/UX dan layout dashboard Luna", 3);
  assert.ok(uiPick.includes("nia"), `Expected nia in ${uiPick}`);
  assert.ok(uiPick.length <= 3);

  const bizPick = selectAgentsForObjective("Evaluasi nilai fitur, pricing, dan monetisasi MVP untuk solo founder", 3);
  assert.ok(bizPick.includes("akari"), `Expected akari in ${bizPick}`);
  assert.ok(bizPick.length <= 3);

  const waves = buildExecutionWaves(["ray", "ayling", "aria"]);
  const flatOrder = waves.flat();
  assert.ok(flatOrder.indexOf("ayling") < flatOrder.indexOf("ray"), `Ray must run after Ayling: ${JSON.stringify(waves)}`);

  const executionOrder: string[] = [];
  let rayReceivedAylingPlan = false;
  try {
    globalThis.fetch = (async (_url: any, init: any) => {
      const body = String(init?.body || "");
      if (body.includes("agen spesialis Ayling")) {
        executionOrder.push("ayling");
        return geminiOk("RENCANA_AYLING_ALPHA");
      }
      if (body.includes("agen spesialis Ray")) {
        executionOrder.push("ray");
        rayReceivedAylingPlan = body.includes("RENCANA_AYLING_ALPHA");
        return geminiOk("Tantangan strategis dari Ray");
      }
      return geminiOk("output umum");
    }) as any;

    const r = await runContractOrchestration({
      objective: "Susun arsitektur lalu tantang keputusan",
      selectedAgents: ["ray", "ayling"],
      readOnly: true
    });
    assert.equal(r.ok, true);
    assert.deepEqual(executionOrder, ["ayling", "ray"]);
    assert.equal(rayReceivedAylingPlan, true, "Ray must receive Ayling's plan in upstreamContext");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("S3: Kei output envelope validator enforces VERIFIED evidenceRefs and performs 1 retry before failing", async () => {
  const badVerified = validateAgentOutputEnvelope(
    JSON.stringify({
      status: "succeeded",
      summary: "Ringkasan",
      findings: [{ id: "F1", claim: "Auth aman", evidenceClass: "VERIFIED", evidenceRefs: [] }],
      confidence: 0.9
    }),
    { agentId: "kei", executionId: "e1", traceId: "t1" }
  );
  assert.equal(badVerified.ok, false);
  if (!badVerified.ok) assert.equal(badVerified.code, "VERIFIED_MISSING_EVIDENCE");

  // 1) First attempt invalid JSON, second attempt valid -> succeeded with schemaAttempts=2
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) return geminiOk("bukan json sama sekali");
      return geminiOk(
        JSON.stringify({
          status: "succeeded",
          summary: "Cek keamanan selesai",
          findings: [{ id: "F1", claim: "Header nosniff aktif", evidenceClass: "VERIFIED", evidenceRefs: ["src/app.ts:46"] }],
          confidence: 0.85
        })
      );
    }) as any;

    const recovered = await invokeSingleSpecialist({
      traceId: "trace_s3_ok",
      agentId: "kei",
      stage: "s3_kei",
      objective: "Cek keamanan",
      readOnly: true,
      enforceEnvelope: true
    });
    assert.equal(recovered.status, "succeeded");
    assert.equal(recovered.schemaAttempts, 2);
    assert.equal(recovered.envelope?.findings.length, 1);

    // 2) VERIFIED without evidenceRefs on both attempts -> failed after 1 retry (2 calls)
    calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return geminiOk(
        JSON.stringify({
          status: "succeeded",
          summary: "Klaim tanpa bukti",
          findings: [{ id: "F2", claim: "Aman", evidenceClass: "VERIFIED" }],
          confidence: 0.9
        })
      );
    }) as any;

    const rejected = await invokeSingleSpecialist({
      traceId: "trace_s3_fail",
      agentId: "kei",
      stage: "s3_kei",
      objective: "Cek keamanan",
      readOnly: true,
      enforceEnvelope: true
    });
    assert.equal(rejected.status, "failed");
    assert.equal(calls, 2, "must perform exactly 1 retry after schema violation");
    assert.match(rejected.output, /VERIFIED_MISSING_EVIDENCE/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
