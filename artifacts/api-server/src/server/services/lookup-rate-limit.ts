import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { clubLookupRateLimits, db } from "@workspace/db";

/* Staff member lookups by short code or scanned card, 20 a minute per staff member and per IP.
   Shared by club check-in and points lookup so a 4-digit code can't be guessed by switching screens. */
const lookupLimit = 20;
const lookupWindowMs = 60_000;

function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function consumeLookupAttempt(
  tenantId: string,
  staffUserId: string,
  ipAddress: string,
): Promise<boolean> {
  const windowStartedAt = new Date(
    Math.floor(Date.now() / lookupWindowMs) * lookupWindowMs,
  );
  return db.transaction(async (tx) => {
    const counts = await tx
      .insert(clubLookupRateLimits)
      .values([
        {
          tenantId,
          scope: "staff",
          keyHash: hashKey(`${tenantId}:staff:${staffUserId}`),
          windowStartedAt,
          count: 1,
        },
        {
          tenantId,
          scope: "ip",
          keyHash: hashKey(`${tenantId}:ip:${ipAddress}`),
          windowStartedAt,
          count: 1,
        },
      ])
      .onConflictDoUpdate({
        target: [
          clubLookupRateLimits.tenantId,
          clubLookupRateLimits.scope,
          clubLookupRateLimits.keyHash,
          clubLookupRateLimits.windowStartedAt,
        ],
        set: { count: sql`${clubLookupRateLimits.count} + 1` },
      })
      .returning({ count: clubLookupRateLimits.count });
    return counts.length === 2 && counts.every(({ count }) => count <= lookupLimit);
  });
}
