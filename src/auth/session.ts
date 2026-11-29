import crypto from "node:crypto";
import { signHmac, verifyHmac } from "../security/crypto.js";

const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 hari

export function verifyOwnerPin(inputPin: string): boolean {
  const expected = (process.env.OWNER_PIN || "").trim();
  if (!expected) return false;
  const a = Buffer.from(inputPin.trim(), "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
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
