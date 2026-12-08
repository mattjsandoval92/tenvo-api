export type { PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// pg defaults to 10 connections and waits forever for a free one. Allow more
// headroom for polling clients, and fail a request after a few seconds instead
// of hanging it when the database is saturated.
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: positiveInt(process.env.DB_POOL_MAX, 20),
  connectionTimeoutMillis: positiveInt(process.env.DB_POOL_CONNECT_TIMEOUT_MS, 5000),
  idleTimeoutMillis: positiveInt(process.env.DB_POOL_IDLE_TIMEOUT_MS, 30000),
});
export const db = drizzle(pool, { schema });

export * from "./schema";
