import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";
import { RewardsTestError } from "../server/rewards-test/provider";
import { authenticateDevice, claimPairing, throttle, WORKSPACE_KEY, workspace } from "../server/rewards-test/store";
import { createSyntheticWorkspace, readRewardsSnapshot, createRewardsPairing, revokeRewardsTestDevice, disconnectRewardsTestDevice, listRewardsTestOperations, submitRewardsTestOperation, retryRewardsTestOperation, readRewardsTestOperation } from "../server/rewards-test/service";
import { parseRewardsTestCursor, streamRewardsTestUpdates } from "../server/rewards-test/webhooks";
import { readWorkspaceMigration, readWorkspaceHistory, retireWorkspace, reconcileWorkspace } from "../server/rewards-test/migration";

const admin: IRouter = Router(), device: IRouter = Router();
const prefix = "/admin/rewards-test";
const mobile = "/rewards-test/v1";
const uuid = z.string().uuid();
const name = z.string().trim().min(2).max(60).regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/, "Use a synthetic device label, not personal or contact information.")
  .refine(value => value.replace(/\D/g, "").length < 10, "Do not use a phone number as a device label.");
const intent = z.discriminatedUnion("kind", [
  z.object({ workspaceId: uuid.optional(), requestId: uuid, kind: z.literal("purchase"), amountCents: z.number().int().min(100).max(10000), confirmed: z.literal(true) }).strict(),
  z.object({ workspaceId: uuid.optional(), requestId: uuid, kind: z.literal("redeem"), amountCents: z.number().int().min(100).max(10000), rewardTierId: z.string().regex(/^[A-Za-z0-9_-]{1,192}$/), confirmed: z.literal(true) }).strict(),
]);
const body = (schema: z.ZodTypeAny, req: Request, res: Response): any => {
  const result = schema.safeParse(req.body);
  if (!result.success) { res.status(400).json({ error: "INVALID_TEST_REQUEST", message: "Check the synthetic test request and try again." }); return null; }
  return result.data;
};
const failed = (req: TenantRequest, res: Response, error: unknown) => {
  const known = error instanceof RewardsTestError;
  const code = known ? error.code : "TEST_SERVICE_UNAVAILABLE";
  req.log.warn({
    operation: "rewards_test_request",
    reason: code,
    ...(known && error.providerDiagnostic ? { provider: error.providerDiagnostic } : {}),
  }, "Synthetic rewards test request did not complete");
  res.status(known ? error.status : 503).json({
    error: code,
    message: known ? error.message : "The synthetic rewards test service could not verify this request. Retry the same operation or check service setup.",
  });
};
const noStore = (_req: Request, res: Response, next: () => void) => {
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
};
async function adminCall(req: TenantRequest, res: Response, fn: () => Promise<void>) {
  try {
    if (req.method !== "GET" && req.get("Origin") !== `${req.protocol}://${req.get("host")}`)
      throw new RewardsTestError("TEST_ORIGIN_REJECTED", "Open the authorized Tenvo workspace before using test controls.", 403);
    await fn();
  } catch (error) { failed(req, res, error); }
}
admin.use(prefix, noStore);
admin.use(prefix, (req: Request, res: Response, next: () => void) => {
  if (/^Bearer rtest_/.test(req.get("Authorization") ?? "")) {
    res.status(403).json({ error: "TEST_DEVICE_SCOPE_REJECTED", message: "A paired test device cannot act as dashboard staff." });
    return;
  }
  next();
});
admin.use(prefix, requireStaff("platform_admin", true));
admin.get(prefix + "/migration", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  if (Object.keys(req.query).length) throw new RewardsTestError("INVALID_TEST_REQUEST", "Migration status does not accept overrides.", 400);
  res.json(await readWorkspaceMigration());
}));
admin.get(prefix + "/workspaces/:id/history", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success || Object.keys(req.query).length) throw new RewardsTestError("INVALID_TEST_REQUEST", "Invalid synthetic history request.", 400);
  res.json(await readWorkspaceHistory(id.data));
}));
for (const action of ["retire", "reconcile"] as const) {
  admin.post(prefix + "/workspaces/:id/" + action, (req: TenantRequest, res) => void adminCall(req, res, async () => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw new RewardsTestError("INVALID_TEST_REQUEST", "Invalid workspace.", 400);
    const input = body(z.object({ confirmed: z.literal(true) }).strict(), req, res);
    if (!input) return;
    const result = action === "retire" ? await retireWorkspace(id.data, req.session.staffUserId!)
      : await reconcileWorkspace(id.data);
    req.log.info({ operation: "rewards_test_workspace_" + action, workspaceId: id.data }, "Synthetic workspace migration control completed");
    res.json(result);
  }));
}
admin.get(prefix, (req: TenantRequest, res) => void adminCall(req, res, async () => {
  if (Object.keys(req.query).length) throw new RewardsTestError("INVALID_TEST_REQUEST", "This status endpoint does not accept client-selected accounts or tenants.", 400);
  res.json(await readRewardsSnapshot(true));
}));
admin.post(prefix + "/provision", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  const input = body(z.object({}).strict(), req, res); if (input === null) return;
  res.status(200).json(await createSyntheticWorkspace());
}));
admin.post(prefix + "/pairings", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  const input = body(z.object({ name, lifetimeMinutes: z.number().int().min(15).max(1440).default(240) }).strict(), req, res); if (!input) return;
  await throttle("admin-pairing:" + req.ip, 10);
  res.status(201).json(await createRewardsPairing(input.name, input.lifetimeMinutes, req.session.staffUserId!));
}));
admin.get(prefix + "/operations", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  if (Object.keys(req.query).length) throw new RewardsTestError("INVALID_TEST_REQUEST", "Test operations use only the bound synthetic workspace.", 400);
  res.json({ operations: await listRewardsTestOperations() });
}));
admin.get(prefix + "/events", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  if (Object.keys(req.query).some(key => key !== "after"))
    throw new RewardsTestError("INVALID_TEST_REQUEST", "The event stream does not accept workspace or account overrides.", 400);
  const ws = await workspace();
  const after = parseRewardsTestCursor(req.get("Last-Event-ID"), req.query.after);
  if (after === null) throw new RewardsTestError("INVALID_EVENT_CURSOR", "Reload the synthetic workspace to reconnect live updates.", 400);
  streamRewardsTestUpdates(req, res, { workspaceId: ws.id, accountId: ws.account_id!, after });
}));
admin.post(prefix + "/operations", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  const input = body(intent, req, res); if (!input) return;
  await throttle("admin-operation:" + req.session.staffUserId, 20);
  const result = await submitRewardsTestOperation(input, { deviceId: null });
  res.status(result.state === "confirmed" ? 200 : result.state === "pending" ? 202 : 409).json({ operation: result });
}));
admin.post(prefix + "/operations/:id/retry", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  const id = uuid.safeParse(req.params.id); if (!id.success) throw new RewardsTestError("TEST_OPERATION_NOT_FOUND", "Synthetic operation not found.", 404);
  const input = body(z.object({}).strict(), req, res); if (input === null) return;
  await throttle("admin-operation:" + req.session.staffUserId, 20);
  const result = await retryRewardsTestOperation(id.data, { deviceId: null });
  res.status(result.state === "confirmed" ? 200 : result.state === "pending" ? 202 : 409).json({ operation: result });
}));
admin.post(prefix + "/devices/:id/revoke", (req: TenantRequest, res) => void adminCall(req, res, async () => {
  const id = uuid.safeParse(req.params.id); if (!id.success) throw new RewardsTestError("TEST_DEVICE_NOT_FOUND", "Test device not found.", 404);
  const input = body(z.object({}).strict(), req, res); if (input === null) return;
  res.json(await revokeRewardsTestDevice(id.data));
}));

