import { randomBytes, randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, memberIdentifiers } from "@workspace/db";

const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];

export class MemberCodeCapacityExhaustedError extends Error {
  readonly code = "MEMBER_CODE_CAPACITY_EXHAUSTED";
  readonly status = 409;

  constructor() {
    super("No member identification codes are available for this tenant.");
    this.name = "MemberCodeCapacityExhaustedError";
  }
}

export class IdentificationMemberNotFoundError extends Error {
  constructor() {
    super("The authenticated member could not be found.");
    this.name = "IdentificationMemberNotFoundError";
  }
}

export type MemberIdentification = {
  lookupCode: string;
  qrToken: string;
};

/**
 * Allocates an identifier while holding the member row and tenant allocator
 * locks. Identifiers are tombstoned on member deletion and are never recycled.
 */
export async function getOrCreateMemberIdentification(
  tenantId: string,
  memberId: string,
): Promise<MemberIdentification> {
  return db.transaction(async (tx) => {
    const member = await tx.execute(sql`
      SELECT id FROM members
      WHERE id = ${memberId} AND tenant_id = ${tenantId}
      FOR UPDATE
    `);
    if (!rows(member)[0]) throw new IdentificationMemberNotFoundError();

    const existing = await tx.execute(sql`
      SELECT lookup_code, qr_token
      FROM member_identifiers
      WHERE tenant_id = ${tenantId} AND member_id = ${memberId}
      LIMIT 1
    `);
    const assigned = rows<{ lookup_code: string; qr_token: string }>(existing)[0];
    if (assigned) {
      return { lookupCode: assigned.lookup_code, qrToken: assigned.qr_token };
    }

    // Serializes code selection per tenant, while the row lock above prevents
    // multiple identifiers being issued for the same member.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${tenantId}))`,
    );

    let lookupCode: string | undefined;
    const probeStart = randomInt(10_000);
    for (let offset = 0; offset < 32; offset += 1) {
      const candidate = String((probeStart + offset) % 10_000).padStart(4, "0");
      const occupied = await tx.execute(sql`
        SELECT 1 FROM member_identifiers
        WHERE tenant_id = ${tenantId} AND lookup_code = ${candidate}
        LIMIT 1
      `);
      if (!rows(occupied)[0]) {
        lookupCode = candidate;
        break;
      }
    }

    if (!lookupCode) {
      const available = await tx.execute(sql`
        SELECT lpad(candidate::text, 4, '0') AS code
        FROM generate_series(0, 9999) AS series(candidate)
        WHERE NOT EXISTS (
          SELECT 1 FROM member_identifiers i
          WHERE i.tenant_id = ${tenantId}
            AND i.lookup_code = lpad(candidate::text, 4, '0')
        )
        ORDER BY candidate
        LIMIT 1
      `);
      lookupCode = rows<{ code: string }>(available)[0]?.code;
    }
    if (lookupCode === undefined) throw new MemberCodeCapacityExhaustedError();

    const qrToken = randomBytes(32).toString("base64url");
    const [created] = await tx
      .insert(memberIdentifiers)
      .values({ tenantId, memberId, lookupCode, qrToken })
      .returning({ lookupCode: memberIdentifiers.lookupCode });
    if (!created) throw new Error("Member identifier allocation failed.");
    return { lookupCode: created.lookupCode, qrToken };
  });
}