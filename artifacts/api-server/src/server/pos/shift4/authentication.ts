import { createHmac, timingSafeEqual } from "node:crypto";
export function shift4Signature(
  key: string,
  secret: string,
  method: string,
  path: string,
  raw: Buffer,
  timestamp: string,
): string {
  return createHmac("sha256", secret)
    .update(key + method.toUpperCase() + path.split("?")[0]!.toLowerCase())
    .update(raw)
    .update(timestamp)
    .digest("hex");
}
export function verifyShift4(
  input: {
    key: string;
    signature: string;
    timestamp: string;
    method: string;
    path: string;
    raw: Buffer;
  },
  credentials: { key: string; secret: string },
  now = Date.now(),
): boolean {
  if (
    !credentials.key ||
    !credentials.secret ||
    input.key !== credentials.key ||
    !/^\d{10}$/.test(input.timestamp) ||
    !/^[a-fA-F0-9]{64}$/.test(input.signature)
  )
    return false;
  const age = now / 1000 - Number(input.timestamp);
  if (age < -2 || age > 10) return false;
  const expected = shift4Signature(
    credentials.key,
    credentials.secret,
    input.method,
    input.path,
    input.raw,
    input.timestamp,
  );
  return timingSafeEqual(
    Buffer.from(expected, "hex"),
    Buffer.from(input.signature, "hex"),
  );
}