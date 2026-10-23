#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const workspaceRoot = fileURLToPath(new URL("../../", import.meta.url));
const apiRoot = path.join(workspaceRoot, "artifacts/api-server");
const dbRoot = path.join(workspaceRoot, "lib/db");
const requireFromDb = createRequire(path.join(dbRoot, "package.json"));
const { Client } = requireFromDb("pg");
const requireFromApi = createRequire(path.join(apiRoot, "package.json"));
const serveSandbox = process.argv.includes("--serve");
const enableTapPassSandbox = process.argv.includes("--tappass-sandbox");
const servePort = Number(process.argv.find((arg) => arg.startsWith("--port="))?.slice("--port=".length) ?? "8080");
if (!Number.isInteger(servePort) || servePort < 1 || servePort > 65535) throw new Error("Invalid isolated preview port.");

const migrationDirectory = path.join(dbRoot, "migrations");
const fixedTestFiles = [
  "auth.integration.test.ts",
  "connected-member.integration.test.ts",
  "member-sms.integration.test.ts",
  "staff-password-reset.integration.test.ts",
  "entitlements.integration.test.ts",
  "phase4.integration.test.ts",
  "shift4-persistent.test.ts",
  "stripe-billing.integration.test.ts",
  "member-deletion.integration.test.ts",
  "stripe-billing.test.ts",
  "stripe-billing-route.test.ts",
  "stripe-client.test.ts",
  "stripe-webhook-boundary.test.ts",
  "stripe-merchant-boundary.test.ts",
  "shift4-auth.test.ts",
  "shift4-local.test.ts",
  "socials.integration.test.ts",
  "instagram.integration.test.ts",
  "instagram-privacy.integration.test.ts",
];

let childProcess;
let interruptedSignal;
let sourceUrl;
let tempUrl;

function parseDatabaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL URL.");
  }

  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("DATABASE_URL must use the postgres or postgresql protocol.");
  }
  if (!url.hostname || !url.pathname || url.pathname === "/") {
    throw new Error("DATABASE_URL must identify a PostgreSQL database.");
  }
  return url;
}

function redact(value) {
  let text = String(value);
  for (const raw of [sourceUrl, tempUrl]) {
    if (!raw) continue;
    text = text.split(raw.href).join("[redacted database URL]");
    for (const credential of [raw.username, raw.password]) {
      if (!credential) continue;
      let decoded = credential;
      try {
        decoded = decodeURIComponent(credential);
      } catch {
        // Keep the original URI-encoded credential for redaction.
      }
      for (const candidate of new Set([credential, decoded])) {
        if (candidate) text = text.split(candidate).join("[redacted]");
      }
    }
  }
  return text
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[redacted database URL]")
    .replace(/(?:sk|rk)_(?:test|live)_[A-Za-z0-9_]+|whsec_[A-Za-z0-9_]+/g, "[redacted Stripe credential]");
}

function signalExitCode(signal) {
  return signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1;
}

function onSignal(signal) {
  if (interruptedSignal) return;
  interruptedSignal = signal;
  console.error(`Received ${signal}; stopping child process and cleaning up the temporary database.`);
  childProcess?.kill("SIGTERM");
}

for (const signal of ["SIGINT", "SIGTERM", "SIGQUIT"]) {
  process.on(signal, () => onSignal(signal));
}

