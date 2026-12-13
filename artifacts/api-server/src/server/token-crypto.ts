// Shared encryption for third-party tokens Tenvo keeps (POS connections). AES-256-GCM with the business and
// provider bound in as associated data, so a token copied to another business's row cannot be decrypted.
// Key: POS_TOKEN_KEY, 64 hex characters (32 bytes).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export class TokenKeyMissing extends Error {}

export function tokenKey(env = process.env.POS_TOKEN_KEY): Buffer | null {
  const v = env?.trim();
  if (!v || !/^[0-9a-fA-F]{64}$/.test(v)) return null;
  return Buffer.from(v, "hex");
}

export function sealToken(token: string, bind: string, key = tokenKey()): string {
  if (!key) throw new TokenKeyMissing("POS_TOKEN_KEY is not set");
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(bind));
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function openToken(sealed: string, bind: string, key = tokenKey()): string {
  if (!key) throw new TokenKeyMissing("POS_TOKEN_KEY is not set");
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Unreadable token");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(bind)); d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
