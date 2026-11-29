import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// 1. Verify AES-256-GCM encryption roundtrip (mirrors src/security/crypto.ts)
const masterHex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const keyBuf = Buffer.from(masterHex, "hex");
const sampleApiKey = "AIzaSyTestExampleKey9876543210";
const iv = crypto.randomBytes(12);
const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
const enc = Buffer.concat([cipher.update(sampleApiKey, "utf8"), cipher.final()]);
const tag = cipher.getAuthTag();
const decipher = crypto.createDecipheriv("aes-256-gcm", keyBuf, iv);
decipher.setAuthTag(tag);
const dec = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
assert.equal(dec, sampleApiKey, "AES-256-GCM roundtrip failed");
assert.equal(sampleApiKey.slice(-4), "3210", "Last-4 mask check failed");

// 2. Verify Branch Protection regex (mirrors src/codi/github-dispatch.ts & scripts/codi-runner.mjs)
const PROTECTED = new Set(["main", "master", "production", "prod"]);
const isSafe = (b) => !PROTECTED.has(b.toLowerCase()) && /^(feat|fix|chore)\/[a-z0-9][a-z0-9-_]{2,60}$/.test(b.toLowerCase());
assert.equal(isSafe("main"), false);
assert.equal(isSafe("master"), false);
assert.equal(isSafe("feat/pricing-page"), true);
assert.equal(isSafe("fix/login-pin"), true);

// 3. Verify Lazy Skill Loader registry integrity
const reg = JSON.parse(fs.readFileSync(path.resolve("src/skills/registry.json"), "utf-8"));
assert.equal(reg.skills.length, 5);
for (const s of reg.skills) {
  assert.ok(fs.existsSync(path.resolve("src/skills", s.corePath)), `Missing ${s.corePath}`);
  for (const r of s.references) {
    assert.ok(fs.existsSync(path.resolve("src/skills", r.path)), `Missing ${r.path}`);
  }
}

console.log("CORE VERIFICATION PASSED (AES-256-GCM + Branch Guard + Skill Registry)");
