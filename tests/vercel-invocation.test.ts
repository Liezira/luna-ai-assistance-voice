import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import app from "../src/app.js";
import { GET as vercelGet, POST as vercelPost, HEAD as vercelHead, OPTIONS as vercelOptions } from "../api/index.js";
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

test("root PWA routes and health check succeed without env vars", async () => {
  const rootRes = await app.fetch(new Request("https://luna-ai-assistance-voice.vercel.app/"));
  assert.equal(rootRes.status, 200);
  assert.match(rootRes.headers.get("content-type") || "", /text\/html/);
  const html = await rootRes.text();
  assert.match(html, /<title>Luna<\/title>/);
  assert.match(html, /id="loginGate"/);
  assert.match(html, /@keyframes ptt-pulse/);
  assert.match(html, /@keyframes ptt-ring-pulse/);
  assert.match(html, /\.ptt\.listening/);
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /id="networkBanner"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /addEventListener\("offline"/);
  assert.match(html, /addEventListener\("online"/);
  assert.match(html, /id="voiceSelect"/);
  assert.match(html, /id="speechRateSelect"/);
  assert.match(html, /id="ttsEnabledInput"/);
  assert.match(html, /id="testVoiceBtn"/);
  assert.match(html, /luna_voice_prefs/);
  assert.match(html, /id="confidenceMeter"/);
  assert.match(html, /id="confidenceFill"/);
  assert.match(html, /id="confidenceText"/);
  assert.match(html, /updateConfidenceScore/);
  assert.doesNotMatch(html, /\b(Codi|Nia|Ayling|Izumi|Akari)\b/);
  assert.doesNotMatch(html, /Approvals &amp; Jobs/);

  const manifestRes = await app.fetch(new Request("https://luna-ai-assistance-voice.vercel.app/manifest.json"));
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.name, "Luna");

  const healthRes = await app.fetch(new Request("https://luna-ai-assistance-voice.vercel.app/api/v1/health"));
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { ok: true, service: "luna-codi-vercel-ready" });
});

test("api/index.ts Vercel handlers invoke app cleanly across HTTP methods", async () => {
  const rootRes = await vercelGet(new Request("https://luna-ai-assistance-voice.vercel.app/"));
  assert.equal(rootRes.status, 200);

  const healthRes = await vercelGet(new Request("https://luna-ai-assistance-voice.vercel.app/api/v1/health"));
  assert.equal(healthRes.status, 200);

  const headRes = await vercelHead(new Request("https://luna-ai-assistance-voice.vercel.app/api/v1/health", { method: "HEAD" }));
  assert.equal(headRes.status, 200);

  const optRes = await vercelOptions(new Request("https://luna-ai-assistance-voice.vercel.app/api/v1/health", { method: "OPTIONS" }));
  assert.ok(optRes.status < 500);
});

test("auth, protected routes, and missing env vars never throw uncaught 500 crashes", async () => {
  const prevPin = process.env.OWNER_PIN;
  const prevSecret = process.env.SESSION_SECRET;
  const prevDb = process.env.DATABASE_URL;

  try {
    delete process.env.OWNER_PIN;
    delete process.env.SESSION_SECRET;
    delete process.env.DATABASE_URL;

    const meUnauthed = await app.fetch(new Request("http://localhost/api/v1/auth/me"));
    assert.equal(meUnauthed.status, 200);
    assert.deepEqual(await meUnauthed.json(), { authenticated: false });

    const loginNoPinEnv = await vercelPost(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "1234" })
      })
    );
    assert.equal(loginNoPinEnv.status, 500);
    const noPinJson = await loginNoPinEnv.json();
    assert.match(noPinJson.error, /OWNER_PIN/);

    process.env.OWNER_PIN = "987654";
    const loginWrong = await app.fetch(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "000000" })
      })
    );
    assert.equal(loginWrong.status, 401);

    const loginNoSecret = await app.fetch(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "987654" })
      })
    );
    assert.equal(loginNoSecret.status, 500);
    const noSecretJson = await loginNoSecret.json();
    assert.match(noSecretJson.error, /SESSION_SECRET/);

    process.env.SESSION_SECRET = "super-secret-session-token-123456";
    const loginOk = await app.fetch(
      new Request("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: "987654" })
      })
    );
    assert.equal(loginOk.status, 200);
    const setCookieHeader = loginOk.headers.get("set-cookie") || "";
    const cookieMatch = setCookieHeader.match(/luna_session=[^;]+/);
    assert.ok(cookieMatch, "Expected luna_session cookie");
    const cookie = cookieMatch[0];

    const meAuthed = await app.fetch(
      new Request("http://localhost/api/v1/auth/me", { headers: { Cookie: cookie } })
    );
    assert.deepEqual(await meAuthed.json(), { authenticated: true });

    const previewRes = await app.fetch(
      new Request("http://localhost/api/v1/skills/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ text: "desain dashboard tailwind dan token" })
      })
    );
    assert.equal(previewRes.status, 200);
    const preview = await previewRes.json();
    assert.ok(preview.loadedSkills.includes("nia"));
    assert.ok(preview.loadedSkills.includes("antislop"));

    const tasksRes = await app.fetch(
      new Request("http://localhost/api/v1/tasks", { headers: { Cookie: cookie } })
    );
    assert.equal(tasksRes.status, 200);
    const tasksData = await tasksRes.json();
    assert.deepEqual(tasksData.tasks, []);

    const approvalsRes = await app.fetch(
      new Request("http://localhost/api/v1/approvals", { headers: { Cookie: cookie } })
    );
    assert.equal(approvalsRes.status, 200);
    const approvalsData = await approvalsRes.json();
    assert.deepEqual(approvalsData.approvals, []);
  } finally {
    if (prevPin === undefined) delete process.env.OWNER_PIN;
    else process.env.OWNER_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});