device.use(mobile, noStore, (req: Request, res: Response, next: () => void) => {
  if (req.get("X-Tenant-Id")) {
    res.status(400).json({ error: "CLIENT_TENANT_REJECTED", message: "Test devices cannot select a restaurant or tenant." });
    return;
  }
  next();
});
async function deviceActor(req: Request) { return authenticateDevice(req.get("Authorization")); }
function deviceCall(req: TenantRequest, res: Response, fn: (actor: Awaited<ReturnType<typeof deviceActor>>) => Promise<void>) {
  return (async () => { try { await fn(await deviceActor(req)); } catch (error) { failed(req, res, error); } })();
}
device.get(mobile + "/status", (req: TenantRequest, res) => void deviceCall(req, res, async actor => {
  await throttle("device-read:" + req.get("Authorization")!.slice(0, 24), 30, 1);
  if (Object.keys(req.query).length) throw new RewardsTestError("INVALID_TEST_REQUEST", "This endpoint does not accept tenant or account overrides.", 400);
  res.json(await readRewardsSnapshot(false, actor.workspaceId));
}));
device.get(mobile + "/operations", (req: TenantRequest, res) => void deviceCall(req, res, async actor => {
  await throttle("device-read:" + req.get("Authorization")!.slice(0, 24), 30, 1);
  if (Object.keys(req.query).length) throw new RewardsTestError("INVALID_TEST_REQUEST", "This endpoint does not accept tenant or account overrides.", 400);
  res.json({ operations: await listRewardsTestOperations(actor.workspaceId) });
}));
device.get(mobile + "/events", (req: TenantRequest, res) => void deviceCall(req, res, async actor => {
  await throttle("device-read:" + actor.deviceId, 30, 1);
  if (Object.keys(req.query).some(key => key !== "after"))
    throw new RewardsTestError("INVALID_TEST_REQUEST", "The event stream does not accept workspace or account overrides.", 400);
  const ws = await workspace(true, actor.workspaceId);
  const after = parseRewardsTestCursor(req.get("Last-Event-ID"), req.query.after);
  if (after === null) throw new RewardsTestError("INVALID_EVENT_CURSOR", "Reload the synthetic workspace to reconnect live updates.", 400);
  streamRewardsTestUpdates(req, res, {
    workspaceId: ws.id, accountId: ws.account_id!, after, deviceId: actor.deviceId!,
  });
}));
device.post(mobile + "/operations", (req: TenantRequest, res) => void deviceCall(req, res, async actor => {
  await throttle("device:" + actor.deviceId, 20);
  const input = body(intent, req, res); if (!input) return;
  const result = await submitRewardsTestOperation(input, actor);
  res.status(result.state === "confirmed" ? 200 : result.state === "pending" ? 202 : 409).json({ operation: result });
}));
device.post(mobile + "/operations/:id/retry", (req: TenantRequest, res) => void deviceCall(req, res, async actor => {
  await throttle("device:" + actor.deviceId, 20);
  const id = uuid.safeParse(req.params.id); if (!id.success) throw new RewardsTestError("TEST_OPERATION_NOT_FOUND", "Synthetic operation not found.", 404);
  const input = body(z.object({}).strict(), req, res); if (input === null) return;
  const result = await retryRewardsTestOperation(id.data, actor);
  res.status(result.state === "confirmed" ? 200 : result.state === "pending" ? 202 : 409).json({ operation: result });
}));
device.get(mobile + "/operations/:id", (req: TenantRequest, res) => void deviceCall(req, res, async actor => {
  const id = uuid.safeParse(req.params.id); if (!id.success) throw new RewardsTestError("TEST_OPERATION_NOT_FOUND", "Synthetic operation not found.", 404);
  res.json({ operation: await readRewardsTestOperation(id.data, actor) });
}));
device.post(mobile + "/device/disconnect", (req: TenantRequest, res) => void deviceCall(req, res, async actor => {
  const input = body(z.object({}).strict(), req, res); if (input === null) return;
  if (!actor.deviceId) throw new RewardsTestError("TEST_DEVICE_NOT_FOUND", "Test device not found.", 404);
  res.json(await disconnectRewardsTestDevice(actor.deviceId));
}));
device.post(mobile + "/pair", (req: TenantRequest, res) => void (async () => {
  try {
    const input = body(z.object({
      code: z.string().trim().regex(/^(?:\d{6}|\d{3} \d{3}|[A-Fa-f0-9]{24})$/),
      deviceName: name,
    }).strict(), req, res);
    if (!input) return;
    await throttle("pair-attempt-ip:" + req.ip, 12);
    try {
      res.status(201).json(await claimPairing(input.code, input.deviceName));
    } catch (error) {
      if (error instanceof RewardsTestError && error.code === "PAIRING_INVALID") {
        await throttle("pair-failed-ip:" + req.ip, 5);
        await throttle("pair-failed-global:" + WORKSPACE_KEY, 30);
      }
      throw error;
    }
  } catch (error) { failed(req, res, error); }
})());

export { admin as rewardsTestAdminRouter, device as rewardsTestDeviceRouter };
