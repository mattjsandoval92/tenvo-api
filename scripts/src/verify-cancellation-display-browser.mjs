#!/usr/bin/env node
// Browser-only display regression check, scoped to the running, disposable
// synthetic Hammer preview. Does not use Stripe or mutate normal data.
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const apiRoot = path.join(root, "artifacts/api-server");
const requireFromDb = createRequire(path.join(root, "lib/db/package.json"));
const { Client } = requireFromDb("pg");
const tenantSlug = "hammer-burger";
const syntheticEmail = `cancellation-display-${randomUUID()}@example.test`;
const chromiumPath = process.env.CHROMIUM_PATH || "/repl/tools/bin/chromium";
let browser;
let socket;
let db;
let fixture;
let browserProfile;
let requestId = 0;
let pageSessionId;
let pageReloadNumber = 0;
const pending = new Map();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function readDisposablePreviewDatabaseUrl() {
  assert(process.env.NODE_ENV !== "production" && process.env.REPLIT_DEPLOYMENT !== "1",
    "Refusing to run in production.");
  const origin = process.env.REPLIT_DEV_DOMAIN;
  assert(origin && !/\.replit\.app$/i.test(origin), "A development preview domain is required.");
  const processes = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
  const matches = [];
  for (const line of processes.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match || !match[2].includes("./dist/index.mjs")) continue;
    try {
      if (path.resolve(readlinkSync(`/proc/${match[1]}/cwd`)) !== apiRoot) continue;
      const entries = readFileSync(`/proc/${match[1]}/environ`, "utf8").split("\0");
      const value = entries.find((entry) => entry.startsWith("DATABASE_URL="))?.slice("DATABASE_URL=".length);
      if (value) matches.push(value);
    } catch { /* A process may have exited while the list was read. */ }
  }
  assert(matches.length === 1, "Could not uniquely identify the running preview database.");
  const parsed = new URL(matches[0]);
  const name = decodeURIComponent(parsed.pathname.slice(1));
  assert(/^tenvo_club_test_[a-f0-9]+$/i.test(name),
    "Refusing to change a database outside the disposable preview namespace.");
  return matches[0];
}

async function cdp(method, params = {}, sessionId) {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Browser command timed out: ${method}`));
    }, 30_000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      message.error ? reject(new Error(`Browser command failed: ${method} (${message.error.message})`)) : resolve(message.result);
    });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

function openTarget() {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Browser connection timed out.")), 15_000);
    socket = new WebSocket(browser.debuggerUrl);
    socket.onopen = () => { clearTimeout(timeout); resolve(); };
    socket.onerror = () => { clearTimeout(timeout); reject(new Error("Browser connection failed.")); };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id) pending.get(message.id)?.(message);
    };
  });
}

async function evaluate(expression, awaitPromise = true) {
  const response = await cdp("Runtime.evaluate", {
    expression, awaitPromise, returnByValue: true, userGesture: true,
  }, pageSessionId);
  assert(!response.exceptionDetails, "Member page browser script failed.");
  return response.result?.value;
}

async function waitForPage() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const state = await evaluate("document.readyState");
    if (state === "complete" || state === "interactive") return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Member page did not finish loading.");
}

async function memberCard() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const value = await evaluate(`(() => {
      const card = document.querySelector(".club-card");
      if (!card || card.textContent.includes("Loading card")) return null;
      return {
        text: card.innerText,
        status: card.querySelectorAll(".pill")[1]?.textContent?.trim() ?? "",
        schedule: card.querySelector('[data-testid="scheduled-cancellation"]')?.innerText ?? "",
        date: card.querySelector('[data-testid="scheduled-cancellation"] time')?.getAttribute("datetime")
          ?? card.querySelector(".muted time")?.getAttribute("datetime") ?? null,
        actionDisabled: [...document.querySelectorAll(".inline-form button")].find((button) =>
          button.textContent.includes("Cancellation scheduled") || button.textContent.includes("Cancel at period end"))?.disabled ?? false,
        action: [...document.querySelectorAll(".inline-form button")].map((button) => button.textContent.trim()).find((text) =>
          text.includes("Cancellation scheduled") || text.includes("Cancel at period end")) ?? "",
      };
    })()`);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Member card did not render.");
}

async function reloadAndCheck(expectedStatus, scheduled, expectedPaidThrough) {
  const reloadNumber = ++pageReloadNumber;
  await cdp("Page.navigate", {
    url: `https://${process.env.REPLIT_DEV_DOMAIN}/admin/?member=1&tenant=${tenantSlug}&display_verification=${reloadNumber}`,
  }, pageSessionId);
  let loaded = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    loaded = await evaluate(`location.search.includes("display_verification=${reloadNumber}") && document.readyState === "complete"`, false);
    if (loaded) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert(loaded, "Member page did not finish its full-document reload.");
  const card = await memberCard();
  assert(card.status === expectedStatus, `Expected ${expectedStatus} membership state in member card.`);
  if (expectedStatus === "active") {
    if (scheduled) {
      assert(card.schedule.includes("Cancellation scheduled."), "Scheduled cancellation notice did not survive reload.");
      assert(card.schedule.includes("Paid-through date:"), "Paid-through label is missing.");
      assert(card.date === expectedPaidThrough, "Displayed paid-through date differs from authoritative membership state.");
      assert(card.schedule.includes("You keep membership access until that date."),
        "Active scheduled membership does not explain access through the paid period.");
      assert(card.action === "Cancellation scheduled" && card.actionDisabled,
        "Member can repeat an already scheduled cancellation.");
    } else {
      assert(!card.schedule.includes("Cancellation scheduled."),
        "A non-scheduled active membership displays a stale cancellation notice.");
      assert(card.action === "Cancel at period end" && !card.actionDisabled,
        "Original active fixture did not return to its prior unscheduled state.");
    }
  } else {
    assert(!card.schedule.includes("You keep membership access until that date."),
      "Inactive membership is incorrectly shown with active paid access.");
    if (scheduled) {
      assert(card.schedule.includes("Membership access is not active."),
        "Non-active scheduled membership does not clearly say access is inactive.");
    }
    assert(card.action !== "Cancel at period end" || card.actionDisabled,
      `Non-active ${expectedStatus} membership appears eligible for period-end cancellation (action "${card.action}", disabled=${card.actionDisabled}).`);
  }
  return card;
}

