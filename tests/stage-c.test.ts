import test from "node:test";
import assert from "node:assert/strict";

process.env.SESSION_SECRET = "stage-c-session-secret-1234567890";
process.env.OWNER_PASSWORD = "stage-c-owner-password";
process.env.GEMINI_API_KEY = "AIzaSyStageCFakeKey1234567890";
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

const { default: app } = await import("../src/app.js");

const req = (method: string, path: string, init: RequestInit = {}) =>
  app.fetch(new Request("http://localhost:3000" + path, { method, ...init }));

async function loginCookie(ip = "198.51.100.80"): Promise<string> {
  const r = await req("POST", "/api/v1/auth/login", {
    headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({ password: "stage-c-owner-password" })
  });
  assert.equal(r.status, 200);
  return (r.headers.get("set-cookie") || "").match(/luna_session=[^;]+/)?.[0] || "";
}

test("C1: baseline security headers are present without CSP and HSTS is prod-only", async () => {
  const prevVercel = process.env.VERCEL;
  const prevNodeEnv = process.env.NODE_ENV;
  delete process.env.VERCEL;
  delete process.env.NODE_ENV;
  try {
    const uiRes = await req("GET", "/");
    assert.equal(uiRes.status, 200);
    assert.equal(uiRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(uiRes.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.equal(uiRes.headers.get("x-frame-options"), "DENY");
    assert.equal(uiRes.headers.get("content-security-policy"), null);
    assert.equal(uiRes.headers.get("strict-transport-security"), null);
    const html = await uiRes.text();
    assert.ok(html.includes("Mode Suara") && html.includes("Kontrol Luna"));

    process.env.VERCEL = "1";
    const prodRes = await req("GET", "/api/v1/health");
    assert.equal(prodRes.status, 200);
    assert.equal(prodRes.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

test("C2: /api/v1/diagnostics live probes handle success, 404, timeout, 60s cache, and leak no secrets", async () => {
  const { __clearDiagnosticsProbeCacheForTests } = await import("../src/diagnostics/probes.js");
  const realFetch = globalThis.fetch;
  const cookie = await loginCookie("198.51.100.81");
  process.env.GITHUB_TOKEN = "ghp_super_secret_token_9999";
  process.env.GITHUB_OWNER = "Liezira";
  process.env.GITHUB_REPO = "luna-ai-assistance-voice";
  __clearDiagnosticsProbeCacheForTests();

  try {
    // 1. Success path + 60s cache
    let calls = 0;
    globalThis.fetch = (async (url: any) => {
      calls++;
      const s = String(url);
      if (s.includes("/models/") || s.includes("/actions/workflows/")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as any;

    const r1 = await req("GET", "/api/v1/diagnostics", { headers: { Cookie: cookie } });
    assert.equal(r1.status, 200);
    const j1: any = await r1.json();
    assert.equal(j1.apiKey.ready, true);
    assert.equal(j1.githubCodi.ready, true);
    assert.ok(j1.apiKey.verifiedBy && j1.githubCodi.verifiedBy && j1.driveMemory.verifiedBy);
    assert.equal(j1.probeMeta.cached, false);
    const raw1 = JSON.stringify(j1);
    assert.ok(!raw1.includes("AIzaSyStageCFakeKey1234567890"));
    assert.ok(!raw1.includes("ghp_super_secret_token_9999"));
    const firstCalls = calls;

    const r2 = await req("GET", "/api/v1/diagnostics", { headers: { Cookie: cookie } });
    const j2: any = await r2.json();
    assert.equal(j2.probeMeta.cached, true);
    assert.equal(calls, firstCalls, "60s cache must prevent duplicate live probes");

    // 2. 404 path -> ready=false
    __clearDiagnosticsProbeCacheForTests();
    globalThis.fetch = (async () => new Response("not found", { status: 404 })) as any;
    const r404 = await req("GET", "/api/v1/diagnostics", { headers: { Cookie: cookie } });
    const j404: any = await r404.json();
    assert.equal(j404.apiKey.ready, false);
    assert.equal(j404.apiKey.status, "error");
    assert.equal(j404.githubCodi.ready, false);
    assert.equal(j404.githubCodi.httpStatus, 404);

    // 3. Timeout path -> ready=false
    __clearDiagnosticsProbeCacheForTests();
    globalThis.fetch = (async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }) as any;
    const rTimeout = await req("GET", "/api/v1/diagnostics", { headers: { Cookie: cookie } });
    const jTimeout: any = await rTimeout.json();
    assert.equal(jTimeout.apiKey.ready, false);
    assert.equal(jTimeout.apiKey.fast.error, "timeout");
    assert.equal(jTimeout.githubCodi.ready, false);
    assert.equal(jTimeout.githubCodi.error, "timeout");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_OWNER;
    delete process.env.GITHUB_REPO;
    __clearDiagnosticsProbeCacheForTests();
  }
});

test("C3: changing model env vars propagates to router, TTS, and diagnostics", async () => {
  const { getModelPlacementInfo } = await import("../src/llm/router.js");
  const { getVoiceConfigState } = await import("../src/voice/gemini-tts.js");
  const { __clearDiagnosticsProbeCacheForTests } = await import("../src/diagnostics/probes.js");
  const prevFast = process.env.GEMINI_MODEL_FAST;
  const prevStrong = process.env.GEMINI_MODEL_STRONG;
  const prevTts = process.env.GEMINI_TTS_MODEL;
  const realFetch = globalThis.fetch;

  process.env.GEMINI_MODEL_FAST = "gemini-custom-fast";
  process.env.GEMINI_MODEL_STRONG = "gemini-custom-strong";
  process.env.GEMINI_TTS_MODEL = "gemini-custom-tts";
  __clearDiagnosticsProbeCacheForTests();
  try {
    const info = getModelPlacementInfo();
    assert.equal(info.fastModel, "gemini-custom-fast");
    assert.equal(info.strongModel, "gemini-custom-strong");
    assert.equal(info.ttsModel, "gemini-custom-tts");

    const voice = await getVoiceConfigState();
    assert.equal(voice.ttsModel, "gemini-custom-tts");

    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as any;
    const cookie = await loginCookie("198.51.100.82");
    const diagRes = await req("GET", "/api/v1/diagnostics", { headers: { Cookie: cookie } });
    const diag: any = await diagRes.json();
    assert.equal(diag.models.fastModel, "gemini-custom-fast");
    assert.equal(diag.models.strongModel, "gemini-custom-strong");
    assert.equal(diag.models.ttsModel, "gemini-custom-tts");
  } finally {
    globalThis.fetch = realFetch;
    if (prevFast === undefined) delete process.env.GEMINI_MODEL_FAST;
    else process.env.GEMINI_MODEL_FAST = prevFast;
    if (prevStrong === undefined) delete process.env.GEMINI_MODEL_STRONG;
    else process.env.GEMINI_MODEL_STRONG = prevStrong;
    if (prevTts === undefined) delete process.env.GEMINI_TTS_MODEL;
    else process.env.GEMINI_TTS_MODEL = prevTts;
    __clearDiagnosticsProbeCacheForTests();
  }
});

test("C5: /chat, /voice/speak, and /voice/custom return 413 above configured limits and pass below", async () => {
  const prevChatMax = process.env.CHAT_MAX_TEXT_CHARS;
  const prevTtsMax = process.env.TTS_MAX_TEXT_CHARS;
  const prevVoicePromptMax = process.env.VOICE_CUSTOM_MAX_PROMPT_CHARS;
  const realFetch = globalThis.fetch;

  process.env.CHAT_MAX_TEXT_CHARS = "300";
  process.env.TTS_MAX_TEXT_CHARS = "120";
  process.env.VOICE_CUSTOM_MAX_PROMPT_CHARS = "60";

  try {
    const cookie = await loginCookie("198.51.100.83");
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "ok" }] } }],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 }
        }),
        { status: 200 }
      )) as any;

    const overChat = await req("POST", "/api/v1/chat", {
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ text: "a".repeat(301) })
    });
    assert.equal(overChat.status, 413);

    const okChat = await req("POST", "/api/v1/chat", {
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ text: "a".repeat(250) })
    });
    assert.equal(okChat.status, 200);

    const overTts = await req("POST", "/api/v1/voice/speak", {
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ text: "b".repeat(121) })
    });
    assert.equal(overTts.status, 413);

    const overVoiceCustom = await req("POST", "/api/v1/voice/custom", {
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ mode: "design", designPrompt: "c".repeat(61) })
    });
    assert.equal(overVoiceCustom.status, 413);
  } finally {
    globalThis.fetch = realFetch;
    if (prevChatMax === undefined) delete process.env.CHAT_MAX_TEXT_CHARS;
    else process.env.CHAT_MAX_TEXT_CHARS = prevChatMax;
    if (prevTtsMax === undefined) delete process.env.TTS_MAX_TEXT_CHARS;
    else process.env.TTS_MAX_TEXT_CHARS = prevTtsMax;
    if (prevVoicePromptMax === undefined) delete process.env.VOICE_CUSTOM_MAX_PROMPT_CHARS;
    else process.env.VOICE_CUSTOM_MAX_PROMPT_CHARS = prevVoicePromptMax;
  }
});
