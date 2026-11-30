import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import app from "../src/app.js";
import { hashPassword, verifyOwnerPassword, verifySecretValue } from "../src/auth/session.js";
import { buildGeminiUserParts, sanitizeHistory, validateAttachments } from "../src/chat/attachments.js";
import { resolveOutputTokenLimit } from "../src/llm/router.js";
import {
  appendControlledLearning,
  containsSensitiveSecret,
  createServiceAccountJwt,
  formatLearningEntry,
  loadDriveTeamAgent,
  loadRelevantDriveMemory,
  MAX_MEMORY_CHARS,
  parseQuickLearnTrigger,
  selectRelevantMemoryFile,
  truncateMemoryContent
} from "../src/memory/drive-memory.js";
import { LazySkillLoader } from "../src/skills/skill-loader.js";
import { BUNDLED_SKILL_FILES, BUNDLED_SKILL_REGISTRY } from "../src/skills/bundled-skills.js";

test("bundled skills match on-disk registry and markdown files", () => {
  const diskRegistry = JSON.parse(
    fs.readFileSync(path.resolve("src/skills/registry.json"), "utf-8")
  );
  assert.deepEqual(BUNDLED_SKILL_REGISTRY, diskRegistry);

  for (const skill of diskRegistry.skills) {
    const coreDisk = fs.readFileSync(path.resolve("src/skills", skill.corePath), "utf-8").trim();
    assert.equal(BUNDLED_SKILL_FILES[skill.corePath]?.trim(), coreDisk, `Mismatch in ${skill.corePath}`);
    for (const ref of skill.references) {
      const refDisk = fs.readFileSync(path.resolve("src/skills", ref.path), "utf-8").trim();
      assert.equal(BUNDLED_SKILL_FILES[ref.path]?.trim(), refDisk, `Mismatch in ${ref.path}`);
    }
  }
});

test("LazySkillLoader works identically without disk files (Vercel bundled simulation)", () => {
  const diskLoader = new LazySkillLoader();
  const bundledLoader = new LazySkillLoader({ skillsDir: "/nonexistent/vercel/bundle" });

  const prompts = [
    "Halo Luna, apa kabar?",
    "Tolong buat desain dashboard tailwind dan token dark mode",
    "Buatkan ADR arsitektur database untuk task codi",
    "Tulis artikel copywriting indonesia tentang pricing mvp"
  ];

  for (const prompt of prompts) {
    const fromDisk = diskLoader.resolve(prompt);
    const fromBundle = bundledLoader.resolve(prompt);
    assert.deepEqual(fromBundle, fromDisk, `Bundle output diverged for prompt: ${prompt}`);
  }
});

test("Vercel Hono deployment serves modern UI with 3-tab drawer, voice controls, diagnostics, memory & attachments", async () => {
  assert.equal(fs.existsSync(path.resolve("api")), false, "Legacy /api directory should not exist alongside Vercel Hono preset");

  const rootRes = await app.fetch(new Request("https://luna-ai-assistance-voice.vercel.app/"));
  assert.equal(rootRes.status, 200);
  const html = await rootRes.text();
  assert.match(html, /<title>Luna<\/title>/);
  assert.match(html, /Plus Jakarta Sans/);
  assert.match(html, /id="loginGate"/);
  assert.match(html, /id="passwordInput"/);
  // 3-tab Drawer + Voice & Mode + Setup & Key + Jobs & Memory
  assert.match(html, /id="tabBtnVoice"/);
  assert.match(html, /id="tabBtnSetup"/);
  assert.match(html, /id="tabBtnMemory"/);
  assert.match(html, /id="responseModeGroup"/);
  assert.match(html, /id="voiceSelect"/);
  assert.match(html, /id="speechRateRange"/);
  assert.match(html, /id="speechPitchRange"/);
  assert.match(html, /id="confirmTranscriptInput"/);
  assert.match(html, /id="stopSpeakBtn"/);
  assert.match(html, /id="composerStopBtn"/);
  assert.match(html, /id="testVoiceBtn"/);
  assert.match(html, /luna_voice_prefs/);
  assert.match(html, /id="diagNeon"/);
  assert.match(html, /id="diagDrive"/);
  assert.match(html, /id="refreshDiagBtn"/);
  assert.match(html, /id="learnCategory"/);
  assert.match(html, /id="learnSummaryInput"/);
  assert.match(html, /id="learnSubmitBtn"/);
  assert.match(html, /saveMemoryFromReply/);
  assert.match(html, /id="approvalsBox"/);
  assert.match(html, /id="jobsBox"/);
  // Modern composer, attachments, PTT pulse, confidence meter & offline banner
  assert.match(html, /id="fileInput"/);
  assert.match(html, /id="attachBtn"/);
  assert.match(html, /id="dropOverlay"/);
  assert.match(html, /@keyframes ptt-pulse/);
  assert.match(html, /@keyframes ptt-ring-pulse/);
  assert.match(html, /\.ptt\.listening/);
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /id="networkBanner"/);
  assert.match(html, /id="confidenceMeter"/);
  assert.match(html, /updateConfidenceScore/);

  const manifestRes = await app.fetch(new Request("https://luna-ai-assistance-voice.vercel.app/manifest.json"));
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.name, "Luna");
});

