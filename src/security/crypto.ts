import crypto from "node:crypto";

export interface EncryptedSecret {
  encryptedKey: string;
  keyIv: string;
  keyTag: string;
  keyLast4: string;
}

function getMasterKeyBuffer(): Buffer {
  const hex = (process.env.MASTER_ENCRYPTION_KEY || "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("MASTER_ENCRYPTION_KEY harus berupa 64 karakter hex (32 byte).");
  }
  return Buffer.from(hex, "hex");
}

export function encryptApiKey(plainKey: string): EncryptedSecret {
  const clean = plainKey.trim();
  if (clean.length < 10) {
    throw new Error("Format API key terlalu pendek.");
  }
  const key = getMasterKeyBuffer();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encryptedKey: encrypted.toString("base64"),
    keyIv: iv.toString("base64"),
    keyTag: tag.toString("base64"),
    keyLast4: clean.slice(-4)
  };
}

export function decryptApiKey(secret: { encryptedKey: string; keyIv: string; keyTag: string }): string {
  const key = getMasterKeyBuffer();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(secret.keyIv, "base64"));
  decipher.setAuthTag(Buffer.from(secret.keyTag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(secret.encryptedKey, "base64")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}

export function signHmac(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

export function verifyHmac(payload: string, signatureHex: string, secret: string): boolean {
  const expected = signHmac(payload, secret);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signatureHex || "", "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