try {
  assert(process.env.REPLIT_DEV_DOMAIN, "REPLIT_DEV_DOMAIN is unavailable.");
  const databaseUrl = await readDisposablePreviewDatabaseUrl();
  db = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  await db.connect();
  const tenant = await db.query("SELECT id,name FROM tenants WHERE slug=$1", [tenantSlug]);
  assert(tenant.rows.length === 1 && tenant.rows[0].name === "Isolated Hammer Club",
    "Refusing to run without the exact synthetic Hammer preview tenant.");
  const plan = await db.query("SELECT id FROM plans WHERE tenant_id=$1 AND name='Mug Club (Paid)' AND program='club' LIMIT 1", [tenant.rows[0].id]);
  assert(plan.rows.length === 1, "The existing synthetic paid club template is missing.");
  const member = await db.query(
    "INSERT INTO members(tenant_id,name,email) VALUES($1,'Cancellation Display Regression Member',$2) RETURNING id",
    [tenant.rows[0].id, syntheticEmail],
  );
  fixture = { member_id: member.rows[0].id, tenant_id: tenant.rows[0].id, created: true };
  const membership = await db.query(
    `INSERT INTO memberships
       (tenant_id,member_id,plan_id,status,payment_source,current_period_start,current_period_end,cancel_at_period_end)
     VALUES($1,$2,$3,'active','stripe',now()-interval '1 day',now()+interval '30 days',true)
     RETURNING id,status,cancel_at_period_end,current_period_end`,
    [tenant.rows[0].id, fixture.member_id, plan.rows[0].id],
  );
  fixture.membership_id = membership.rows[0].id;
  fixture.status = membership.rows[0].status;
  fixture.cancel_at_period_end = membership.rows[0].cancel_at_period_end;
  fixture.current_period_end = membership.rows[0].current_period_end;

  const portProbe = createServer();
  await new Promise((resolve, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(0, "127.0.0.1", resolve);
  });
  const port = portProbe.address().port;
  await new Promise((resolve) => portProbe.close(resolve));
  browser = spawn(process.env.CHROMIUM_PATH || "/repl/tools/bin/chromium", [
    "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${browserProfile = `/tmp/tenvo-member-display-${process.pid}`}`,
    "about:blank",
  ], { stdio: "ignore" });
  browser.once("error", () => {});
  let version;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      break;
    } catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
  }
  assert(version?.webSocketDebuggerUrl, "Headless browser did not start.");
  browser.debuggerUrl = version.webSocketDebuggerUrl;
  await openTarget();
  const { targetId } = await cdp("Target.createTarget", {
    url: `https://${process.env.REPLIT_DEV_DOMAIN}/admin/?member=1&tenant=${tenantSlug}`,
  });
  // Target attachment starts a page session; enable and address commands to it.
  let sessionId;
  const attached = await cdp("Target.attachToTarget", { targetId, flatten: true });
  sessionId = attached.sessionId;
  pageSessionId = sessionId;
  const pageCommand = async (method, params = {}) => cdp(method, params, sessionId);
  await pageCommand("Page.enable");
  await pageCommand("Runtime.enable");
  await pageCommand("Page.navigate", {
    url: `https://${process.env.REPLIT_DEV_DOMAIN}/admin/?member=1&tenant=${tenantSlug}&display_verification=signin`,
  });

  const signIn = await pageCommand("Runtime.evaluate", {
    expression: `(async () => {
      const headers = {"Content-Type":"application/json","X-Tenant-Id":"${tenantSlug}","X-Tenvo-Member-Browser":"true"};
      const requested = await fetch("/api/auth/request-code",{method:"POST",credentials:"same-origin",headers,body:JSON.stringify({email:"${syntheticEmail}"})});
      const issued = await requested.json();
      if (!requested.ok || !/^\\d{6}$/.test(issued.code || "")) return {ok:false,requestStatus:requested.status,error:issued.error || null};
      const verified = await fetch("/api/auth/verify-code",{method:"POST",credentials:"same-origin",headers,body:JSON.stringify({email:"${syntheticEmail}",code:issued.code})});
      return {ok:verified.ok,verifyStatus:verified.status,error:verified.ok ? null : (await verified.clone().json().catch(() => ({}))).error || null};
    })()`,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (signIn.exceptionDetails) {
    const reason = signIn.exceptionDetails.exception?.description?.split(/\r?\n/, 1)[0] ?? "Browser evaluation threw.";
    throw new Error(`Synthetic preview browser sign-in failed: ${reason}`);
  }
  assert(signIn.result?.value?.ok,
    `Synthetic preview member sign-in failed (HTTP ${signIn.result?.value?.requestStatus ?? signIn.result?.value?.verifyStatus ?? "unavailable"}${signIn.result?.value?.error ? `, ${signIn.result.value.error}` : ""}).`);
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await pageCommand("Runtime.evaluate", { expression: "document.readyState", returnByValue: true })
      .then((result) => result.result?.value === "complete")) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const active = await reloadAndCheck("active", true, new Date(fixture.current_period_end).toISOString());

  for (const status of ["canceled", "past_due", "expired"]) {
    const changed = await db.query(
      `UPDATE memberships SET status=$1
        WHERE id=$2 AND tenant_id=$3 AND member_id=$4 AND payment_source='stripe'
          AND external_subscription_id IS NULL RETURNING id`,
      [status, fixture.membership_id, fixture.tenant_id, fixture.member_id],
    );
    assert(changed.rows.length === 1, `Unable to stage synthetic ${status} state.`);
    const card = await reloadAndCheck(status, status !== "canceled" && status !== "expired", null);
    assert(card.status === status, `Reload incorrectly reactivated ${status} membership.`);
  }

  await db.query(
    `UPDATE memberships SET status=$1,cancel_at_period_end=$2,current_period_end=$3
      WHERE id=$4 AND tenant_id=$5 AND member_id=$6 AND payment_source='stripe'
        AND external_subscription_id IS NULL`,
      [fixture.status, fixture.cancel_at_period_end, fixture.current_period_end,
      fixture.membership_id, fixture.tenant_id, fixture.member_id],
  );
  const restored = await reloadAndCheck(fixture.status, fixture.cancel_at_period_end,
    new Date(fixture.current_period_end).toISOString());
  assert(restored.status === "active", "Synthetic preview membership was not restored after browser verification.");
  console.log("Browser verification passed: scheduled cancellation and authoritative paid-through timestamp persist after reload; canceled, past_due, and expired states never display active access. Synthetic-only fixture cleaned up; no Stripe calls made.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Browser verification failed.");
  process.exitCode = 1;
} finally {
  try {
    if (db && fixture?.created) {
      await db.query(
        "DELETE FROM members WHERE id=$1 AND tenant_id=$2 AND email=$3 AND name='Cancellation Display Regression Member'",
        [fixture.member_id, fixture.tenant_id, syntheticEmail],
      );
      await db.query("DELETE FROM member_auth_codes WHERE tenant_id=$1 AND email=$2",
        [fixture.tenant_id, syntheticEmail]);
      await db.query("DELETE FROM auth_rate_limits WHERE scope='member_code_email' AND key=$1",
        [`${fixture.tenant_id}:${syntheticEmail}`]);
    }
  } catch { process.exitCode = 1; console.error("Could not restore the synthetic preview membership fixture."); }
  try {
    if (socket?.readyState === WebSocket.OPEN && pageSessionId) {
      await evaluate(`fetch("/api/auth/logout",{method:"POST",credentials:"same-origin",headers:{"X-Tenvo-Member-Browser":"true"}}).then(()=>true).catch(()=>false)`);
    }
  } catch {}
  try { socket?.close(); } catch {}
  if (browser && !browser.killed) {
    browser.kill("SIGTERM");
    await new Promise((resolve) => browser.once("close", resolve));
  }
  if (browserProfile) await rm(browserProfile, { recursive: true, force: true }).catch(() => {});
  await db?.end().catch(() => {});
}