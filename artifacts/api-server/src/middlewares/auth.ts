import type { NextFunction, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { memberSessions, members, staffUsers } from "@workspace/db/schema";
import { findMemberSession } from "../server/member-auth";
import {
  clearMemberBrowserSessionCookie,
  getMemberBrowserSessionToken,
  isMemberBrowserMutationAllowed,
} from "../server/member-browser-session";
import type { TenantRequest } from "../server/request-context";

export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

declare module "express-session" {
  interface SessionData {
    staffUserId?: string;
    staffTenantId?: string;
    staffRole?: "platform_admin" | "owner" | "manager" | "staff";
    staffPasswordVersion?: number;
    /** Set when a platform administrator is looking at a business exactly as its owner sees it. */
    staffViewAs?: "owner";
  }
}

type MemberRequest = TenantRequest & {
  memberId?: string;
  member?: typeof members.$inferSelect;
  memberSession?: typeof memberSessions.$inferSelect;
  memberAuthMethod?: "bearer" | "cookie";
};
const roleRank = { staff: 1, manager: 2, owner: 3, platform_admin: 4 } as const;

export async function requireMember(
  req: MemberRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const match = /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(req.get("Authorization") ?? "");
  const browserToken = match ? undefined : getMemberBrowserSessionToken(req);
  const token = match?.[1] ?? browserToken;
  if (!token) {
    res.status(401).json({ error: "MEMBER_AUTH_REQUIRED", message: "Member authentication is required." });
    return;
  }
  const isMutation = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (
    browserToken &&
    isMutation &&
    !isMemberBrowserMutationAllowed(req)
  ) {
    res.status(403).json({
      error: "MEMBER_CSRF_REJECTED",
      message: "Member session requests must come from the signed-in site.",
    });
    return;
  }
  try {
    const session = await findMemberSession(token);
    if (!session) {
      if (browserToken) clearMemberBrowserSessionCookie(res);
      res.status(401).json({ error: "MEMBER_SESSION_INVALID", message: "The member session is invalid or expired." });
      return;
    }
    const member = await db.query.members.findFirst({
      where: and(eq(members.id, session.memberId), eq(members.tenantId, session.tenantId)),
    });
    if (!member) {
      if (browserToken) clearMemberBrowserSessionCookie(res);
      res.status(401).json({ error: "MEMBER_SESSION_INVALID", message: "The member session is invalid or expired." });
      return;
    }
    // Record activity at most every few minutes: the app polls, and a write on
    // every authenticated read adds load without telling us anything new.
    const now = new Date();
    if (!(session.lastUsedAt instanceof Date) || now.getTime() - session.lastUsedAt.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
      await db.update(memberSessions).set({ lastUsedAt: now }).where(eq(memberSessions.id, session.id));
    }
    req.memberId = member.id;
    req.member = member;
    req.memberSession = session;
    req.memberAuthMethod = browserToken ? "cookie" : "bearer";
    req.tenantId = session.tenantId;
    req.principal = { tenantId: session.tenantId };
    // The session is authoritative. No header/query tenant value is consulted.
    req.tenant = undefined;
    next();
  } catch (error) {
    req.log.error({ err: error }, "Member authentication lookup failed");
    res.status(500).json({ error: "AUTH_LOOKUP_FAILED", message: "Unable to authenticate this request." });
  }
}

const VIEW_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * `allowWhileViewingAsOwner` is only for the routes that start or end "View as owner"; every other
 * route treats a viewing platform administrator as a read-only owner.
 */
export function requireStaff(
  minRole: keyof typeof roleRank = "staff",
  allowUnscopedAdmin = false,
  { allowWhileViewingAsOwner = false }: { allowWhileViewingAsOwner?: boolean } = {},
) {
  return async (req: TenantRequest, res: Response, next: NextFunction): Promise<void> => {
    const staffUserId = req.session?.staffUserId;
    const tenantId = req.session?.staffTenantId;
    if (!staffUserId) {
      res.status(401).json({ error: "STAFF_AUTH_REQUIRED", message: "Staff authentication is required." });
      return;
    }
    try {
      const staff = await db.query.staffUsers.findFirst({
        where: and(eq(staffUsers.id, staffUserId), eq(staffUsers.active, true)),
      });
      if (!staff || roleRank[staff.role] < roleRank[minRole]) {
        res.status(403).json({ error: "STAFF_FORBIDDEN", message: "Insufficient staff permissions." });
        return;
      }
      const sessionPasswordVersion = req.session.staffPasswordVersion;
      if (
        (sessionPasswordVersion === undefined && staff.passwordVersion !== 0) ||
        (sessionPasswordVersion !== undefined &&
          sessionPasswordVersion !== staff.passwordVersion)
      ) {
        req.session.destroy(() => undefined);
        res.clearCookie("staff.sid");
        res.status(401).json({
          error: "STAFF_SESSION_INVALID",
          message: "Your session has expired. Sign in again.",
        });
        return;
      }
      if (sessionPasswordVersion === undefined) {
        req.session.staffPasswordVersion = staff.passwordVersion;
      }
      // Roles are mutable; the database is authoritative, not session state.
      req.session.staffRole = staff.role;
      if (req.session.staffViewAs && (staff.role !== "platform_admin" || !tenantId)) delete req.session.staffViewAs;
      if (req.session.staffViewAs === "owner" && !allowWhileViewingAsOwner) {
        // "View as owner": the platform administrator works exactly as the business owner would, with the
        // owner's pages and the owner's permissions, so they can make changes on the owner's behalf.
        // Tenvo-only tools stay out of reach until they exit, and every change is audit logged.
        if (roleRank.owner < roleRank[minRole]) {
          res.status(403).json({ error: "VIEW_AS_OWNER_ACTIVE", message: "You are viewing this business as its owner. Exit owner view to use Tenvo tools." });
          return;
        }
        req.session.staffRole = "owner";
        if (!VIEW_ONLY_METHODS.has(req.method) && tenantId) {
          res.on("finish", () => {
            if (res.statusCode >= 400) return;
            void pool.query(
              "INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details) VALUES($1,$2,'owner_view.change','tenant',$1,$3)",
              [tenantId, staffUserId, JSON.stringify({ method: req.method, path: req.originalUrl.split("?")[0], status: res.statusCode })],
            ).catch((err) => req.log.error({ err }, "Owner view audit failed"));
          });
        }
      }
      // A platform administrator may authenticate before choosing a tenant, but
      // only platform-admin-protected actions (the context switch) may use it.
      if (!tenantId) {
        if (staff.role !== "platform_admin" || (minRole !== "platform_admin" && !allowUnscopedAdmin)) {
          res.status(403).json({ error: "STAFF_TENANT_CONTEXT_REQUIRED", message: "Select a tenant context first." });
          return;
        }
        req.principal = { staffUserId };
        next();
        return;
      }
      if (staff.role !== "platform_admin" && staff.tenantId !== tenantId) {
        res.status(403).json({ error: "STAFF_FORBIDDEN", message: "Invalid staff tenant context." });
        return;
      }
      req.principal = { tenantId, staffUserId };
      req.tenantId = tenantId;
      next();
    } catch (error) {
      req.log.error({ err: error }, "Staff authentication lookup failed");
      res.status(500).json({ error: "AUTH_LOOKUP_FAILED", message: "Unable to authenticate this request." });
    }
  };
}

export type AuthenticatedMemberRequest = MemberRequest & { memberId: string; member: typeof members.$inferSelect };