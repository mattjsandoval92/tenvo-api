/**
 * Photo and video uploads for owner pages (Updates, Events, Socials, bar videos). One endpoint, one
 * storage layout: media/<tenantId>/<random>.<ext>, served publicly at /api/assets/media/... with Range
 * support. The returned URL is absolute https so member apps can use it as-is.
 */
import { randomUUID } from "node:crypto";
import { open, readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Router, type IRouter } from "express";
import multer from "multer";
import sharp from "sharp";
import { fileTypeFromBuffer } from "file-type";
import { requireStaff } from "../middlewares/auth";
import { absoluteUrl } from "../config/base-urls";
import { MEDIA_PATH } from "../server/media-urls";
import { saveObject, sendObject, uploadObject } from "../server/object-storage";
import type { TenantRequest } from "../server/request-context";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const IMAGE_TYPES: Record<string, { ext: string; format: "jpeg" | "png" | "webp" }> = {
  "image/jpeg": { ext: "jpg", format: "jpeg" },
  "image/png": { ext: "png", format: "png" },
  "image/webp": { ext: "webp", format: "webp" },
};

const upload = multer({ storage: multer.diskStorage({ destination: tmpdir() }), limits: { fileSize: MAX_VIDEO_BYTES, files: 1 } });
const router: IRouter = Router();
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** MP4 and MOV are ISO base media files: bytes 4–8 are "ftyp" and the brand says which. */
export function videoType(head: Buffer): { ext: "mp4" | "mov"; contentType: string } | null {
  if (head.length < 12 || head.subarray(4, 8).toString("latin1") !== "ftyp") return null;
  return head.subarray(8, 12).toString("latin1") === "qt  " ? { ext: "mov", contentType: "video/quicktime" } : { ext: "mp4", contentType: "video/mp4" };
}

router.post("/admin/media", requireStaff("manager"), (req, res, next) => {
  upload.single("file")(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: "MEDIA_TOO_LARGE", message: `That file is too big. Videos can be up to ${mb(MAX_VIDEO_BYTES)} and photos up to ${mb(MAX_IMAGE_BYTES)}.` });
      return;
    }
    if (error) { next(error); return; }
    next();
  });
}, async (req: TenantRequest, res): Promise<void> => {
  const file = req.file;
  if (!file) { res.status(400).json({ error: "MEDIA_REQUIRED", message: "Choose a photo or video to upload." }); return; }
  try {
    const handle = await open(file.path, "r");
    const head = Buffer.alloc(4100);
    await handle.read(head, 0, head.length, 0);
    await handle.close();
    const id = randomUUID();
    const video = videoType(head);
    if (video) {
      const path = `media/${req.tenantId}/${id}.${video.ext}`;
      await uploadObject(path, file.path, video.contentType);
      res.status(201).json({ url: absoluteUrl("api", `/api/assets/${path}`), kind: "video", contentType: video.contentType, bytes: file.size });
      return;
    }
    const sniffed = await fileTypeFromBuffer(head);
    if (sniffed?.mime === "image/heic" || sniffed?.mime === "image/heif") {
      res.status(415).json({ error: "MEDIA_HEIC", message: "iPhone HEIC photos can't be used yet. Save it as JPEG or PNG and try again." });
      return;
    }
    const type = sniffed && IMAGE_TYPES[sniffed.mime];
    if (!type) {
      res.status(415).json({ error: "MEDIA_TYPE", message: "Upload a JPEG, PNG or WebP photo, or an MP4 or MOV video." });
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      res.status(413).json({ error: "MEDIA_TOO_LARGE", message: `Photos can be up to ${mb(MAX_IMAGE_BYTES)}. This one is ${mb(file.size)}.` });
      return;
    }
    // Re-encode: applies the camera's rotation and drops metadata such as GPS location.
    const { data, info } = await sharp(await readFile(file.path), { failOn: "error" }).rotate().toFormat(type.format).toBuffer({ resolveWithObject: true });
    const path = `media/${req.tenantId}/${id}.${type.ext}`;
    await saveObject(path, data, sniffed!.mime);
    res.status(201).json({ url: absoluteUrl("api", `/api/assets/${path}`), kind: "image", contentType: sniffed!.mime, bytes: data.length, width: info.width, height: info.height });
  } catch (error) {
    req.log.warn({ err: error, tenantId: req.tenantId }, "Media upload failed");
    res.status(400).json({ error: "MEDIA_INVALID", message: "That file couldn't be used. Try a different photo or video." });
  } finally {
    unlink(file.path).catch(() => undefined);
  }
});

// Public: member apps and feeds load media directly. Only paths this route issued are served.
router.get("/assets/media/*path", async (req, res): Promise<void> => {
  const path = `media/${Array.isArray(req.params.path) ? req.params.path.join("/") : String(req.params.path ?? "")}`;
  if (!MEDIA_PATH.test(path)) { res.status(404).end(); return; }
  try { if (!(await sendObject(req, res, path))) res.status(404).end(); }
  catch (error) { req.log.error({ err: error }, "Media read failed"); if (!res.headersSent) res.status(500).end(); }
});

export default router;
