import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.SESSION_SECRET = "super-secret-session-token-123456";
process.env.OWNER_PASSWORD = "test-owner-password";
process.env.GEMINI_API_KEY = "AIzaSyFAKEFAKEFAKEFAKE123456";
process.env.LLM_RETRY_BASE_MS = "1";
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

const { default: app } = await import("../src/app.js");
const { callGeminiWithGuards } = await import("../src/llm/router.js");
const { runMultiAgentOrchestration } = await import("../src/agents/orchestrator.js");
const { takeTail, truncateMemoryContent, MAX_MEMORY_CHARS } = await import("../src/memory/drive-memory.js");
const { clearAllLoginFailuresForTests } = await import("../src/security/rate-limit.js");

const realFetch = globalThis.fetch;
const geminiOk = (text = "ok output") =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200 });
const req = (method: string, path: string, init: RequestInit = {}) =>
  app.fetch(new Request("http://localhost:3000" + path, { method, ...init }));
const jsonPost = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  req("POST", path, { headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

async function loginCookie(ip = "10.0.0.250"): Promise<string> {
  const r = await jsonPost("/api/v1/auth/login", { password: "test-owner-password" }, { "x-forwarded-for": ip });
  assert.equal(r.status, 200);
  return (r.headers.get("set-cookie") || "").match(/luna_session=[^;]+/)?.[0] || "";
}

test("auth gate: /agents/status and substring-matched paths now require a session (regression: were public)", async () => {
  for (const [method, path] of [
    ["GET", "/api/v1/agents/status"],
    ["GET", "/api/v1/conversations/auth/messages"],
    ["DELETE", "/api/v1/conversations/health"],
    ["DELETE", "/api/v1/conversations/x"],
    ["GET", "/api/v1/diagnostics"],
    ["POST", "/api/v1/approvals/auth/decide"]
  ] as const) {
    const r = await req(method, path);
    assert.equal(r.status, 401, `${method} ${path} must be 401 without a session`);
  }
  // exact public allowlist still reachable
  assert.equal((await req("GET", "/api/v1/health")).status, 200);
  assert.equal((await req("GET", "/api/v1/auth/me")).status, 200);
  assert.equal((await jsonPost("/api/v1/webhooks/codi", {})).status, 401); // reachable, rejected by HMAC
  // authenticated owner can still use the formerly-public route
  const cookie = await loginCookie();
  assert.equal((await req("GET", "/api/v1/agents/status", { headers: { Cookie: cookie } })).status, 200);
});

test("login rate limit: locks after N failures with 429 + Retry-After, success resets the counter", async () => {
  process.env.LOGIN_MAX_FAILURES = "3";
  clearAllLoginFailuresForTests();
  try {
    const ip = { "x-forwarded-for": "203.0.113.7" };
    for (let i = 0; i < 3; i++) assert.equal((await jsonPost("/api/v1/auth/login", { password: "nope" + i }, ip)).status, 401);
    const locked = await jsonPost("/api/v1/auth/login", { password: "nope" }, ip);
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get("retry-after")) >= 1);
    // even the CORRECT password is refused while locked
    assert.equal((await jsonPost("/api/v1/auth/login", { password: "test-owner-password" }, ip)).status, 429);
    // a different client is unaffected
    assert.equal((await jsonPost("/api/v1/auth/login", { password: "test-owner-password" }, { "x-forwarded-for": "203.0.113.8" })).status, 200);

    clearAllLoginFailuresForTests();
    const ip2 = { "x-forwarded-for": "203.0.113.9" };
    await jsonPost("/api/v1/auth/login", { password: "a" }, ip2);
    await jsonPost("/api/v1/auth/login", { password: "b" }, ip2);
    assert.equal((await jsonPost("/api/v1/auth/login", { password: "test-owner-password" }, ip2)).status, 200);
    for (let i = 0; i < 2; i++) assert.equal((await jsonPost("/api/v1/auth/login", { password: "x" }, ip2)).status, 401); // counter was reset
  } finally {
    delete process.env.LOGIN_MAX_FAILURES;
    clearAllLoginFailuresForTests();
  }
});

