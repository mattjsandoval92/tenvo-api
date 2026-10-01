import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Request, Response } from "express";
import { db } from "@workspace/db";
import { memberSessions } from "@workspace/db/schema";
import { tokenHash } from "./member-auth";

export const MEMBER_BROWSER_SESSION_COOKIE = "tenvo.member.sid";
export const MEMBER_BROWSER_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const COOKIE_PATH = "/api";

function cookieOptions(req: Request) {
  const localHttp = !req.secure && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(req.hostname);
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || !localHttp,
    sameSite: "lax" as const,
    path: COOKIE_PATH,
  };
}

/**
 * Exchange a successfully authenticated API session for a separate, short-lived
 * browser session. The cookie value is random and only its hash is persisted.
 */
export async function setMemberBrowserSessionCookie(
  res: Response,
  bearerToken: string,
): Promise<void> {
  const browserToken = randomBytes(32).toString("base64url");
  const sourceTokenHash = tokenHash(bearerToken);
  const expiresAt = await db.transaction(async (tx) => {
    const [sourceSession] = await tx
      .select()
      .from(memberSessions)
      .where(and(
        eq(memberSessions.tokenHash, sourceTokenHash),
        gt(memberSessions.expiresAt, new Date()),
        isNull(memberSessions.revokedAt),
      ))
      .limit(1)
      .for("update");
    if (!sourceSession) throw new Error("The authenticated member session expired.");

    const now = Date.now();
    const browserExpiresAt = new Date(
      Math.min(now + MEMBER_BROWSER_SESSION_TTL_MS, sourceSession.expiresAt.getTime()),
    );
    if (browserExpiresAt.getTime() <= now) {
      throw new Error("The authenticated member session expired.");
    }
    await tx.insert(memberSessions).values({
      tenantId: sourceSession.tenantId,
      memberId: sourceSession.memberId,
      tokenHash: tokenHash(browserToken),
      expiresAt: browserExpiresAt,
      deviceLabel: "Member browser session",
    });
    await tx.update(memberSessions)
      .set({ revokedAt: new Date(now) })
      .where(eq(memberSessions.id, sourceSession.id));
    return browserExpiresAt;
  });
  res.cookie(MEMBER_BROWSER_SESSION_COOKIE, browserToken, {
    ...cookieOptions(res.req),
    expires: expiresAt,
  });
}

export function clearMemberBrowserSessionCookie(res: Response): void {
  res.clearCookie(MEMBER_BROWSER_SESSION_COOKIE, cookieOptions(res.req));
}

export function getMemberBrowserSessionToken(req: Request): string | undefined {
  const token = req.cookies?.[MEMBER_BROWSER_SESSION_COOKIE];
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token)
    ? token
    : undefined;
}

/**
 * Browser-cookie mutations are same-origin only. SameSite=Lax protects ordinary
 * cross-site requests; these checks also reject cross-site fetches and
 * same-site sibling origins when the browser supplies its request metadata.
 */
export function isMemberBrowserMutationAllowed(req: Request): boolean {
  if (req.get("sec-fetch-site") === "cross-site") return false;
  const origin = req.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === `${req.protocol}://${req.get("host")}`;
  } catch {
    return false;
  }
}