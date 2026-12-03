import { presetOf } from "../server/tenant-modules";
import { Storage } from "@google-cloud/storage";
import JSZip from "jszip";
import { eq } from "drizzle-orm";
import { Router, type IRouter, type Response } from "express";
import multer from "multer";
import sharp from "sharp";
import { db } from "@workspace/db";
import { adminAuditLogs, tenants, type BrandTokens } from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import {
  ASSET_KINDS,
  contentHash,
  contrastFailures,
  normalizeBrandTokens,
  rasterVariants,
  sanitizeSvg,
  sniffAndCleanImage,
  type AssetKind,
} from "../server/brand-manager";
import type { TenantRequest } from "../server/request-context";

const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
const storage = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
    type: "external_account",
    credential_source: {
      url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
      format: { type: "json", subject_token_field_name: "access_token" },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

function bucket() {
  const bucketId = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  if (!bucketId) throw new Error("App Storage is not configured.");
  return storage.bucket(bucketId);
}

function publicUrl(path: string): string {
  return `/api/assets/${path}`;
}

async function save(path: string, bytes: Buffer, contentType: string): Promise<void> {
  await bucket().file(path).save(bytes, {
    resumable: false,
    contentType,
    metadata: { cacheControl: "public, max-age=31536000, immutable" },
  });
}

async function tenantFor(req: TenantRequest, res: Response) {
  const tenant = await db.query.tenants.findFirst({ where: eq(tenants.id, req.tenantId!) });
  if (!tenant) res.status(404).json({ error: "TENANT_NOT_FOUND", message: "Tenant not found." });
  return tenant;
}

router.get("/admin/tenant/preview", requireStaff("manager"), async (req: TenantRequest, res): Promise<void> => {
  const tenant = await tenantFor(req, res);
  if (!tenant) return;
  res.json({
    tenantId: tenant.id,
    name: tenant.name,
    draft: normalizeBrandTokens(tenant.draftTokens, presetOf(tenant.features)),
    published: normalizeBrandTokens(tenant.brandTokens, presetOf(tenant.features)),
    configVersion: tenant.configVersion,
    contrastFailures: contrastFailures(normalizeBrandTokens(tenant.draftTokens, presetOf(tenant.features))),
  });
});

router.patch("/admin/tenant/preview", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const tenant = await tenantFor(req, res);
  if (!tenant) return;
  const draft = normalizeBrandTokens(req.body as BrandTokens, presetOf(tenant.features));
  const [updated] = await db.update(tenants).set({ draftTokens: draft, updatedAt: new Date() })
    .where(eq(tenants.id, req.tenantId!)).returning();
  res.json({ draft: normalizeBrandTokens(updated!.draftTokens, presetOf(updated!.features)), contrastFailures: contrastFailures(draft) });
});

router.post("/admin/tenant/discard", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const tenant = await tenantFor(req, res);
  if (!tenant) return;
  const [updated] = await db.update(tenants).set({ draftTokens: tenant.brandTokens, updatedAt: new Date() })
    .where(eq(tenants.id, tenant.id)).returning();
  res.json({ draft: normalizeBrandTokens(updated!.draftTokens, presetOf(tenant.features)), configVersion: updated!.configVersion });
});

router.post("/admin/tenant/publish", requireStaff("owner"), async (req: TenantRequest, res): Promise<void> => {
  const tenant = await tenantFor(req, res);
  if (!tenant) return;
  const draft = normalizeBrandTokens(tenant.draftTokens, presetOf(tenant.features));
  const failures = contrastFailures(draft);
  const override = req.body?.overrideContrast === true;
  const reason = typeof req.body?.overrideReason === "string" ? req.body.overrideReason.trim() : "";
  if (failures.length && (!override || reason.length < 10)) {
    res.status(422).json({
      error: "BRAND_CONTRAST_FAILED",
      message: "The draft does not meet required text contrast.",
      failures,
      overrideRequiresReason: true,
    });
    return;
  }
  const updated = await db.transaction(async (tx) => {
    const [published] = await tx.update(tenants).set({
      brandTokens: draft,
      draftTokens: draft,
      configVersion: tenant.configVersion + 1,
      updatedAt: new Date(),
    }).where(eq(tenants.id, tenant.id)).returning();
    await tx.insert(adminAuditLogs).values({
      tenantId: tenant.id,
      staffUserId: req.session.staffUserId,
      action: failures.length ? "brand.publish_contrast_override" : "brand.publish",
      entityType: "tenant",
      entityId: tenant.id,
      reason: failures.length ? reason : undefined,
      details: { previousConfigVersion: tenant.configVersion, configVersion: published!.configVersion, failures },
    });
    return published!;
  });
  req.log.info({ tenantId: tenant.id, configVersion: updated.configVersion, contrastOverride: failures.length > 0 }, "Brand configuration published");
  res.json({ brand: normalizeBrandTokens(updated.brandTokens, presetOf(tenant.features)), configVersion: updated.configVersion });
});

