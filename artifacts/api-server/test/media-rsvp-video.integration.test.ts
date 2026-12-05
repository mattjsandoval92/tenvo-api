// Uploads, who is coming to events, Tenvo-only app design, and one video per bar.
// Storage itself is not available in the sandbox, so uploads are checked up to the point of saving.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";
import { baseUrls } from "../src/config/base-urls";
import { ownMedia, ownMediaPath } from "../src/server/media-urls";
import { videoType } from "../src/routes/admin-media";

describe.runIf(process.env.CBT_TEST_DATABASE === "true" && process.env.CLUB_TEST_DATABASE === "true")("media, RSVPs, app design and bar video", () => {
  const suffix = randomUUID().slice(0, 8), password = "Synthetic-Media-2026";
  const origin = new URL(baseUrls.admin).origin;
  let tenant: string, other: string, eventId: string, barId: string;
  let admin: ReturnType<typeof request.agent>, owner: ReturnType<typeof request.agent>, staff: ReturnType<typeof request.agent>;
  const media = (t: string, ext: string) => new URL(`/api/assets/media/${t}/${randomUUID()}.${ext}`, baseUrls.api).toString();

  beforeAll(async () => {
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    const hash = await bcrypt.hash(password, 10);
    tenant = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic media business') RETURNING id", ["media-" + suffix])).rows[0].id;
    other = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic other media business') RETURNING id", ["media-other-" + suffix])).rows[0].id;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      (NULL,$1,'Synthetic media admin','platform_admin',$4),($2,$5,'Synthetic media owner','owner',$4),($2,$6,'Synthetic media staff','staff',$4),($3,$7,'Synthetic other owner','owner',$4)`,
      [`media-admin-${suffix}@example.test`, tenant, other, hash, `media-owner-${suffix}@example.test`, `media-staff-${suffix}@example.test`, `media-other-${suffix}@example.test`]);
    admin = request.agent(app); owner = request.agent(app); staff = request.agent(app);
    for (const [agent, email] of [[admin, `media-admin-${suffix}@example.test`], [owner, `media-owner-${suffix}@example.test`], [staff, `media-staff-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({ email, password }).expect(200);

    eventId = (await pool.query(`INSERT INTO events(tenant_id,title,start_at,end_at) VALUES($1,'Synthetic tasting',now()+interval '1 day',now()+interval '1 day 2 hours') RETURNING id`, [tenant])).rows[0].id;
    await pool.query("INSERT INTO event_details(event_id,tenant_id,status,rsvp_capacity) VALUES($1,$2,'published',40)", [eventId, tenant]);
    const people = (await pool.query(`INSERT INTO members(tenant_id,name,email,phone) VALUES($1,'Synthetic Ada',$2,'+15550000001'),($1,'Synthetic Ben',NULL,'+15550000002') RETURNING id`, [tenant, `ada-${suffix}@example.test`])).rows;
    await pool.query("INSERT INTO event_rsvps(event_id,tenant_id,member_id,created_at) VALUES($1,$2,$3,now()-interval '1 hour'),($1,$2,$4,now())", [eventId, tenant, people[0].id, people[1].id]);

    await admin.put(`/api/platform/tenants/${tenant}/cold-beer`).send({ enabled: true, capabilities: { directory: true } }).expect(200);
    barId = (await owner.post("/api/cbt/admin/bars").set("Origin", origin).send({ name: "SYNTHETIC video bar", sourceKey: `video-bar-${suffix}` }).expect(201)).body.id;
  });

  it("recognises video files and only this business's media links", () => {
    expect(videoType(Buffer.from("\0\0\0\x18ftypmp42\0\0\0\0", "latin1"))).toEqual({ ext: "mp4", contentType: "video/mp4" });
    expect(videoType(Buffer.from("\0\0\0\x14ftypqt  \0\0\0\0", "latin1"))).toEqual({ ext: "mov", contentType: "video/quicktime" });
    expect(videoType(Buffer.from("not a video at all"))).toBeNull();
    expect(ownMediaPath(media(tenant, "mp4"), tenant)).toMatch(/^media\//);
    expect(ownMediaPath(media(other, "mp4"), tenant)).toBeNull();
    expect(ownMediaPath(`https://evil.example/api/assets/media/${tenant}/${randomUUID()}.mp4`, tenant)).toBeNull();
    expect(ownMedia(media(tenant, "jpg"), tenant, "video")).toBe(false);
    expect(ownMedia(media(tenant, "jpg"), tenant, "image")).toBe(true);
  });

  it("checks uploads before storing anything", async () => {
    await owner.post("/api/admin/media").expect(400);
    const wrong = await owner.post("/api/admin/media").attach("file", Buffer.from("just some text"), { filename: "notes.txt", contentType: "text/plain" }).expect(415);
    expect(wrong.body.message).toMatch(/JPEG, PNG or WebP/);
    await staff.post("/api/admin/media").attach("file", Buffer.from("x"), "x.txt").expect(403);
    await request(app).post("/api/admin/media").expect(401);
    await request(app).get("/api/assets/media/../../etc/passwd").expect(404);
    await request(app).get(`/api/assets/media/${tenant}/not-a-file.exe`).expect(404);
  });

  it("lists who is coming to an event, in RSVP order, for this business only", async () => {
    const r = (await owner.get(`/api/admin/events/${eventId}/rsvps`).expect(200)).body;
    expect(r.counts).toEqual({ going: 2, capacity: 40 });
    expect(r.rsvps.map((x: { name: string }) => x.name)).toEqual(["Synthetic Ada", "Synthetic Ben"]);
    expect(r.rsvps[0]).toMatchObject({ email: `ada-${suffix}@example.test`, phone: "+15550000001", status: "going" });
    await staff.get(`/api/admin/events/${eventId}/rsvps`).expect(403);
    await owner.get(`/api/admin/events/${randomUUID()}/rsvps`).expect(404);
    const outsider = request.agent(app);
    await outsider.post("/api/staff/login").send({ email: `media-other-${suffix}@example.test`, password }).expect(200);
    await outsider.get(`/api/admin/events/${eventId}/rsvps`).expect(404);
  });

  it("lets only Tenvo change app design", async () => {
    const preview = (await owner.get("/api/admin/tenant/preview").expect(200)).body;
    await owner.patch("/api/admin/tenant/preview").send(preview.draft).expect(403);
    await owner.post("/api/admin/tenant/publish").send({}).expect(403);
    await owner.post("/api/admin/tenant/discard").send({}).expect(403);
    await owner.post("/api/admin/assets").attach("logoMark", Buffer.from("x"), "x.png").expect(403);
    await admin.post("/api/staff/switch-tenant").send({ tenantId: tenant }).expect(204);
    await admin.patch("/api/admin/tenant/preview").send(preview.draft).expect(200);
  });

  it("keeps one video per bar, replaces it on upload, and shows it in the public feed", async () => {
    await owner.get(`/api/cbt/admin/bars/${barId}/video`).expect(200).expect(({ body }) => expect(body.video).toBeNull());
    await owner.put(`/api/cbt/admin/bars/${barId}/video`).set("Origin", origin).send({ url: "https://evil.example/clip.mp4" }).expect(400);
    await owner.put(`/api/cbt/admin/bars/${barId}/video`).set("Origin", origin).send({ url: media(other, "mp4") }).expect(400);
    await owner.put(`/api/cbt/admin/bars/${barId}/video`).set("Origin", origin).send({ url: media(tenant, "jpg") }).expect(400);
    const first = media(tenant, "mp4"), second = media(tenant, "mov"), poster = media(tenant, "jpg");
    await owner.put(`/api/cbt/admin/bars/${barId}/video`).set("Origin", origin).send({ url: first, durationSeconds: 12.5 }).expect(200);
    const saved = (await owner.put(`/api/cbt/admin/bars/${barId}/video`).set("Origin", origin).send({ url: second, posterUrl: poster }).expect(200)).body.video;
    expect(saved).toMatchObject({ url: second, posterUrl: poster, durationSeconds: null });
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_bar_videos WHERE tenant_id=$1 AND bar_id=$2", [tenant, barId])).rows[0].n).toBe(1);
    await staff.put(`/api/cbt/admin/bars/${barId}/video`).set("Origin", origin).send({ url: first }).expect(403);
    await owner.put(`/api/cbt/admin/bars/${randomUUID()}/video`).set("Origin", origin).send({ url: first }).expect(404);

    const feed = (await request(app).get(`/api/public/media-${suffix}/bars`).expect(200)).body.bars;
    expect(feed.find((b: { id: string }) => b.id === barId).video).toEqual({ url: second, posterUrl: poster });

    await owner.delete(`/api/cbt/admin/bars/${barId}/video`).set("Origin", origin).expect(200);
    expect((await request(app).get(`/api/public/media-${suffix}/bars`).expect(200)).body.bars.find((b: { id: string }) => b.id === barId).video).toBeNull();
  });
});
