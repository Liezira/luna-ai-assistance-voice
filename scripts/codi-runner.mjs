import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const PROTECTED = new Set(["main", "master", "production", "prod"]);
const taskId = process.env.TASK_ID || "task_local";
const branch = (process.env.FEATURE_BRANCH || "").trim();
const objective = (process.env.OBJECTIVE || "").trim();
const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
const ghToken = (process.env.GITHUB_TOKEN || "").trim();
const repo = process.env.GITHUB_REPOSITORY || "";
const callbackUrl = process.env.LUNA_CALLBACK_URL || "";
const webhookSecret = process.env.CODI_WEBHOOK_SECRET || "";

function assertSafeBranch(name) {
  const lower = name.toLowerCase();
  if (PROTECTED.has(lower) || !/^(feat|fix|chore)\/[a-z0-9][a-z0-9-_]{2,60}$/.test(lower)) {
    throw new Error(`Branch '${name}' ditolak oleh Codi Guard.`);
  }
}

async function sendCallback(payload) {
  if (!callbackUrl || !webhookSecret) return;
  const raw = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", webhookSecret).update(raw).digest("hex");
  await fetch(callbackUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-codi-signature": sig },
    body: raw
  });
}

async function main() {
  assertSafeBranch(branch);
  if (!geminiKey) throw new Error("GEMINI_API_KEY belum diset di GitHub Actions Secrets.");

  const model = process.env.GEMINI_MODEL_STRONG || "gemini-3.8-flash";
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `Kamu adalah Codi. Susun rencana perubahan dan catatan implementasi singkat (Markdown) untuk task: ${objective}. Branch: ${branch}.`
              }
            ]
          }
        ]
      })
    }
  );
  if (!res.ok) throw new Error(`Gemini error HTTP ${res.status}`);
  const data = await res.json();
  const plan = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "Rencana kosong.";

  // Buat branch terisolasi dan catat artefak tugas (siap diperluas ke patch file otomatis)
  execFileSync("git", ["config", "user.name", "Codi Bot"]);
  execFileSync("git", ["config", "user.email", "codi-bot@users.noreply.github.com"]);
  execFileSync("git", ["checkout", "-B", branch]);
  fs.mkdirSync(".codi", { recursive: true });
  fs.writeFileSync(`.codi/${taskId}.md`, `# Task ${taskId}\n\nObjective: ${objective}\n\n${plan}\n`);
  execFileSync("git", ["add", `.codi/${taskId}.md`]);
  execFileSync("git", ["commit", "-m", `feat(codi): ${objective.slice(0, 50)}`]);
  execFileSync("git", ["push", "-u", "origin", branch]);

  let prUrl = null;
  if (ghToken && repo) {
    const prRes = await fetch(`https://api.github.com/repos/${repo}/pulls`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ghToken}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        title: `[Codi] ${objective.slice(0, 65)}`,
        head: branch,
        base: "main",
        body: `Task ID: ${taskId}\n\n${plan.slice(0, 1500)}`,
        draft: true
      })
    });
    if (prRes.ok) {
      const pr = await prRes.json();
      prUrl = pr.html_url;
    }
  }

  await sendCallback({
    taskId,
    featureBranch: branch,
    status: "awaiting_approval",
    prUrl,
    summary: plan.slice(0, 450)
  });
}

main().catch(async (err) => {
  console.error(err);
  await sendCallback({
    taskId,
    featureBranch: branch,
    status: "failed",
    errorMessage: err.message
  });
  process.exit(1);
});