test("model gateway: bounded retry on 503, key in header (never in URL), non-retryable codes are not retried", async () => {
  let calls = 0;
  let seenUrl = "";
  let seenKeyHeader = "";
  try {
    globalThis.fetch = (async (url: any, init: any) => {
      calls++;
      seenUrl = String(url);
      seenKeyHeader = init?.headers?.["x-goog-api-key"] || "";
      return calls === 1 ? new Response("overloaded", { status: 503 }) : geminiOk();
    }) as any;
    const recovered: any = await callGeminiWithGuards({ purpose: "specialist", systemPrompt: "s", userPrompt: "u" });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.attempts, 2);
    assert.equal(seenKeyHeader, process.env.GEMINI_API_KEY);
    assert.ok(!seenUrl.includes("key="), "API key must not appear in the URL");

    calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("overloaded", { status: 503 }); }) as any;
    const down: any = await callGeminiWithGuards({ purpose: "specialist", systemPrompt: "s", userPrompt: "u" });
    assert.equal(down.ok, false);
    assert.equal(down.errorCode, "PROVIDER_UNAVAILABLE");
    assert.equal(down.upstreamStatus, 503);
    assert.equal(calls, 3, "1 attempt + 2 bounded retries, then stop");
    assert.match(down.errorMessage, /HTTP 503/);

    for (const status of [400, 404, 429]) {
      calls = 0;
      globalThis.fetch = (async () => { calls++; return new Response("x", { status }); }) as any;
      const r: any = await callGeminiWithGuards({ purpose: "specialist", systemPrompt: "s", userPrompt: "u" });
      assert.equal(r.ok, false);
      assert.equal(calls, 1, `HTTP ${status} must not be retried`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("model gateway: timeouts and empty/blocked answers come back as {ok:false}, never as a throw or a fake success", async () => {
  try {
    globalThis.fetch = (async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }) as any;
    const t: any = await callGeminiWithGuards({ purpose: "specialist", systemPrompt: "s", userPrompt: "u" });
    assert.equal(t.ok, false);
    assert.equal(t.errorCode, "PROVIDER_TIMEOUT");

    globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as any;
    const n: any = await callGeminiWithGuards({ purpose: "specialist", systemPrompt: "s", userPrompt: "u" });
    assert.equal(n.errorCode, "PROVIDER_NETWORK_ERROR");

    globalThis.fetch = (async () => new Response(JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }), { status: 200 })) as any;
    const e: any = await callGeminiWithGuards({ purpose: "specialist", systemPrompt: "s", userPrompt: "u" });
    assert.equal(e.ok, false);
    assert.equal(e.errorCode, "EMPTY_RESPONSE");
    assert.match(e.errorMessage, /SAFETY/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("orchestrator: all stage-1 agents failing halts the pipeline (no wasted Ayling/Izumi calls) and reports ok=false", async () => {
  let calls = 0;
  try {
    globalThis.fetch = (async () => { calls++; return new Response("overloaded", { status: 503 }); }) as any;
    const r = await runMultiAgentOrchestration({ objective: "audit", readOnly: true });
    assert.equal(r.ok, false);
    assert.equal(r.degraded, true);
    assert.deepEqual(r.skipped, ["ayling", "izumi"]);
    assert.equal(r.steps.length, 3);
    assert.equal(calls, 9, "3 agents x (1 attempt + 2 retries); nothing spent on skipped stages");
    assert.match(r.finalOutput, /dihentikan/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("orchestrator: one agent timing out no longer rejects the whole run; failure is passed explicitly downstream", async () => {
  let aylingBody = "";
  try {
    globalThis.fetch = (async (_url: any, init: any) => {
      const body = String(init?.body || "");
      if (body.includes("agen spesialis Aria")) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      if (body.includes("agen spesialis Ayling")) aylingBody = body;
      return geminiOk("agent output");
    }) as any;
    const r = await runMultiAgentOrchestration({ objective: "audit", readOnly: true });
    assert.equal(r.ok, true);
    assert.equal(r.degraded, true);
    assert.equal(r.steps.find((s) => s.agentId === "aria")?.status, "failed");
    assert.equal(r.steps.find((s) => s.agentId === "izumi")?.status, "succeeded");
    assert.match(aylingBody, /aria GAGAL/, "Ayling must be told Aria failed instead of silently seeing 'ERROR:' text as research");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("memory: over-budget append-only log keeps the NEWEST entries (regression: newest were truncated away)", () => {
  const log = Array.from({ length: 60 }, (_, i) => `- [2026-11-01] [lesson] entry-${String(i + 1).padStart(3, "0")} ${"x".repeat(40)}`).join("\n");
  const index = "I".repeat(900);
  const out = truncateMemoryContent([
    { name: "INDEX.md", content: index },
    { name: "LEARNING_LOG.md", content: log, keep: "tail" }
  ]);
  assert.ok(out.length <= MAX_MEMORY_CHARS);
  assert.ok(out.includes("entry-060"), "newest entry must be loaded");
  assert.ok(!out.includes("entry-001"), "oldest entry is the one that gets dropped");
  // default behaviour for non-log files is unchanged (head kept)
  const head = truncateMemoryContent([{ name: "ACTIVE_PROJECTS.md", content: log }]);
  assert.ok(head.includes("entry-001") && !head.includes("entry-060"));
  assert.equal(takeTail("short", 100), "short");
});

test("production errors do not leak exception text to the client", async () => {
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    const cookie = await loginCookie("10.0.0.251");
    const r = await jsonPost("/api/v1/approvals/apr_x/decide", { decision: "approved" }, { Cookie: cookie }); // no DB -> getSql throws
    assert.equal(r.status, 500);
    const j: any = await r.json();
    assert.doesNotMatch(JSON.stringify(j), /DATABASE_URL|Neon/i);
    assert.match(j.errorId, /^err_/);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test("HMAC webhook helper still rejects malformed signatures (sanity for the replay-safe path)", async () => {
  const body = JSON.stringify({ taskId: "t1", status: "failed" });
  process.env.CODI_WEBHOOK_SECRET = "whsec_test_secret_value_1234567890";
  try {
    const good = crypto.createHmac("sha256", process.env.CODI_WEBHOOK_SECRET).update(body).digest("hex");
    const bad = await req("POST", "/api/v1/webhooks/codi", { body, headers: { "x-codi-signature": "zz" } });
    assert.equal(bad.status, 401);
    // valid signature but no DB configured -> must fail closed (500 generic), not 200
    const r = await req("POST", "/api/v1/webhooks/codi", { body, headers: { "x-codi-signature": good } });
    assert.notEqual(r.status, 200);
  } finally {
    delete process.env.CODI_WEBHOOK_SECRET;
  }
});