function assertNotInterrupted() {
  if (interruptedSignal) {
    throw new Error(`Verification interrupted by ${interruptedSignal}.`);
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

function run(command, args, { cwd, env, label }) {
  return new Promise((resolve, reject) => {
    assertNotInterrupted();
    console.log(`\n== ${label} ==`);
    const processHandle = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    childProcess = processHandle;
    forwardRedacted(processHandle.stdout, process.stdout);
    forwardRedacted(processHandle.stderr, process.stderr);

    processHandle.once("error", (error) => {
      childProcess = undefined;
      reject(new Error(`${label} could not start (${error.code ?? "spawn error"}).`));
    });
    processHandle.once("close", (code, signal) => {
      childProcess = undefined;
      if (interruptedSignal) {
        reject(new Error(`Verification interrupted by ${interruptedSignal}.`));
      } else if (code !== 0) {
        reject(new Error(`${label} failed with exit code ${code ?? "unknown"}${signal ? ` (${signal})` : ""}.`));
      } else {
        resolve();
      }
    });
  });
}

async function listSuites() {
  const files = (await readdir(path.join(apiRoot, "test")))
    .filter((file) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file));
  const selected = new Set(fixedTestFiles.filter((file) => files.includes(file)));
  const clubFiles = files.filter((file) => /club/i.test(file));
  for (const file of clubFiles) selected.add(file);

  const missing = fixedTestFiles.filter((file) => !files.includes(file));
  if (missing.length) {
    console.log(`Optional related suites not present: ${missing.join(", ")}`);
  }
  if (clubFiles.length === 0) {
    console.log("No club-specific test file is present yet; club suite discovery will include it automatically when added.");
  } else {
    console.log(`Discovered club suites: ${clubFiles.join(", ")}`);
  }

  const requested = process.argv
    .filter(arg => arg.startsWith("--suite="))
    .map(arg => arg.slice("--suite=".length));
  for (const file of requested) {
    if (!selected.has(file)) throw new Error("Requested verification suite is not in the approved isolated suite list.");
  }
  return requested.length ? [...new Set(requested)].sort() : [...selected].sort();
}

async function applyRawSqlMigrations(client) {
  const files = (await readdir(migrationDirectory))
    .filter((file) => file.endsWith(".sql"))
    .sort();

  console.log(`Applying ${files.length} raw-SQL migration files to the temporary database.`);
  for (const file of files) {
    assertNotInterrupted();
    const sql = await readFile(path.join(migrationDirectory, file), "utf8");
    try {
      await client.query(sql);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? ` (PostgreSQL ${error.code})`
        : "";
      throw new Error(`Raw-SQL migration ${file} failed${code}.`);
    }
  }
}

async function forceDropDatabase(adminClient, databaseName) {
  try {
    await adminClient.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } catch (error) {
    // PostgreSQL versions before 13 do not support DROP DATABASE ... WITH (FORCE).
    if (error?.code !== "42601" && error?.code !== "0A000") throw error;
    await adminClient.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [databaseName],
    );
    await adminClient.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  }
}

