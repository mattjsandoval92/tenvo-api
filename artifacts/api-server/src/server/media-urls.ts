/** Where uploaded media lives and how to recognise a media URL this server issued for a business. */
import { baseUrls } from "../config/base-urls";

/** media/<tenantId>/<random>.<ext>, served at /api/assets/media/... */
export const MEDIA_PATH = /^media\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(jpg|png|webp|mp4|mov)$/;

/** A media URL this server issued for this business, or null. Used to refuse outside links. */
export function ownMediaPath(url: unknown, tenantId: string): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    if (baseUrls.api && parsed.origin !== new URL(baseUrls.api).origin) return null;
    const path = parsed.pathname.replace(/^\/api\/assets\//, "");
    const match = MEDIA_PATH.exec(path);
    return match && match[1] === tenantId ? path : null;
  } catch { return null; }
}


/** True for a media URL of this business pointing at a video file (or an image, when images are allowed). */
export function ownMedia(url: unknown, tenantId: string, kind: "video" | "image"): boolean {
  const path = ownMediaPath(url, tenantId);
  return !!path && (kind === "video" ? /\.(mp4|mov)$/.test(path) : /\.(jpg|png|webp)$/.test(path));
}
