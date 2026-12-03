// Owner announcements also publish to the app's Updates feed, so members see them without notifications.
import {randomUUID} from "node:crypto";
import {beforeAll,describe,it,expect} from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import {pool} from "@workspace/db";
import app from "../src/app";
import {baseUrls} from "../src/config/base-urls";
import {ensurePush} from "../src/routes/push";

describe.runIf(process.env.CBT_TEST_DATABASE==="true")("announcements publish to Updates",()=>{
  const suffix=randomUUID().slice(0,8),password="Synthetic-Announce-2026",slug="announce-"+suffix;
  const origin=new URL(baseUrls.admin).origin;
  let owner:ReturnType<typeof request.agent>;
  beforeAll(async()=>{
    await ensurePush();
    const tenant=(await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic announcer') RETURNING id",[slug])).rows[0].id;
    await pool.query("INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES($1,$2,'Synthetic owner','owner',$3)",[tenant,`announce-${suffix}@example.test`,await bcrypt.hash(password,10)]);
    owner=request.agent(app);
    await owner.post("/api/staff/login").send({email:`announce-${suffix}@example.test`,password}).expect(200);
  });
  it("posts to Updates even when no member has notifications on",async()=>{
    const id=randomUUID();
    const sent=await owner.post("/api/admin/push").set("Origin",origin).send({id,title:"Ice cold at Geezer's",body:"28° tonight.",confirm:true}).expect(200);
    expect(sent.body.campaign).toMatchObject({id,status:"posted",accepted:0});
    const feed=(await request(app).get(`/api/public/${slug}/posts`).expect(200)).body.posts;
    expect(feed).toEqual([expect.objectContaining({title:"Ice cold at Geezer's",body:"28° tonight."})]);
    // Resending the same announcement id does not post twice.
    await owner.post("/api/admin/push").set("Origin",origin).send({id,title:"Ice cold at Geezer's",body:"28° tonight.",confirm:true}).expect(200);
    expect((await request(app).get(`/api/public/${slug}/posts`).expect(200)).body.posts).toHaveLength(1);
  });
});