test("Drive Memory pure logic: secret blocker, quick trigger, relevance selector, 3200-char cap, RS256 JWT & Drive read/write", async () => {
  // Secret leak blocker
  assert.equal(containsSensitiveSecret("selalu pakai Tailwind v4 untuk proyek baru").blocked, false);
  assert.equal(containsSensitiveSecret("API key AIzaSyD1234567890abcdef").blocked, true);
  assert.equal(containsSensitiveSecret("token ghp_1234567890abcdef12345").blocked, true);
  assert.equal(containsSensitiveSecret("key sk-proj1234567890abcdef").blocked, true);
  assert.equal(containsSensitiveSecret("postgresql://user:pass@host/db").blocked, true);
  assert.equal(containsSensitiveSecret("-----BEGIN PRIVATE KEY-----").blocked, true);

  // Quick trigger parser
  const t1 = parseQuickLearnTrigger("ingat: selalu pakai Tailwind v4 untuk proyek baru");
  assert.deepEqual(t1, { category: "preference", summary: "selalu pakai Tailwind v4 untuk proyek baru" });
  const t2 = parseQuickLearnTrigger("Catat: bug timeout terjadi kalau payload > 4.5MB");
  assert.deepEqual(t2, { category: "gotcha", summary: "bug timeout terjadi kalau payload > 4.5MB" });
  assert.equal(parseQuickLearnTrigger("Halo Luna apa kabar"), null);

  // Relevance routing
  assert.equal(selectRelevantMemoryFile("bagaimana status proyek dan roadmap minggu ini"), "ACTIVE_PROJECTS.md");
  assert.equal(selectRelevantMemoryFile("kenapa keputusan arsitektur database pakai Neon"), "DECISION_LOG.md");
  assert.equal(selectRelevantMemoryFile("tolong tulis copywriting brand voice email"), "BRAND_VOICE.md");
  assert.equal(selectRelevantMemoryFile("ingat pelajaran tailwind kemarin"), "LEARNING_LOG.md");

  // Entry formatter & 3200 char budget cap
  const formatted = formatLearningEntry("preference", "baris satu\nbaris dua", new Date("2026-11-29T00:00:00Z"));
  assert.equal(formatted, "- [2026-11-29] [preference] baris satu baris dua");
  const capped = truncateMemoryContent([
    { name: "INDEX.md", content: "A".repeat(2000) },
    { name: "LEARNING_LOG.md", content: "B".repeat(2500) }
  ]);
  assert.ok(capped.length <= MAX_MEMORY_CHARS);

  // RS256 JWT creation with ephemeral RSA keypair + mocked Drive API read/append (Google Doc + raw .md)
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const jwt = createServiceAccountJwt("luna@test.iam.gserviceaccount.com", privateKey);
  assert.equal(jwt.split(".").length, 3);

  const prevFolder = process.env.GOOGLE_DRIVE_FOLDER_ID;
  const prevEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const prevKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

  try {
    process.env.GOOGLE_DRIVE_FOLDER_ID = "folder_test_123";
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = "luna@test.iam.gserviceaccount.com";
    process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = privateKey;

    let patchedBody = "";
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "mock_token", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("/drive/v3/files?q=")) {
        return new Response(
          JSON.stringify({
            files: [
              { id: "id_idx", name: "INDEX", mimeType: "application/vnd.google-apps.document" },
              { id: "id_learn", name: "LEARNING_LOG.md", mimeType: "text/markdown" }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.includes("/files/id_idx/export?mimeType=text%2Fplain")) {
        return new Response("Ringkasan Index Google Doc", { status: 200 });
      }
      if (url.includes("/files/id_learn?alt=media")) {
        return new Response("# Learning Log\n- [2026-11-28] [lesson] Awal", { status: 200 });
      }
      if (url.includes("/upload/drive/v3/files/id_learn") && init?.method === "PATCH") {
        patchedBody = String(init.body || "");
        return new Response(JSON.stringify({ id: "id_learn" }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const mem = await loadRelevantDriveMemory("pelajaran tailwind", mockFetch);
    assert.equal(mem.configured, true);
    assert.deepEqual(mem.loadedFiles, ["INDEX", "LEARNING_LOG.md"]);
    assert.match(mem.content, /Ringkasan Index Google Doc/);
    assert.match(mem.content, /Learning Log/);

    const agentFetchCalls: string[] = [];
    const agentFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      agentFetchCalls.push(url);
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "mock_token", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("/drive/v3/files?q=")) {
        const query = new URL(url).searchParams.get("q") || "";
        if (query.includes("name = 'AGENTS'")) {
          return new Response(JSON.stringify({ files: [{ id: "agents_folder", name: "AGENTS" }] }), { status: 200 });
        }
        if (query.includes("AGENT_NIA.md")) {
          return new Response(JSON.stringify({ files: [{ id: "nia_id", name: "AGENT_NIA.md", mimeType: "text/markdown" }] }), { status: 200 });
        }
        if (query.includes("AGENT_ANTISLOP.md")) {
          return new Response(JSON.stringify({ files: [{ id: "antislop_id", name: "AGENT_ANTISLOP.md", mimeType: "text/markdown" }] }), { status: 200 });
        }
      }
      if (url.includes("/files/nia_id?alt=media")) return new Response("Instruksi Nia", { status: 200 });
      if (url.includes("/files/antislop_id?alt=media")) return new Response("Instruksi anti-slop", { status: 200 });
      return new Response("Not Found", { status: 404 });
    };

    const agents = await loadDriveTeamAgent("Tolong desain dashboard Tailwind", agentFetch);
    assert.deepEqual(agents.loadedAgents, ["AGENT_NIA.md", "AGENT_ANTISLOP.md"]);
    assert.equal(agents.agentPrompt, "Instruksi Nia\n\nInstruksi anti-slop");
    const callsBeforeCachedRead = agentFetchCalls.length;
    const cachedAgents = await loadDriveTeamAgent("Buat layout dashboard", agentFetch);
    assert.deepEqual(cachedAgents.loadedAgents, ["AGENT_NIA.md", "AGENT_ANTISLOP.md"]);
    assert.equal(agentFetchCalls.length, callsBeforeCachedRead);

    const appended = await appendControlledLearning(
      { category: "preference", summary: "selalu pakai Tailwind v4 untuk proyek baru" },
      mockFetch
    );
    assert.equal(appended.ok, true);
    assert.match(patchedBody, /\[preference\] selalu pakai Tailwind v4 untuk proyek baru/);
  } finally {
    if (prevFolder === undefined) delete process.env.GOOGLE_DRIVE_FOLDER_ID;
    else process.env.GOOGLE_DRIVE_FOLDER_ID = prevFolder;
    if (prevEmail === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    else process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = prevEmail;
    if (prevKey === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
    else process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = prevKey;
  }
});

test("token optimization: sliding window max 6 turns & responseMode output cap (320 voice / 2048 text)", () => {
  assert.equal(resolveOutputTokenLimit({ purpose: "voice_triage", responseMode: "voice" }), 320);
  assert.equal(resolveOutputTokenLimit({ purpose: "specialist", responseMode: "voice" }), 320);
  assert.equal(resolveOutputTokenLimit({ purpose: "voice_triage", responseMode: "text" }), 2048);
  assert.equal(resolveOutputTokenLimit({ purpose: "specialist", responseMode: "text" }), 2048);
  assert.equal(resolveOutputTokenLimit({ purpose: "specialist", maxOutputTokens: 512 }), 512);

  const manyTurns = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", text: `Msg ${i}` }));
  const window6 = sanitizeHistory(manyTurns);
  assert.equal(window6.length, 6);
  assert.equal(window6[0].text, "Msg 4");
  assert.equal(window6[5].text, "Msg 9");
});

test("attachment validator and Gemini multimodal parts builder enforce safety limits", () => {
  const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
  const valid = validateAttachments([
    { name: "diagram.png", mimeType: "image/png", dataBase64: pngBase64 },
    { name: "notes/plan.md", mimeType: "text/markdown", textContent: "# Plan\n- Step 1" }
  ]);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    const parts = buildGeminiUserParts("", valid.attachments);
    assert.equal(parts.length, 3);
    assert.deepEqual(parts[0], { inlineData: { mimeType: "image/png", data: pngBase64 } });
  }

  assert.equal(validateAttachments([{ name: "bad.exe", mimeType: "application/x-msdownload", dataBase64: pngBase64 }]).ok, false);
});

test("password verification supports scrypt hashes, env var precedence, Neon DB setting, and legacy OWNER_PIN fallback", async () => {
  const prevPassword = process.env.OWNER_PASSWORD;
  const prevPin = process.env.OWNER_PIN;
  const prevDb = process.env.DATABASE_URL;

  try {
    delete process.env.OWNER_PASSWORD;
    delete process.env.OWNER_PIN;
    delete process.env.DATABASE_URL;

    const hashed = hashPassword("demo-secret-pass");
    assert.equal(verifySecretValue("demo-secret-pass", hashed), true);
    assert.equal(verifySecretValue("wrong-pass", hashed), false);

    const dbHashedRes = await verifyOwnerPassword("demo-secret-pass", async (key) =>
      key === "owner_password" ? hashed : null
    );
    assert.deepEqual(dbHashedRes, { ok: true, configured: true, source: "db" });

    process.env.OWNER_PIN = "legacy-pin-123";
    const legacyRes = await verifyOwnerPassword("legacy-pin-123", async () => null);
    assert.deepEqual(legacyRes, { ok: true, configured: true, source: "legacy_pin" });

    process.env.OWNER_PASSWORD = "env-priority-pass";
    const envRes = await verifyOwnerPassword("env-priority-pass", async () => "db-plain-pass");
    assert.deepEqual(envRes, { ok: true, configured: true, source: "env" });
  } finally {
    if (prevPassword === undefined) delete process.env.OWNER_PASSWORD;
    else process.env.OWNER_PASSWORD = prevPassword;
    if (prevPin === undefined) delete process.env.OWNER_PIN;
    else process.env.OWNER_PIN = prevPin;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});

test("all new endpoints enforce 401 auth, fallback gracefully when unconfigured, and handle 0-token ingat: trigger", async () => {
  const prevPassword = process.env.OWNER_PASSWORD;
  const prevPin = process.env.OWNER_PIN;
  const prevSecret = process.env.SESSION_SECRET;
  const prevDb = process.env.DATABASE_URL;
  const prevDriveEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const prevDriveKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

  try {
    delete process.env.OWNER_PASSWORD;
    delete process.env.OWNER_PIN;
    delete process.env.DATABASE_URL;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

    // 1. All new endpoints reject unauthenticated requests with 401
    for (const [method, url] of [
      ["GET", "http://localhost:3000/api/v1/memory/status"],
      ["POST", "http://localhost:3000/api/v1/memory/learn"],
      ["GET", "http://localhost:3000/api/v1/diagnostics"]
    ]) {
      const res = await app.fetch(new Request(url, { method }));
      assert.equal(res.status, 401, `Expected 401 on ${method} ${url}`);
    }

    // 2. Login and obtain session cookie
    process.env.OWNER_PASSWORD = "test-owner-password";
    process.env.SESSION_SECRET = "super-secret-session-token-123456";
    const loginOk = await app.fetch(
      new Request("http://localhost:3000/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-owner-password" })
      })
    );
    assert.equal(loginOk.status, 200);
    const cookie = (loginOk.headers.get("set-cookie") || "").match(/luna_session=[^;]+/)?.[0] || "";
    assert.ok(cookie);

    // 3. Unconfigured Drive Memory returns clean graceful fallback
    const memStatusRes = await app.fetch(
      new Request("http://localhost:3000/api/v1/memory/status", { headers: { Cookie: cookie } })
    );
    assert.equal(memStatusRes.status, 200);
    const memStatus = await memStatusRes.json();
    assert.equal(memStatus.status, "unconfigured");

    // 4. Diagnostics returns complete status without crashing
    const diagRes = await app.fetch(
      new Request("http://localhost:3000/api/v1/diagnostics", { headers: { Cookie: cookie } })
    );
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    assert.equal(diag.neonDb.status, "unconfigured");
    assert.equal(diag.driveMemory.status, "unconfigured");
    assert.ok(diag.models.fastModel && diag.models.strongModel);

    // 5. POST /api/v1/memory/learn blocks secret patterns with 400
    const leakRes = await app.fetch(
      new Request("http://localhost:3000/api/v1/memory/learn", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ category: "lesson", summary: "API key aku AIzaSyTestSecretKey1234567" })
      })
    );
    assert.equal(leakRes.status, 400);
    const leakJson = await leakRes.json();
    assert.equal(leakJson.errorCode, "SECRET_BLOCKED");

    // 6. 0-token quick trigger in /api/v1/chat bypasses Gemini cleanly
    const quickRes = await app.fetch(
      new Request("http://localhost:3000/api/v1/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ text: "ingat: selalu pakai Tailwind v4 untuk proyek baru" })
      })
    );
    assert.equal(quickRes.status, 200);
    const quickJson = await quickRes.json();
    assert.equal(quickJson.meta.modelId, "zero-token-memory");
    assert.equal(quickJson.errorCode, "UNCONFIGURED");
  } finally {
    if (prevPassword === undefined) delete process.env.OWNER_PASSWORD;
    else process.env.OWNER_PASSWORD = prevPassword;
    if (prevPin === undefined) delete process.env.OWNER_PIN;
    else process.env.OWNER_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
    if (prevDriveEmail === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    else process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = prevDriveEmail;
    if (prevDriveKey === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
    else process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = prevDriveKey;
  }
});
