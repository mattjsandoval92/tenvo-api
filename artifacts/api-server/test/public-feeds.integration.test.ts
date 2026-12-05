// Signed-out feeds and owner updates. Runs only inside the disposable sandbox database.
import {randomUUID} from "node:crypto";
import {beforeAll,describe,it,expect} from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import {pool} from "@workspace/db";
import app from "../src/app";
import {ensureLaunchFeatures} from "../src/routes/launch-features";
import {baseUrls} from "../src/config/base-urls";

describe.runIf(process.env.CBT_TEST_DATABASE==="true")("Public app feeds and owner updates",()=>{
  const suffix=randomUUID().slice(0,8),password="Synthetic-Feeds-2026";
  const origin=new URL(baseUrls.admin).origin;
  const slug="feed-"+suffix,otherSlug="feed-other-"+suffix;
  let tenant:string,other:string;
  let admin:ReturnType<typeof request.agent>,owner:ReturnType<typeof request.agent>,outsider:ReturnType<typeof request.agent>;
  beforeAll(async()=>{
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    await ensureLaunchFeatures();
    const hash=await bcrypt.hash(password,10);
    tenant=(await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic feed business') RETURNING id",[slug])).rows[0].id;
    other=(await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic other feed business') RETURNING id",[otherSlug])).rows[0].id;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      (NULL,$1,'Synthetic platform admin','platform_admin',$4),($2,$5,'Synthetic feed owner','owner',$4),($3,$6,'Synthetic other owner','owner',$4)`,
      [`feed-admin-${suffix}@example.test`,tenant,other,hash,`feed-owner-${suffix}@example.test`,`feed-outsider-${suffix}@example.test`]);
    admin=request.agent(app);owner=request.agent(app);outsider=request.agent(app);
    for(const [agent,email] of [[admin,`feed-admin-${suffix}@example.test`],[owner,`feed-owner-${suffix}@example.test`],[outsider,`feed-outsider-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({email,password}).expect(200);
  });

  it("has no directory feed for an unknown or unenrolled business",async()=>{
    await request(app).get("/api/public/no-such-business-"+suffix+"/bars").expect(400);
    await request(app).get(`/api/public/${slug}/bars`).expect(404);
  });
  it("serves an enrolled business's bars with their latest reading to anyone",async()=>{
    await admin.put(`/api/platform/tenants/${tenant}/cold-beer`).send({enabled:true}).expect(200);
    const bar=(await owner.post("/api/cbt/admin/bars").set("Origin",origin).send({name:"SYNTHETIC feed bar",city:"Test City",address:"1 Test St",sourceKey:"feed-bar-1",lat:33.9,lng:-118,verification:"verified"}).expect(201)).body;
    await owner.post("/api/cbt/admin/bars").set("Origin",origin).send({name:"SYNTHETIC unread bar",sourceKey:"feed-bar-2"}).expect(201);
    await owner.post("/api/cbt/admin/readings").set("Origin",origin).send({barId:bar.id,sourceKey:"feed-r-1",source:"Synthetic",temperature:40,unit:"F",measuredAt:"2026-01-01T00:00:00Z"}).expect(201);
    await owner.post("/api/cbt/admin/readings").set("Origin",origin).send({barId:bar.id,sourceKey:"feed-r-2",source:"Synthetic",temperature:29,unit:"F",measuredAt:"2026-06-01T00:00:00Z"}).expect(201);
    const r=await request(app).get(`/api/public/${slug}/bars`).set("Origin","https://anywhere.example").expect(200);
    expect(r.headers["access-control-allow-origin"]).toBe("*");
    expect(r.headers["cache-control"]).toBe("public, max-age=60");
    expect(r.body.bars).toHaveLength(2);
    const fed=r.body.bars.find((b:{name:string})=>b.name==="SYNTHETIC feed bar");
    expect(fed).toMatchObject({city:"Test City",address:"1 Test St",lat:33.9,lng:-118,verified:true,partner:false,reading:{temperature:29,unit:"F"}});
    expect(r.body.bars.find((b:{name:string})=>b.name==="SYNTHETIC unread bar").reading).toBeNull();
    // Nothing internal leaks: no source keys, tenant ids or reading sources.
    expect(JSON.stringify(r.body)).not.toMatch(/source|tenant/i);
    await request(app).get(`/api/public/${slug}/bars`).set("If-None-Match",r.headers.etag).expect(304);
  });
  it("is read-only and never shows another business's bars",async()=>{
    await request(app).post(`/api/public/${slug}/bars`).send({}).expect(405);
    await admin.put(`/api/platform/tenants/${other}/cold-beer`).send({enabled:true}).expect(200);
    expect((await request(app).get(`/api/public/${otherSlug}/bars`).expect(200)).body.bars).toEqual([]);
  });
  it("stops serving the directory when the business is switched off",async()=>{
    await admin.put(`/api/platform/tenants/${other}/cold-beer`).send({enabled:false}).expect(200);
    await request(app).get(`/api/public/${otherSlug}/bars`).expect(404);
  });

  it("publishes owner updates and keeps drafts private",async()=>{
    await request(app).get("/api/admin/posts").expect(401);
    const draft=(await owner.post("/api/admin/posts").send({title:"SYNTHETIC draft",body:"Not ready"}).expect(201)).body.post;
    expect(draft).toMatchObject({status:"draft",publishedAt:null});
    const live=(await owner.post("/api/admin/posts").send({title:"SYNTHETIC update",body:"Coldest pour this week",imageUrl:"https://example.test/a.jpg",status:"published"}).expect(201)).body.post;
    expect(live.publishedAt).toBeTruthy();
    let feed=(await request(app).get(`/api/public/${slug}/posts`).expect(200)).body.posts;
    expect(feed.map((p:{title:string})=>p.title)).toEqual(["SYNTHETIC update"]);
    expect(feed[0]).toMatchObject({body:"Coldest pour this week",imageUrl:"https://example.test/a.jpg",linkUrl:null});
    await owner.patch(`/api/admin/posts/${draft.id}`).send({status:"published",title:"SYNTHETIC now live"}).expect(200);
    feed=(await request(app).get(`/api/public/${slug}/posts`).expect(200)).body.posts;
    expect(feed.map((p:{title:string})=>p.title)).toEqual(["SYNTHETIC now live","SYNTHETIC update"]);
    // Back to draft hides it; clearing the image is explicit.
    await owner.patch(`/api/admin/posts/${live.id}`).send({status:"draft",imageUrl:null}).expect(200);
    feed=(await request(app).get(`/api/public/${slug}/posts`).expect(200)).body.posts;
    expect(feed).toHaveLength(1);
    expect((await owner.get("/api/admin/posts").expect(200)).body.posts).toHaveLength(2);
  });
  it("rejects bad input and other businesses' edits",async()=>{
    await owner.post("/api/admin/posts").send({title:"",body:"x"}).expect(400);
    await owner.post("/api/admin/posts").send({title:"x",body:"y",imageUrl:"http://insecure.example/a.jpg"}).expect(400);
    await owner.post("/api/admin/posts").send({title:"x",body:"y",extra:true}).expect(400);
    const mine=(await owner.get("/api/admin/posts").expect(200)).body.posts[0];
    await outsider.patch(`/api/admin/posts/${mine.id}`).send({title:"hijack"}).expect(404);
    await outsider.delete(`/api/admin/posts/${mine.id}`).expect(404);
    expect((await outsider.get("/api/admin/posts").expect(200)).body.posts).toEqual([]);
    expect((await request(app).get(`/api/public/${otherSlug}/posts`).expect(200)).body.posts).toEqual([]);
    await owner.delete(`/api/admin/posts/${mine.id}`).expect(204);
    await owner.delete(`/api/admin/posts/${mine.id}`).expect(404);
  });

  it("serves the owner's chosen social posts and links, and nothing when Socials is off",async()=>{
    const settings={showOnHome:true,showFollowButton:true,profiles:[{platform:"instagram",url:"https://www.instagram.com/synthetic"}],
      posts:[{id:"p1",imageUrl:"https://example.test/a.jpg",postUrl:"https://www.instagram.com/p/a/",caption:"Cold one",altText:"A pint",visible:true},
        {id:"p2",imageUrl:"https://example.test/b.jpg",postUrl:"https://www.instagram.com/p/b/",caption:"Hidden",altText:"A glass",visible:false}],instagramFeedMode:"selected"};
    await owner.put("/api/admin/socials").set("Origin",origin).send(settings).expect(200);
    const feed=(await request(app).get(`/api/public/${slug}/socials`).expect(200)).body;
    expect(feed).toEqual({show:true,showFollowButton:true,profiles:[{platform:"instagram",url:"https://www.instagram.com/synthetic"}],
      posts:[{id:"p1",imageUrl:"https://example.test/a.jpg",postUrl:"https://www.instagram.com/p/a/",caption:"Cold one",altText:"A pint"}]});
    expect((await request(app).get(`/api/public/${otherSlug}/socials`).expect(200)).body.posts).toEqual([]);
    await owner.put("/api/admin/socials").set("Origin",origin).send({...settings,showOnHome:false}).expect(200);
    expect((await request(app).get(`/api/public/${slug}/socials`).expect(200)).body).toMatchObject({show:false,posts:[]});
    await request(app).post(`/api/public/${slug}/socials`).expect(405);
  });
  it("lists only published events",async()=>{
    const ids=(await pool.query(`INSERT INTO events(tenant_id,title,description,start_at,end_at) VALUES
      ($1,'SYNTHETIC published','Open to all','2030-01-01T02:00:00Z','2030-01-01T05:00:00Z'),
      ($1,'SYNTHETIC draft',NULL,'2030-02-01T02:00:00Z','2030-02-01T05:00:00Z'),
      ($1,'SYNTHETIC canceled',NULL,'2030-03-01T02:00:00Z','2030-03-01T05:00:00Z'),
      ($1,'SYNTHETIC legacy',NULL,'2029-01-01T02:00:00Z','2029-01-01T05:00:00Z') RETURNING id,title`,[tenant])).rows;
    const id=(t:string)=>ids.find((r:{title:string})=>r.title===t).id;
    await pool.query(`INSERT INTO event_details(event_id,tenant_id,timezone,status) VALUES
      ($1,$4,'America/Los_Angeles','published'),($2,$4,'UTC','draft'),($3,$4,'UTC','canceled')`,
      [id("SYNTHETIC published"),id("SYNTHETIC draft"),id("SYNTHETIC canceled"),tenant]);
    const events=(await request(app).get(`/api/public/${slug}/events`).expect(200)).body.events;
    expect(events.map((e:{title:string})=>e.title)).toEqual(["SYNTHETIC published","SYNTHETIC legacy"]);
    expect(events[0]).toMatchObject({timezone:"America/Los_Angeles",description:"Open to all",featured:false});
    expect((await request(app).get(`/api/public/${otherSlug}/events`).expect(200)).body.events).toEqual([]);
  });
});
