import crypto from "node:crypto";
import { signHmac, verifyHmac } from "../security/crypto.js";
import { getAppSetting } from "../db/client.js";

const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 hari
const SCRYPT_KEYLEN = 64;

export type PasswordSource = "env" | "db" | "legacy_pin";
export type SettingLookup = (key: string) => Promise<string | null>;

function timingSafeTextEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function hashPassword(plainPassword: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(plainPassword, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifySecretValue(inputPassword: string, storedValue: string): boolean {
  const candidate = inputPassword.trim();
  const expected = storedValue.trim();
  if (!candidate || !expected) return false;

  if (expected.startsWith("scrypt:")) {
    const parts = expected.split(":");
    if (parts.length !== 3) return false;
    const [, salt, storedHex] = parts;
    if (!salt || !storedHex || storedHex.length % 2 !== 0) return false;
    try {
      const storedBuf = Buffer.from(storedHex, "hex");
      const derivedBuf = crypto.scryptSync(candidate, salt, storedBuf.length);
      if (storedBuf.length !== derivedBuf.length) return false;
      return crypto.timingSafeEqual(derivedBuf, storedBuf);
    } catch {
      return false;
    }
  }

  return timingSafeTextEqual(candidate, expected);
}

export async function resolveConfiguredOwnerPassword(
  lookupSetting: SettingLookup = getAppSetting
): Promise<{ value: string; source: PasswordSource } | null> {
  const envPassword = (process.env.OWNER_PASSWORD || "").trim();
  if (envPassword) {
    return { value: envPassword, source: "env" };
  }

  if (process.env.DATABASE_URL || lookupSetting !== getAppSetting) {
    const dbPassword = await lookupSetting("owner_password").catch(() => null);
    if (dbPassword && dbPassword.trim()) {
      return { value: dbPassword.trim(), source: "db" };
    }
  }

  const legacyPin = (process.env.OWNER_PIN || "").trim();
  if (legacyPin) {
    return { value: legacyPin, source: "legacy_pin" };
  }

  return null;
}

export async function verifyOwnerPassword(
  inputPassword: string,
  lookupSetting: SettingLookup = getAppSetting
): Promise<{ ok: boolean; configured: boolean; source?: PasswordSource }> {
  const configured = await resolveConfiguredOwnerPassword(lookupSetting);
  if (!configured) {
    return { ok: false, configured: false };
  }
  const ok = verifySecretValue(inputPassword, configured.value);
  return { ok, configured: true, source: configured.source };
}

export function verifyOwnerPin(inputPin: string): boolean {
  const expected = (process.env.OWNER_PASSWORD || process.env.OWNER_PIN || "").trim();
  if (!expected) return false;
  return verifySecretValue(inputPin, expected);
}

export function createSessionToken(): string {
  const secret = process.env.SESSION_SECRET || "";
  if (secret.length < 16) throw new Error("SESSION_SECRET minimal 16 karakter.");
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const payload = `owner.${exp}`;
  const sig = signHmac(payload, secret);
  return `${payload}.${sig}`;
}

export function isValidSessionToken(token: string | undefined): boolean {
  if (!token) return false;
  const secret = process.env.SESSION_SECRET || "";
  if (secret.length < 16) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [role, expStr, sig] = parts;
  if (role !== "owner") return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  return verifyHmac(`${role}.${expStr}`, sig, secret);
}
