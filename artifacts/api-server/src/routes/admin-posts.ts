// Owner updates: write once in the dashboard, shown in the business's app through /api/public/:slug/posts.
import { Router, type IRouter } from "express";
import { z } from "zod";
import { pool } from "@workspace/db";
import { requireStaff } from "../middlewares/auth";
import type { TenantRequest } from "../server/request-context";

const router: IRouter = Router();
const httpsUrl = z.string().trim().url().max(2000).refine((v) => v.startsWith("https://"), "Use an https:// link");
const noControl = (v: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
const fields = {
  title: z.string().trim().min(1).max(120).refine(noControl, "Control characters are not allowed"),
  body: z.string().trim().min(1).max(5000).refine(noControl, "Control characters are not allowed"),
  imageUrl: httpsUrl.nullable(),
  linkUrl: httpsUrl.nullable(),
  status: z.enum(["draft", "published"]),
};
const createInput = z.object({ ...fields, imageUrl: fields.imageUrl.default(null), linkUrl: fields.linkUrl.default(null), status: fields.status.default("draft") }).strict();
const updateInput = z.object(fields).partial().strict().refine((v) => Object.keys(v).length > 0, "Nothing to change");
const select = `id, title, body, image_url AS "imageUrl", link_url AS "linkUrl", status,
  published_at AS "publishedAt", created_at AS "createdAt", updated_at AS "updatedAt"`;
const invalid = (res: import("express").Response, error: z.ZodError) =>
  res.status(400).json({ message: "Invalid input", issues: error.issues.map((i) => ({ path: i.path, message: i.message })) });
const audit = (req: TenantRequest, action: string, id: string, details: object = {}) => pool.query(
  "INSERT INTO admin_audit_logs(tenant_id,staff_user_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,'post',$4,$5)",
  [req.tenantId, req.session.staffUserId ?? null, action, id, JSON.stringify(details)],
);

router.get("/admin/posts", requireStaff("manager"), async (req: TenantRequest, res, next) => {
  try {
    res.json({ posts: (await pool.query(
      `SELECT ${select} FROM tenant_posts WHERE tenant_id=$1 ORDER BY COALESCE(published_at, created_at) DESC, id LIMIT 500`,
      [req.tenantId],
    )).rows });
  } catch (error) { next(error); }
});

router.post("/admin/posts", requireStaff("manager"), async (req: TenantRequest, res, next) => {
  const parsed = createInput.safeParse(req.body);
  if (!parsed.success) { invalid(res, parsed.error); return; }
  try {
    const v = parsed.data;
    const post = (await pool.query(
      `INSERT INTO tenant_posts(tenant_id,title,body,image_url,link_url,status,published_at,created_by)
       VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $6='published' THEN now() END,$7) RETURNING ${select}`,
      [req.tenantId, v.title, v.body, v.imageUrl, v.linkUrl, v.status, req.session.staffUserId ?? null],
    )).rows[0];
    await audit(req, "post.created", post.id, { status: post.status });
    res.status(201).json({ post });
  } catch (error) { next(error); }
});

router.patch("/admin/posts/:id", requireStaff("manager"), async (req: TenantRequest, res, next) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = updateInput.safeParse(req.body);
  if (!id.success) { res.status(404).json({ message: "Update not found." }); return; }
  if (!parsed.success) { invalid(res, parsed.error); return; }
  try {
    const v = parsed.data;
    // The first publish stamps the time. Returning to draft keeps it, so republishing does not reorder the feed.
    const post = (await pool.query(
      `UPDATE tenant_posts SET
        title=COALESCE($3,title), body=COALESCE($4,body),
        image_url=CASE WHEN $5 THEN $6 ELSE image_url END,
        link_url=CASE WHEN $7 THEN $8 ELSE link_url END,
        status=COALESCE($9,status),
        published_at=CASE WHEN $9='published' AND published_at IS NULL THEN now() ELSE published_at END,
        updated_at=now()
       WHERE tenant_id=$1 AND id=$2 RETURNING ${select}`,
      [req.tenantId, id.data, v.title ?? null, v.body ?? null, "imageUrl" in v, v.imageUrl ?? null, "linkUrl" in v, v.linkUrl ?? null, v.status ?? null],
    )).rows[0];
    if (!post) { res.status(404).json({ message: "Update not found." }); return; }
    await audit(req, "post.updated", post.id, { fields: Object.keys(v), status: post.status });
    res.json({ post });
  } catch (error) { next(error); }
});

router.delete("/admin/posts/:id", requireStaff("manager"), async (req: TenantRequest, res, next) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(404).json({ message: "Update not found." }); return; }
  try {
    const removed = (await pool.query("DELETE FROM tenant_posts WHERE tenant_id=$1 AND id=$2 RETURNING id", [req.tenantId, id.data])).rows[0];
    if (!removed) { res.status(404).json({ message: "Update not found." }); return; }
    await audit(req, "post.deleted", removed.id);
    res.status(204).end();
  } catch (error) { next(error); }
});

export default router;
