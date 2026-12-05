// One video per bar. The file is uploaded first through POST /admin/media; this stores which uploaded
// video (and optional poster image) a bar shows. Saving again replaces it.
import {z} from "zod";
import {pool} from "@workspace/db";
import {audit,authorize,fail,owner,transaction,type Actor} from "./core";
import {ownMedia} from "../server/media-urls";

const videoInput=z.object({
  url:z.string().url(),
  posterUrl:z.string().url().nullable().optional(),
  durationSeconds:z.number().positive().max(24*3600).nullable().optional(),
}).strict();

const view=(r:any)=>r?{url:r.url,posterUrl:r.poster_url,durationSeconds:r.duration_seconds===null?null:Number(r.duration_seconds),updatedAt:r.updated_at}:null;

async function barExists(c:{query:typeof pool.query},tenantId:string,barId:string){
  if(!(await c.query("SELECT 1 FROM cbt_bars WHERE tenant_id=$1 AND id=$2",[tenantId,barId])).rowCount)fail(404,"Bar not found");
}

export async function getBarVideo(a:Actor,barId:string){
  await authorize(a.tenantId,"directory");
  await barExists(pool,a.tenantId,barId);
  const r=(await pool.query("SELECT * FROM cbt_bar_videos WHERE tenant_id=$1 AND bar_id=$2",[a.tenantId,barId])).rows[0];
  return {video:view(r)};
}

export async function setBarVideo(a:Actor,barId:string,input:unknown){
  await authorize(a.tenantId,"directory");owner(a);
  const v=videoInput.parse(input);
  if(!ownMedia(v.url,a.tenantId,"video"))fail(400,"Upload the video first, then save it to the bar.");
  if(v.posterUrl&&!ownMedia(v.posterUrl,a.tenantId,"image"))fail(400,"Upload the poster image first.");
  return transaction(async c=>{
    await barExists(c,a.tenantId,barId);
    const r=await c.query(`INSERT INTO cbt_bar_videos(tenant_id,bar_id,url,poster_url,duration_seconds,updated_at,updated_by) VALUES($1,$2,$3,$4,$5,now(),$6)
      ON CONFLICT(tenant_id,bar_id) DO UPDATE SET url=excluded.url,poster_url=excluded.poster_url,duration_seconds=excluded.duration_seconds,updated_at=now(),updated_by=excluded.updated_by RETURNING *`,
      [a.tenantId,barId,v.url,v.posterUrl??null,v.durationSeconds??null,a.id]);
    await audit(c,a,"bar.video_saved",barId);
    return {video:view(r.rows[0])};
  });
}

export async function deleteBarVideo(a:Actor,barId:string){
  await authorize(a.tenantId,"directory");owner(a);
  return transaction(async c=>{
    await barExists(c,a.tenantId,barId);
    await c.query("DELETE FROM cbt_bar_videos WHERE tenant_id=$1 AND bar_id=$2",[a.tenantId,barId]);
    await audit(c,a,"bar.video_removed",barId);
    return {video:null};
  });
}
