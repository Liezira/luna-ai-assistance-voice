const PROTECTED = new Set(["main", "master", "production", "prod"]);

export function assertSafeFeatureBranch(branch: string): void {
  const clean = branch.trim().toLowerCase();
  if (PROTECTED.has(clean)) {
    throw new Error(`DIBLOKIR: Codi dilarang menulis ke branch '${branch}'.`);
  }
  if (!/^(feat|fix|chore)\/[a-z0-9][a-z0-9-_]{2,60}$/.test(clean)) {
    throw new Error(`Branch '${branch}' wajib memakai prefix feat/, fix/, atau chore/.`);
  }
}

export async function dispatchCodiWorkflow(params: {
  taskId: string;
  featureBranch: string;
  objective: string;
  skills: string[];
}) {
  assertSafeFeatureBranch(params.featureBranch);
  const token = process.env.GITHUB_TOKEN;
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const workflow = process.env.CODI_WORKFLOW_FILE || "codi-worker.yml";

  if (!token || !owner || !repo) {
    throw new Error("GITHUB_TOKEN, GITHUB_OWNER, dan GITHUB_REPO wajib diisi di Environment Variables Vercel.");
  }

  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      ref: "main",
      inputs: {
        task_id: params.taskId,
        feature_branch: params.featureBranch,
        objective: params.objective,
        skills: params.skills.join(",")
      }
    })
  });

  if (!res.ok) {
    throw new Error(`Gagal memicu GitHub Actions (${res.status}): ${await res.text()}`);
  }
  return { dispatched: true, repoFullName: `${owner}/${repo}` };
}
