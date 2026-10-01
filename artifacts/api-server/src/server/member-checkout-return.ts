import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const RETURN_STATE_TTL_MS = 20 * 60 * 1000;
const SIGNING_CONTEXT = "tenvo-member-checkout-return-v1";

export type CheckoutReturnBinding = {
  sessionId: string;
  tenantId: string;
  memberId: string;
  expiresAt: Date;
};

type CheckoutReturnClaims = {
  version: 1;
  sessionId: string;
  tenantId: string;
  memberId: string;
  expiresAt: number;
  nonce: string;
};

function signingSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret) return secret;
  throw new Error("SESSION_SECRET must be configured to sign checkout return state.");
}

function signature(encodedClaims: string): Buffer {
  return createHmac("sha256", signingSecret())
    .update(`${SIGNING_CONTEXT}.${encodedClaims}`)
    .digest();
}

export function createMemberCheckoutReturnState(
  session: CheckoutReturnBinding,
  now = Date.now(),
): string {
  const expiresAt = Math.min(now + RETURN_STATE_TTL_MS, session.expiresAt.getTime());
  if (expiresAt <= now) {
    throw new Error("The member session is not valid for checkout return.");
  }
  const claims: CheckoutReturnClaims = {
    version: 1,
    sessionId: session.sessionId,
    tenantId: session.tenantId,
    memberId: session.memberId,
    expiresAt,
    nonce: randomBytes(16).toString("base64url"),
  };
  const encodedClaims = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${encodedClaims}.${signature(encodedClaims).toString("base64url")}`;
}

export function matchesMemberCheckoutReturnState(
  state: unknown,
  session: CheckoutReturnBinding,
  now = Date.now(),
): boolean {
  if (typeof state !== "string" || state.length > 4096) return false;
  const [encodedClaims, encodedSignature, extra] = state.split(".");
  if (!encodedClaims || !encodedSignature || extra !== undefined) return false;
  let receivedSignature: Buffer;
  let claims: CheckoutReturnClaims;
  try {
    receivedSignature = Buffer.from(encodedSignature, "base64url");
    claims = JSON.parse(
      Buffer.from(encodedClaims, "base64url").toString("utf8"),
    ) as CheckoutReturnClaims;
  } catch {
    return false;
  }
  if (receivedSignature.length !== 32 ||
      receivedSignature.toString("base64url") !== encodedSignature) return false;
  const expectedSignature = signature(encodedClaims);
  if (!timingSafeEqual(receivedSignature, expectedSignature)) return false;

  return (
    claims.version === 1 &&
    typeof claims.sessionId === "string" &&
    typeof claims.tenantId === "string" &&
    typeof claims.memberId === "string" &&
    typeof claims.expiresAt === "number" &&
    Number.isSafeInteger(claims.expiresAt) &&
    typeof claims.nonce === "string" &&
    /^[A-Za-z0-9_-]{22}$/.test(claims.nonce) &&
    claims.expiresAt > now &&
    claims.expiresAt <= session.expiresAt.getTime() &&
    claims.sessionId === session.sessionId &&
    claims.tenantId === session.tenantId &&
    claims.memberId === session.memberId
  );
}