import {pool,type PoolClient} from "@workspace/db";
import {z} from "zod";
import {audit,authorize,fail,memberOf,owner,pagination,rate,text,transaction,uuid,type Actor} from "./core";

// Every member view checks the full ancestor chain, in both block directions.
async function visible(c:PoolClient|typeof pool,a:Actor,id:string){
  const rows=(await c.query(`WITH RECURSIVE ancestors AS (
    SELECT p.*,0 AS depth FROM cbt_posts p WHERE tenant_id=$1 AND id=$2
    UNION ALL SELECT p.*,a.depth+1 FROM cbt_posts p JOIN ancestors a ON p.id=a.parent_id AND p.tenant_id=a.tenant_id WHERE a.depth<9
  ) SELECT *,EXISTS(SELECT 1 FROM cbt_blocks b WHERE b.tenant_id=$1
    AND ((b.member_id=$3 AND b.author_id=ancestors.author_id) OR (b.author_id=$3 AND b.member_id=ancestors.author_id))) AS blocked
    FROM ancestors`,[a.tenantId,id,a.id])).rows;
  if(!rows.length||rows.some(r=>r.status!=="visible"||r.blocked))fail(404,"Content not found");
  return rows;
}
export async function moderator(a:Actor,c:PoolClient|typeof pool=pool){
  if(a.role==="owner")return;
  if(a.role!=="member"||!(await c.query("SELECT 1 FROM cbt_member_controls WHERE tenant_id=$1 AND member_id=$2 AND moderator",[a.tenantId,a.id])).rowCount)fail(403,"Moderator access required");
}
async function canPost(c:PoolClient,a:Actor){
  if(a.role!=="member")fail(403,"Member account required");
  await memberOf(c,a.tenantId,a.id);
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[a.tenantId+":"+a.id]);
  if((await c.query("SELECT 1 FROM cbt_member_controls WHERE tenant_id=$1 AND member_id=$2 AND suspended_until>now()",[a.tenantId,a.id])).rowCount)fail(403,"Posting is suspended");
  await rate(c,a,"community-write",12);
}
const postInput=z.object({body:text(3000),topic:text(60).default("general"),parentId:uuid.nullable().default(null)}).strict();
export async function createPost(a:Actor,input:unknown){
  await authorize(a.tenantId,"community");const v=postInput.parse(input);
  return transaction(async c=>{
    await canPost(c,a);
    // Global tenant content lock keeps ancestor moderation and reply creation coherent.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[a.tenantId+":community"]);
    let topic=v.topic;
    if(v.parentId){const parents=await visible(c,a,v.parentId);if(parents.length>=8)fail(400,"Maximum reply depth reached");topic=parents[0].topic;}
    const r=(await c.query("INSERT INTO cbt_posts(tenant_id,author_id,parent_id,topic,body) VALUES($1,$2,$3,$4,$5) RETURNING *",[a.tenantId,a.id,v.parentId,topic,v.body])).rows[0];
    await audit(c,a,"community.created",r.id);return r;
  });
}
export async function feed(a:Actor,input:unknown){
  await authorize(a.tenantId,"community");if(a.role!=="member")fail(403,"Member access required");
  const q=pagination.extend({topic:z.string().max(60).optional(),parentId:uuid.optional()}).strict().parse(input);
  if(q.parentId)await visible(pool,a,q.parentId);
  const rows=(await pool.query(`WITH RECURSIVE ancestry AS (
    SELECT id AS descendant,id,parent_id,author_id,status,0 AS depth FROM cbt_posts WHERE tenant_id=$1
    UNION ALL SELECT a.descendant,p.id,p.parent_id,p.author_id,p.status,a.depth+1 FROM ancestry a
      JOIN cbt_posts p ON p.tenant_id=$1 AND p.id=a.parent_id WHERE a.depth<9
    ), allowed AS(SELECT p.* FROM cbt_posts p WHERE p.tenant_id=$1
      AND (($2::uuid IS NULL AND p.parent_id IS NULL) OR p.parent_id=$2) AND ($4::text IS NULL OR p.topic=$4)
      AND NOT EXISTS(SELECT 1 FROM ancestry a WHERE a.descendant=p.id AND (a.status<>'visible' OR EXISTS(
        SELECT 1 FROM cbt_blocks b WHERE b.tenant_id=$1 AND ((b.member_id=$3 AND b.author_id=a.author_id) OR (b.author_id=$3 AND b.member_id=a.author_id))))))
    SELECT p.*,count(*) OVER()::int AS total,
    (SELECT count(*)::int FROM cbt_reactions r WHERE r.tenant_id=p.tenant_id AND r.post_id=p.id AND NOT EXISTS(
      SELECT 1 FROM cbt_blocks b WHERE b.tenant_id=p.tenant_id AND ((b.member_id=$3 AND b.author_id=r.member_id) OR (b.author_id=$3 AND b.member_id=r.member_id)))) AS reactions
    FROM allowed p ORDER BY p.created_at DESC,p.id DESC LIMIT $5 OFFSET $6`,
    [a.tenantId,q.parentId??null,a.id,q.topic??null,q.pageSize,(q.page-1)*q.pageSize])).rows;
  return {items:rows,total:rows[0]?.total??0,page:q.page,pageSize:q.pageSize};
}
export async function getPost(a:Actor,id:string){
  await authorize(a.tenantId,"community");if(a.role!=="member")fail(403,"Member access required");uuid.parse(id);
  return (await visible(pool,a,id))[0];
}
export async function editPost(a:Actor,id:string,body:string|null){
  await authorize(a.tenantId,"community");uuid.parse(id);if(body!==null)text(3000).parse(body);
  return transaction(async c=>{
    if(body!==null)await canPost(c,a);
    else{
      if(a.role!=="member")fail(403,"Member access required");
      await memberOf(c,a.tenantId,a.id);await rate(c,a,"community-delete",12);
    }
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[a.tenantId+":community"]);
    const row=body!==null?(await visible(c,a,id))[0]:
      (await c.query("SELECT id,author_id FROM cbt_posts WHERE tenant_id=$1 AND id=$2",[a.tenantId,id])).rows[0];
    if(!row)fail(404,"Content not found");if(row.author_id!==a.id)fail(403,"Only the author may change content");
    const r=(await c.query("UPDATE cbt_posts SET body=$3,status=$4,updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *",[a.tenantId,id,body??"",body===null?"deleted":"visible"])).rows[0];
    await audit(c,a,body===null?"community.deleted":"community.edited",id);return r;
  });
}
export async function react(a:Actor,id:string,reaction:string|null){
  await authorize(a.tenantId,"community");uuid.parse(id);if(a.role!=="member")fail(403,"Member access required");
  if(reaction!==null)z.enum(["like","cheers","helpful"]).parse(reaction);
  return transaction(async c=>{
    await canPost(c,a);await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[a.tenantId+":community"]);await visible(c,a,id);
    if(reaction===null)await c.query("DELETE FROM cbt_reactions WHERE tenant_id=$1 AND post_id=$2 AND member_id=$3",[a.tenantId,id,a.id]);
    else await c.query("INSERT INTO cbt_reactions VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,post_id,member_id) DO UPDATE SET reaction=$4",[a.tenantId,id,a.id,reaction]);
    return {reaction};
  });
}
export async function report(a:Actor,id:string,reason:string){
  await authorize(a.tenantId,"community");uuid.parse(id);text(500).parse(reason);if(a.role!=="member")fail(403,"Member access required");
  return transaction(async c=>{
    await rate(c,a,"report",5);await visible(c,a,id);
    await c.query("INSERT INTO cbt_reports(tenant_id,post_id,member_id,reason) VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id,post_id,member_id) DO NOTHING",[a.tenantId,id,a.id,reason]);
    await audit(c,a,"community.reported",id);return {reported:true};
  });
}
export async function block(a:Actor,id:string,blocked:boolean){
  await authorize(a.tenantId,"community");uuid.parse(id);if(a.role!=="member"||id===a.id)fail(403,"Cannot block this author");
  return transaction(async c=>{
    await memberOf(c,a.tenantId,id);await rate(c,a,"block",10);
    if(blocked)await c.query("INSERT INTO cbt_blocks VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[a.tenantId,a.id,id]);
    else await c.query("DELETE FROM cbt_blocks WHERE tenant_id=$1 AND member_id=$2 AND author_id=$3",[a.tenantId,a.id,id]);
    return {blocked};
  });
}
export async function moderationQueue(a:Actor,input:unknown){
  await authorize(a.tenantId,"community");await moderator(a);const q=pagination.parse(input);
  return {items:(await pool.query(`SELECT p.*,count(*) OVER()::int AS total,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'reason',r.reason,'status',r.status)) FROM cbt_reports r WHERE r.tenant_id=p.tenant_id AND r.post_id=p.id),'[]') AS reports
    FROM cbt_posts p WHERE p.tenant_id=$1 AND (p.status<>'visible' OR EXISTS(SELECT 1 FROM cbt_reports r WHERE r.tenant_id=p.tenant_id AND r.post_id=p.id AND r.status='open'))
    ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,[a.tenantId,q.pageSize,(q.page-1)*q.pageSize])).rows,page:q.page};
}
export async function moderate(a:Actor,id:string,input:unknown){
  await authorize(a.tenantId,"community");uuid.parse(id);const v=z.object({action:z.enum(["hide","restore","remove","resolve"]),reason:text(500)}).strict().parse(input);
  return transaction(async c=>{
    await moderator(a,c);await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[a.tenantId+":community"]);
    const row=(await c.query("SELECT * FROM cbt_posts WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[a.tenantId,id])).rows[0];
    if(!row)fail(404,"Post not found");
    if(v.action!=="resolve"&&["removed","deleted"].includes(row.status))fail(409,"Removed or deleted content cannot be reactivated");
    if(v.action==="restore"&&row.status!=="hidden")fail(409,"Only hidden content can be restored");
    if(v.action!=="resolve")await c.query("UPDATE cbt_posts SET status=$3,body=CASE WHEN $3='removed' THEN '' ELSE body END,updated_at=now() WHERE tenant_id=$1 AND id=$2",
      [a.tenantId,id,v.action==="hide"?"hidden":v.action==="restore"?"visible":"removed"]);
    await c.query("UPDATE cbt_reports SET status='resolved' WHERE tenant_id=$1 AND post_id=$2",[a.tenantId,id]);
    await audit(c,a,"community."+v.action,id,{reason:v.reason});return {action:v.action};
  });
}
export async function controlMember(a:Actor,id:string,input:unknown){
  await authorize(a.tenantId,"community");uuid.parse(id);
  const v=z.object({moderator:z.boolean().optional(),suspendedUntil:z.string().datetime({offset:true}).nullable().optional(),reason:text(500)}).strict().parse(input);
  return transaction(async c=>{
    await moderator(a,c);if(v.moderator!==undefined)owner(a);await memberOf(c,a.tenantId,id);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[a.tenantId+":"+id]);
    await c.query("INSERT INTO cbt_member_controls(tenant_id,member_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[a.tenantId,id]);
    if(v.moderator!==undefined)await c.query("UPDATE cbt_member_controls SET moderator=$3 WHERE tenant_id=$1 AND member_id=$2",[a.tenantId,id,v.moderator]);
    if(v.suspendedUntil!==undefined)await c.query("UPDATE cbt_member_controls SET suspended_until=$3 WHERE tenant_id=$1 AND member_id=$2",[a.tenantId,id,v.suspendedUntil]);
    await audit(c,a,"community.member_control",id,v);return {updated:true};
  });
}
