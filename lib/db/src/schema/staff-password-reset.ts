import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { staffUsers } from "./membership";

export const staffPasswordResetTokens = pgTable(
  "staff_password_reset_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    staffUserId: uuid("staff_user_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex("staff_password_reset_tokens_hash_idx").on(table.tokenHash),
    staffCreated: index("staff_password_reset_tokens_staff_created_idx").on(
      table.staffUserId,
      table.createdAt,
    ),
  }),
);

export type StaffPasswordResetToken = typeof staffPasswordResetTokens.$inferSelect;