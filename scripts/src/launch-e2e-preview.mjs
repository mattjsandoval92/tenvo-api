#!/usr/bin/env node

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const workspaceRoot = fileURLToPath(new URL("../../", import.meta.url));
const apiRoot = path.join(workspaceRoot, "artifacts/api-server");
const dbRoot = path.join(workspaceRoot, "lib/db");
const requireFromDb = createRequire(path.join(dbRoot, "package.json"));
const { Client } = requireFromDb("pg");

const pinnedDatabase = "tenvo_club_test_6a5b22e9f27a4252aa0747f77b9a5bdb";
const enableTapPassSandbox = process.argv.includes("--tappass-sandbox");
let databaseUrl;
let childProcess;
let interruptedSignal;

function redact(value) {
  let text = String(value);
  if (databaseUrl) {
    text = text.split(databaseUrl.href).join("[redacted database URL]");
    for (const raw of [databaseUrl.username, databaseUrl.password]) {
      if (!raw) continue;
      let decoded = raw;
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        // Keep the original URI-encoded value for redaction.
      }
      for (const candidate of new Set([raw, decoded])) {
        if (candidate) text = text.split(candidate).join("[redacted]");
      }
    }
  }
  return text
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[redacted database URL]")
    .replace(/(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9_]+|whsec_[A-Za-z0-9_]+/g, "[redacted Stripe credential]");
}

function assertSafeRuntime() {
  if (
    process.env.NODE_ENV === "production" ||
    ["1", "true"].includes((process.env.REPLIT_DEPLOYMENT ?? "").toLowerCase())
  ) {
    throw new Error("Pinned club preview is disabled in production.");
  }

  for (const [name, value] of Object.entries(process.env)) {
    if (/^(?:STRIPE_|TENVO_TAPPASS_)/i.test(name) && /^(?:sk|rk|pk)_live_/i.test(value ?? "")) {
      throw new Error("Pinned club preview refuses live Stripe credentials.");
    }
  }

  if (!enableTapPassSandbox) {
    throw new Error("Pinned club preview requires the explicit --tappass-sandbox option.");
  }
  if (!/^(?:sk|rk)_test_[A-Za-z0-9_]+$/.test(process.env.TENVO_TAPPASS_SANDBOX_SECRET_KEY ?? "")) {
    throw new Error("Pinned club preview requires a complete TapPass test-mode key.");
  }
  if (!/^whsec_[A-Za-z0-9_]+$/.test(process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET ?? "")) {
    throw new Error("Pinned club preview requires the configured TapPass sandbox webhook secret.");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required; no database was changed.");
  }
}

function previewPort() {
  const requested = process.argv.find((arg) => arg.startsWith("--port="))?.slice("--port=".length)
    ?? process.env.PORT;
  const port = Number(requested);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  return port;
}

function pinnedConnectionUrl() {
  let url;
  try {
    url = new URL(process.env.DATABASE_URL);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL URL.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("DATABASE_URL must use the postgres or postgresql protocol.");
  }
  if (!url.hostname || !url.pathname || url.pathname === "/") {
    throw new Error("DATABASE_URL must identify a PostgreSQL server.");
  }
  url.pathname = `/${pinnedDatabase}`;
  databaseUrl = url;
  return url;
}

