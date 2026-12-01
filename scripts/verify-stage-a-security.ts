import assert from "node:assert/strict";

// Skrip verifikasi keamanan independen untuk Tahap A Langkah 7.
// Jalankan setelah `npm install`: npx tsx scripts/verify-stage-a-security.ts
process.env.SESSION_SECRET = "verify-stage-a-session-secret-123456";
process.env.OWNER_PASSWORD = "verify-stage-a-owner-password";
process.env.CODI_WEBHOOK_SECRET = "verify-stage-a-webhook-secret-123456";
delete process.env.DATABASE_URL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;

const { default: app } = await import("../src/app.js");
const { clearAllLoginFailuresForTests } = await import("../src/security/rate-limit.js");

const call = (method: string, path: string, init: RequestInit = {}) =>
  app.fetch(new Request(`http://localhost:3000${path}`, { method, ...init }));

async function main() {
  const results: Array<{ check: string; expected: number; actual: number }> = [];

  // 1-3. Endpoint terproteksi tanpa cookie harus 401
  for (const [method, path] of [
    ["GET", "/api/v1/agents/status"],
    ["GET", "/api/v1/conversations/auth/messages"],
    ["DELETE", "/api/v1/conversations/health"]
  ] as const) {
    const res = await call(method, path);
    results.push({ check: `${method} ${path} (no cookie)`, expected: 401, actual: res.status });
    assert.equal(res.status, 401, `${method} ${path} must return 401`);
  }

  // 4. 12 login salah berturut-turut harus berujung 429
  clearAllLoginFailuresForTests();
  const loginStatuses: number[] = [];
  for (let i = 1; i <= 12; i++) {
    const res = await call("POST", "/api/v1/auth/login", {
      headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.42" },
      body: JSON.stringify({ password: `wrong-password-${i}` })
    });
    loginStatuses.push(res.status);
  }
  const lastLoginStatus = loginStatuses[loginStatuses.length - 1];
  results.push({ check: "12x POST /api/v1/auth/login wrong password (final status)", expected: 429, actual: lastLoginStatus });
  assert.equal(lastLoginStatus, 429, `Expected 429 after 12 failed logins, got: ${loginStatuses.join(",")}`);

  // 5. POST /api/v1/webhooks/codi tanpa signature harus 401
  const webhookRes = await call("POST", "/api/v1/webhooks/codi", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ taskId: "task_test", status: "failed" })
  });
  results.push({ check: "POST /api/v1/webhooks/codi (no signature)", expected: 401, actual: webhookRes.status });
  assert.equal(webhookRes.status, 401, "Webhook without signature must return 401");

  console.log("STAGE A STEP 7 INDEPENDENT SECURITY CHECKS PASSED");
  console.table(results);
  console.log("Login sequence statuses:", loginStatuses.join(", "));
}

main().catch((err) => {
  console.error("STAGE A STEP 7 FAILED:", err);
  process.exit(1);
});
