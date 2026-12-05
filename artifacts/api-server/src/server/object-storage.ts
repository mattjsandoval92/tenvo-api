/** Replit App Storage (Google Cloud Storage through the Replit sidecar), shared by brand assets and media. */
import { Storage } from "@google-cloud/storage";
import type { Request, Response } from "express";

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

export function bucket() {
  const bucketId = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  if (!bucketId) throw new Error("App Storage is not configured.");
  return storage.bucket(bucketId);
}

const IMMUTABLE = "public, max-age=31536000, immutable";

/** Saves bytes held in memory. Paths are content-addressed or random, so files never change. */
export async function saveObject(path: string, bytes: Buffer, contentType: string): Promise<void> {
  await bucket().file(path).save(bytes, { resumable: false, contentType, metadata: { cacheControl: IMMUTABLE } });
}

/** Streams a file from local disk (large uploads such as video) without holding it in memory. */
export async function uploadObject(path: string, localPath: string, contentType: string): Promise<void> {
  await bucket().upload(localPath, { destination: path, resumable: true, contentType, metadata: { cacheControl: IMMUTABLE } });
}

/**
 * Sends a stored file, honouring a single HTTP Range so video can be streamed and scrubbed (iOS needs
 * this to play video at all). Returns false when the file does not exist.
 */
export async function sendObject(req: Request, res: Response, path: string): Promise<boolean> {
  const file = bucket().file(path);
  const [exists] = await file.exists();
  if (!exists) return false;
  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size ?? 0);
  res.set({
    "Content-Type": metadata.contentType ?? "application/octet-stream",
    "Cache-Control": IMMUTABLE,
    "Accept-Ranges": "bytes",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
  let start = 0, end = size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.get("Range") ?? "");
  if (range && size > 0) {
    if (range[1] === "" && range[2] !== "") { start = Math.max(0, size - Number(range[2])); }
    else { start = Number(range[1] || 0); if (range[2] !== "") end = Math.min(Number(range[2]), size - 1); }
    if (start > end || start >= size) {
      res.status(416).set("Content-Range", `bytes */${size}`).end();
      return true;
    }
    res.status(206).set({ "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) });
  } else if (size > 0) {
    res.set("Content-Length", String(size));
  }
  if (req.method === "HEAD") { res.end(); return true; }
  file.createReadStream(range && size > 0 ? { start, end } : {}).on("error", (error) => {
    req.log?.error({ err: error, path }, "Stored file stream failed");
    if (!res.headersSent) res.status(500).end(); else res.destroy();
  }).pipe(res);
  return true;
}
