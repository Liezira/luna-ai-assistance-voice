import test, { before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { __setSqlForTests } from "../src/db/client.js";

process.env.SESSION_SECRET = "stage-c-db-session-secret-1234567890";
process.env.OWNER_PASSWORD = "stage-c-db-owner-password";
process.env.GEMINI_API_KEY = "AIzaSyStageCDbFakeKey1234567890";
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

const { default: app } = await import("../src/app.js");

const pg = new PGlite();

before(async () => {
  await pg.exec(fs.readFileSync(path.resolve("db/schema.sql"), "utf-8"));
  __setSqlForTests(async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ""), "");
    const r = await pg.query(text, values as any[]);
    return r.rows as any[];
  });
});

async function loginCookie(ip = "198.51.100.90"): Promise<string> {
  const r = await app.fetch(
    new Request("http://localhost:3000/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ password: "stage-c-db-owner-password" })
    })
  );
  assert.equal(r.status, 200);
  return (r.headers.get("set-cookie") || "").match(/luna_session=[^;]+/)?.[0] || "";
}

test("C4: one /chat request propagates one traceId to response, llm_usage, agent_executions, and structured log without secrets/body", async () => {
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://pglite.local/luna";
  const logs: string[] = [];
  console.log = (...args: any[]) => logs.push(args.map(String).join(" "));

  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Rencana ringkas dari agen." }] } }],
          usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 15 }
        }),
        { status: 200 }
      )) as any;

    const cookie = await loginCookie("198.51.100.91");
    const secretUserMessage = "Minta Ayling dan Kei review arsitektur rahasia-pesan-999";
    const res = await app.fetch(
      new Request("http://localhost:3000/api/v1/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ text: secretUserMessage })
      })
    );
    assert.equal(res.status, 200);
    const json: any = await res.json();
    assert.match(json.traceId, /^trace_/);

    const usageRows = (await pg.query(`SELECT request_id FROM llm_usage WHERE request_id = $1`, [json.traceId])).rows;
    assert.ok(usageRows.length >= 1, "llm_usage must record traceId in request_id");

    const execRows = (await pg.query(`SELECT trace_id FROM agent_executions WHERE trace_id = $1`, [json.traceId])).rows;
    assert.ok(execRows.length >= 1, "agent_executions must record the exact same traceId");

    const traceLogLine = logs.find((l) => l.includes(json.traceId) && l.includes('"event":"luna_chat"'));
    assert.ok(traceLogLine, "structured log must contain traceId");
    assert.ok(!traceLogLine.includes("rahasia-pesan-999"), "structured log must never contain user message body");
    assert.ok(!traceLogLine.includes("AIzaSyStageCDbFakeKey"), "structured log must never contain API key");
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
});

test("C6: synthesizeLunaSpeech records both success and failure in llm_usage", async () => {
  const { synthesizeLunaSpeech } = await import("../src/voice/gemini-tts.js");
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: "UklGRg==" } }] } }],
          usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 30 }
        }),
        { status: 200 }
      )) as any;

    const okRes = await synthesizeLunaSpeech({ text: "Halo dari Luna.", traceId: "trace_tts_ok" });
    assert.equal(okRes.ok, true);

    globalThis.fetch = (async () => new Response("rate limited", { status: 429 })) as any;
    const failRes = await synthesizeLunaSpeech({ text: "Halo gagal.", traceId: "trace_tts_fail" });
    assert.equal(failRes.ok, false);

    const rows = (
      await pg.query(`SELECT request_id, purpose, status, input_tokens, output_tokens FROM llm_usage WHERE purpose = 'tts' ORDER BY created_at ASC`)
    ).rows;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].request_id, "trace_tts_ok");
    assert.equal(rows[0].status, "success");
    assert.equal(rows[0].input_tokens, 12);
    assert.equal(rows[1].request_id, "trace_tts_fail");
    assert.equal(rows[1].status, "error_429");
  } finally {
    globalThis.fetch = realFetch;
  }
});