const assetUpload = upload.fields(ASSET_KINDS.map((name) => ({ name, maxCount: 1 })));
router.post("/admin/assets", requireStaff(), assetUpload, async (req: TenantRequest, res): Promise<void> => {
  try {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const entries = ASSET_KINDS.flatMap((kind) => files?.[kind]?.map((file) => [kind, file] as const) ?? []);
    if (entries.length !== 1) {
      res.status(400).json({ error: "ASSET_REQUIRED", message: "Upload exactly one supported asset field." });
      return;
    }
    const [kind, file] = entries[0]!;
    const image = await sniffAndCleanImage(file.buffer);
    const hash = contentHash(image.bytes);
    const prefix = `tenants/${req.tenantId}/${kind}/${hash}`;
    const originalPath = `${prefix}.${image.extension}`;
    await save(originalPath, image.bytes, image.mime);
    const generated = await rasterVariants(image, kind);
    const variants: Record<string, string> = {};
    for (const [name, bytes] of Object.entries(generated)) {
      const path = `${prefix}-${name}.png`;
      await save(path, bytes, "image/png");
      variants[name] = publicUrl(path);
    }
    const tenant = await tenantFor(req, res);
    if (!tenant) return;
    const draft = normalizeBrandTokens(tenant.draftTokens, presetOf(tenant.features));
    draft.assets[kind] = { url: publicUrl(originalPath), variants };
    await db.update(tenants).set({ draftTokens: draft, updatedAt: new Date() }).where(eq(tenants.id, tenant.id));
    res.status(201).json({ kind, hash, url: publicUrl(originalPath), variants, draft });
  } catch (error) {
    req.log.warn({ err: error, tenantId: req.tenantId }, "Brand asset upload rejected");
    res.status(400).json({ error: "INVALID_ASSET", message: error instanceof Error ? error.message : "The asset is invalid." });
  }
});

router.get("/assets/*path", async (req, res): Promise<void> => {
  const pathValue = Array.isArray(req.params.path) ? req.params.path.join("/") : String(req.params.path ?? "");
  if (!/^tenants\/[0-9a-f-]+\/(?:logoMark|logoWord|passArt|heroImage)\/[a-f0-9-]+\.(?:png|jpg|webp|svg)$/.test(pathValue)) {
    res.status(404).end();
    return;
  }
  const file = bucket().file(pathValue);
  const [exists] = await file.exists();
  if (!exists) {
    res.status(404).end();
    return;
  }
  const [metadata] = await file.getMetadata();
  res.set({
    "Content-Type": metadata.contentType ?? "application/octet-stream",
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
  file.createReadStream().on("error", (error) => {
    req.log.error({ err: error, path: pathValue }, "Stored asset stream failed");
    if (!res.headersSent) res.status(500).end();
  }).pipe(res);
});

router.post("/admin/assets/app-icon", requireStaff("owner"), upload.single("appIcon"), async (req: TenantRequest, res): Promise<void> => {
  try {
    if (!req.file) throw new Error("A PNG file is required in the appIcon field.");
    const image = await sniffAndCleanImage(req.file.buffer);
    if (image.extension !== "png") throw new Error("The app icon must be a PNG.");
    const metadata = await sharp(image.bytes).metadata();
    if (metadata.width !== 1024 || metadata.height !== 1024) throw new Error("The app icon must be exactly 1024×1024.");
    const files: Array<[string, Buffer]> = [];
    for (const size of [20, 29, 40, 60, 76, 83.5, 1024]) {
      for (const scale of size === 1024 ? [1] : [1, 2, 3]) {
        const pixels = Math.round(size * scale);
        files.push([`ios/AppIcon.appiconset/icon-${size}@${scale}x.png`, await sharp(image.bytes).resize(pixels, pixels).png().toBuffer()]);
      }
    }
    for (const size of [48, 72, 96, 144, 192, 512]) {
      files.push([`android/mipmap-${size}/ic_launcher.png`, await sharp(image.bytes).resize(size, size).png().toBuffer()]);
    }
    files.push(["splash/splash-portrait.png", await sharp(image.bytes).resize(512, 512).extend({ top: 652, bottom: 652, left: 296, right: 296, background: "#ffffff" }).png().toBuffer()]);
    files.push(["README.txt", Buffer.from("Applying these generated icons and splash assets requires a native app rebuild and new App Store / Play Store submission.\n")]);
    const zip = new JSZip();
    for (const [name, bytes] of files) zip.file(name, bytes);
    const archive = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
    res.attachment("tenvo-app-icon-assets.zip").type("application/zip").send(archive);
  } catch (error) {
    req.log.warn({ err: error, tenantId: req.tenantId }, "App icon generation rejected");
    if (!res.headersSent) res.status(400).json({ error: "INVALID_APP_ICON", message: error instanceof Error ? error.message : "The app icon is invalid." });
  }
});

export { sanitizeSvg };
export default router;