async function verifyPinnedDatabase() {
  const client = new Client({
    connectionString: databaseUrl.href,
    application_name: "tenvo-pinned-preview-preflight",
  });
  try {
    await client.connect();
    await client.query("SET default_transaction_read_only = on");
    const result = await client.query(`
      SELECT
        current_database() AS database_name,
        EXISTS (
          SELECT 1
          FROM tenants
          WHERE slug = 'hammer-burger' AND operating_mode = 'club'
        ) AS has_hammer_club,
        EXISTS (
          SELECT 1
          FROM memberships m
          JOIN tenants t ON t.id = m.tenant_id
          WHERE t.slug = 'hammer-burger'
            AND m.status = 'active'
            AND m.payment_source = 'stripe'
        ) AS has_active_paid_membership,
        EXISTS (
          SELECT 1
          FROM webhook_events
          WHERE type = 'invoice.paid'
        ) AS has_paid_invoice_event
    `);
    const identity = result.rows[0];
    if (
      identity?.database_name !== pinnedDatabase ||
      identity.has_hammer_club !== true ||
      identity.has_active_paid_membership !== true ||
      identity.has_paid_invoice_event !== true
    ) {
      throw new Error("Pinned database identity or required paid-membership evidence did not match.");
    }
  } finally {
    await client.end().catch(() => {});
  }
}

function forwardRedacted(stream, destination) {
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) destination.write(`${redact(line)}\n`);
  });
  stream.on("end", () => {
    if (pending) destination.write(redact(pending));
  });
}

function signalExitCode(signal) {
  return signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1;
}

function onSignal(signal) {
  if (interruptedSignal) return;
  interruptedSignal = signal;
  console.error(`Received ${signal}; stopping the API process. No database cleanup is performed.`);
  childProcess?.kill("SIGTERM");
}

async function main() {
  assertSafeRuntime();
  const port = previewPort();
  pinnedConnectionUrl();
  await verifyPinnedDatabase();

  const origin = process.env.REPLIT_DEV_DOMAIN
    ? `https://${process.env.REPLIT_DEV_DOMAIN}`
    : `http://127.0.0.1:${port}`;
  const childEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl.href,
    NODE_ENV: "development",
    PORT: String(port),
    RUN_SEED_ON_BOOT: "false",
    DEV_ECHO_AUTH_CODE: "true",
    SHIFT4_ENABLED: "false",
    STRIPE_BILLING_TEST_MODE: "true",
    APP_BASE_URL: origin,
    ADMIN_BASE_URL: origin,
    API_BASE_URL: origin,
    PGAPPNAME: "tenvo-pinned-club-preview",
  };

  for (const key of Object.keys(childEnv)) {
    if (
      (/^STRIPE_/i.test(key) && key !== "STRIPE_BILLING_TEST_MODE") ||
      /RESEND|TWILIO|REPL_IDENTITY|WEB_REPL_RENEWAL|REPLIT_CONNECTORS_HOSTNAME/i.test(key)
    ) {
      delete childEnv[key];
    }
  }
  childEnv.TENVO_NATIVE_PREVIEW_RETURN_URL = "exp://brvan08-mattjsandoval-8081.exp.direct/--/checkout-return";
  childEnv.TENVO_TAPPASS_SANDBOX_SECRET_KEY = process.env.TENVO_TAPPASS_SANDBOX_SECRET_KEY;
  childEnv.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET = process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET;

  console.log(`Verified pinned synthetic database ${pinnedDatabase}; starting API on port ${port}.`);
  console.log("Database creation, seeding, migrations, and cleanup are disabled in this launcher.");

  for (const signal of ["SIGINT", "SIGTERM", "SIGQUIT"]) {
    process.on(signal, () => onSignal(signal));
  }

  const processHandle = spawn(path.join(workspaceRoot, "scripts/node_modules/.bin/tsx"), ["./src/e2e-only.ts"], {
    cwd: apiRoot,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  childProcess = processHandle;
  forwardRedacted(processHandle.stdout, process.stdout);
  forwardRedacted(processHandle.stderr, process.stderr);

  processHandle.once("error", (error) => {
    childProcess = undefined;
    console.error(`API process could not start (${error.code ?? "spawn error"}).`);
    process.exitCode = 1;
  });
  processHandle.once("close", (code, signal) => {
    childProcess = undefined;
    process.exitCode = interruptedSignal
      ? signalExitCode(interruptedSignal)
      : code ?? (signal ? 1 : 0);
  });
}

main().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : "Pinned club preview failed."));
  process.exitCode = 1;
});