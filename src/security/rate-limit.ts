/**
 * Failure-count limiter for the owner login.
 *
 * Scope and limits (be honest about them): state lives in process memory, so on Vercel each warm
 * instance keeps its own counters and a cold start resets them. It slows online guessing against
 * the single owner password; it is not a distributed lockout. A shared counter in Neon is the
 * upgrade path if an attacker is ever observed rotating instances.
 */
export interface LimiterConfig {
  maxFailures: number;
  windowMs: number;
}

const MAX_TRACKED_KEYS = 500;
const failures = new Map<string, number[]>();

export function loginLimiterConfig(): LimiterConfig {
  return {
    maxFailures: Math.max(1, Number(process.env.LOGIN_MAX_FAILURES ?? 8)),
    windowMs: Math.max(1, Number(process.env.LOGIN_WINDOW_SEC ?? 900)) * 1000
  };
}

function recent(key: string, windowMs: number, now: number): number[] {
  const list = (failures.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length === 0) failures.delete(key);
  else failures.set(key, list);
  return list;
}

export function checkLoginAllowed(key: string, cfg = loginLimiterConfig(), now = Date.now()): { allowed: boolean; retryAfterSec: number } {
  const list = recent(key, cfg.windowMs, now);
  if (list.length < cfg.maxFailures) return { allowed: true, retryAfterSec: 0 };
  const oldestRelevant = list[list.length - cfg.maxFailures];
  return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((oldestRelevant + cfg.windowMs - now) / 1000)) };
}

export function recordLoginFailure(key: string, cfg = loginLimiterConfig(), now = Date.now()): void {
  const list = recent(key, cfg.windowMs, now);
  list.push(now);
  failures.set(key, list);
  if (failures.size > MAX_TRACKED_KEYS) {
    const oldest = failures.keys().next().value;
    if (oldest !== undefined) failures.delete(oldest);
  }
}

export function resetLoginFailures(key: string): void {
  failures.delete(key);
}

export function clearAllLoginFailuresForTests(): void {
  failures.clear();
}