async function main() {
  if (process.env.NODE_ENV === "production" || process.env.REPLIT_DEPLOYMENT === "1") {
    throw new Error("Isolated club verification is disabled in production; no database was changed.");
  }
  if (enableTapPassSandbox) {
    if (!serveSandbox) {
      throw new Error("--tappass-sandbox requires --serve; test suites never receive real credentials.");
    }
    if (!/^(sk|rk)_test_[A-Za-z0-9_]+$/.test(process.env.TENVO_TAPPASS_SANDBOX_SECRET_KEY ?? "") ||
        !/^whsec_[A-Za-z0-9_]+$/.test(process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET ?? "")) {
      throw new Error("Explicit sandbox preview requires complete TapPass test and webhook credentials.");
    }
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required; no database was changed.");
  }

  sourceUrl = parseDatabaseUrl(process.env.DATABASE_URL);
  const adminUrl = new URL(sourceUrl.href);
  adminUrl.pathname = "/postgres";
  const databaseName = `tenvo_club_test_${randomUUID().replaceAll("-", "")}`;
  const tempConnectionUrl = new URL(sourceUrl.href);
  tempConnectionUrl.pathname = `/${databaseName}`;
  tempUrl = tempConnectionUrl;

  const adminClient = new Client({ connectionString: adminUrl.href });
  let databaseCreated = false;
  let exitCode = 0;

  try {
    await adminClient.connect();
    assertNotInterrupted();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    databaseCreated = true;
    console.log(`Created isolated temporary database ${databaseName}.`);

    const testFiles = await listSuites();
    if (testFiles.length === 0) {
      throw new Error("No related integration test files were found.");
    }

    const childEnv = { ...process.env, DATABASE_URL: tempConnectionUrl.href, NODE_ENV: "test" };
    // The billing integration suite injects a fake Stripe client. Strip all
    // inherited Stripe credentials/config so no accidental external API call is possible.
    for (const key of Object.keys(childEnv)) {
      if (/^STRIPE_|^TENVO_TAPPASS_|^TENVO_INSTAGRAM_|RESEND|TWILIO|REPL_IDENTITY|WEB_REPL_RENEWAL|REPLIT_CONNECTORS_HOSTNAME/i.test(key)) delete childEnv[key];
    }
    childEnv.PGAPPNAME = "tenvo-isolated-club-verification";

    await run("pnpm", ["run", "push"], {
      cwd: dbRoot,
      env: childEnv,
      label: "Push current Drizzle schema to the disposable database",
    });

    const migrationClient = new Client({ connectionString: tempConnectionUrl.href });
    try {
      await migrationClient.connect();
      await applyRawSqlMigrations(migrationClient);
    } finally {
      await migrationClient.end();
    }

    assertNotInterrupted();
    const testEnv = {
      ...childEnv,
      CONNECTED_MEMBER_TEST_DATABASE: "true",
      MEMBER_SMS_TEST_DATABASE: "true",
      SHIFT4_TEST_DATABASE: "true",
    };
    for (const file of testFiles) {
      const source = await readFile(path.join(apiRoot, "test", file), "utf8");
      for (const [, flag] of source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*_TEST_DATABASE)\s*===\s*["']true["']/g)) {
        testEnv[flag] = "true";
      }
    }

    if (!serveSandbox) {
      await run("pnpm", ["exec", "vitest", "run", "--maxWorkers=1", ...testFiles.map((file) => `test/${file}`)], {
        cwd: apiRoot,
        env: testEnv,
        label: `Run ${testFiles.length} club, billing, auth, membership, and points suites`,
      });
    } else {
      const seed = new Client({ connectionString: tempConnectionUrl.href });
      try {
        await seed.connect();
        const bcrypt = requireFromApi("bcryptjs");
        const passwordHash = await bcrypt.hash("Synthetic-Club-Test-Only-2026", 10);
        const tenant = (await seed.query("INSERT INTO tenants(slug,name,operating_mode) VALUES('hammer-burger','Isolated Hammer Club','club') RETURNING id")).rows[0].id;
        await seed.query("INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES($1,'club-owner@example.test','Test Owner','owner',$2),($1,'club-staff@example.test','Test Staff','staff',$2)", [tenant, passwordHash]);
        const member = (await seed.query("INSERT INTO members(tenant_id,name,email,phone) VALUES($1,'Synthetic Club Member','club-member@example.test','7145550107') RETURNING id", [tenant])).rows[0].id;
        const legacyPlan = (await seed.query("INSERT INTO plans(tenant_id,program,name,price_cents,billing_cadence,benefits) VALUES($1,'loyalty','Mug Club',0,'monthly','[]') RETURNING id", [tenant])).rows[0].id;
        const legacyMember = (await seed.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Legacy Free Preview Member','legacy-free@example.test') RETURNING id", [tenant])).rows[0].id;
        await seed.query("INSERT INTO memberships(tenant_id,member_id,plan_id,status,payment_source,current_period_start,current_period_end) VALUES($1,$2,$3,'active','comp',now()-interval '1 day',now()+interval '29 days')", [tenant, legacyMember, legacyPlan]);
        // Execute the real installer only in this disposable DB. This leaves the
        // synthetic legacy plan/membership unchanged and seeds the exact paid
        // definitions, so preview readiness and idempotent installation are real.
        await run("pnpm", ["--filter", "@workspace/scripts", "exec", "tsx", "-e",
          `import { installHammerClubTiers } from '../artifacts/api-server/src/server/services/club-tiers.ts'; (async () => { await installHammerClubTiers(${JSON.stringify(tenant)}); })().then(() => process.exit(0)).catch(() => { console.error('Isolated paid template installation failed.'); process.exit(1); });`,
        ], { cwd: workspaceRoot, env: childEnv, label: "Install exact paid templates in the isolated preview only" });
        const plan = (await seed.query("SELECT id FROM plans WHERE tenant_id=$1 AND name='Mug Club (Paid)'", [tenant])).rows[0].id;
        await seed.query("INSERT INTO memberships(tenant_id,member_id,plan_id,status,payment_source,current_period_start,current_period_end) VALUES($1,$2,$3,'active','stripe',now()-interval '1 day',now()+interval '29 days')", [tenant, member, plan]);
        await seed.query("INSERT INTO member_identifiers(tenant_id,member_id,lookup_code,qr_token) VALUES($1,$2,'0007',$3)", [tenant, member, randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "")]);
        await seed.query("INSERT INTO events(tenant_id,title,start_at,end_at) VALUES($1,'Synthetic Popup',now()-interval '1 hour',now()+interval '4 hours'),($1,'Second Synthetic Popup',now(),now()+interval '6 hours')", [tenant]);
      } finally {
        await seed.end();
      }
      const sandboxOrigin = process.env.REPLIT_DEV_DOMAIN
        ? `https://${process.env.REPLIT_DEV_DOMAIN}`
        : `http://127.0.0.1:${servePort}`;
      const sandboxEnv = {
        ...childEnv,
        NODE_ENV: "development",
        PORT: String(servePort),
        RUN_SEED_ON_BOOT: "false",
        DEV_ECHO_AUTH_CODE: "true",
        SHIFT4_ENABLED: "false",
        STRIPE_BILLING_TEST_MODE: "true",
        APP_BASE_URL: sandboxOrigin,
        ADMIN_BASE_URL: sandboxOrigin,
        API_BASE_URL: sandboxOrigin,
      };
      // Remove delivery credentials/connector identity so synthetic sign-in cannot
      // send email/SMS or retrieve a real external-service credential.
      for (const key of Object.keys(sandboxEnv)) {
        if (/RESEND|TWILIO|REPL_IDENTITY|WEB_REPL_RENEWAL|REPLIT_CONNECTORS_HOSTNAME/.test(key)) delete sandboxEnv[key];
      }
      if (enableTapPassSandbox) {
        // These are the only external-service credentials permitted, and only
        // after the disposable database and synthetic tenant have been created.
        // The application's account gate verifies the selected platform on use.
        sandboxEnv.TENVO_TAPPASS_SANDBOX_SECRET_KEY = process.env.TENVO_TAPPASS_SANDBOX_SECRET_KEY;
        sandboxEnv.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET = process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET;
        console.log("Explicit TapPass test billing enabled in disposable preview; email/SMS remain disabled.");
      }
      await run("node", ["--enable-source-maps", "./dist/index.mjs"], {
        cwd: apiRoot,
        env: sandboxEnv,
        label: `Serve isolated club sandbox on port ${servePort} (stop process to drop database)`,
      });
    }
  } catch (error) {
    exitCode = interruptedSignal ? signalExitCode(interruptedSignal) : 1;
    console.error(redact(error instanceof Error ? error.message : "Verification failed."));
  } finally {
    if (databaseCreated) {
      try {
        await forceDropDatabase(adminClient, databaseName);
        console.log(`Force-dropped temporary database ${databaseName}.`);
      } catch (error) {
        exitCode = 1;
        const code = error && typeof error === "object" && "code" in error
          ? ` (PostgreSQL ${error.code})`
          : "";
        console.error(`CRITICAL: could not force-drop temporary database ${databaseName}${code}.`);
      }
    }
    await adminClient.end().catch(() => {});
  }

  if (interruptedSignal) exitCode = signalExitCode(interruptedSignal);
  process.exitCode = exitCode;
}

main().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : "Verification failed."));
  process.exitCode = 1;
});