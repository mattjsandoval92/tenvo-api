import {z} from "zod";
import {pool} from "@workspace/db";
import {audit,authorize,fail,owner,pagination,text,transaction,uuid,type Actor} from "./core";

export const barInput=z.object({
  name:text(),city:z.string().trim().max(120).default(""),address:z.string().trim().max(500).default(""),
  lat:z.number().min(-90).max(90).nullable().default(null),lng:z.number().min(-180).max(180).nullable().default(null),
  verification:z.enum(["unverified","verified","disputed"]).default("unverified"),sourceKey:text(),
}).strict().refine(v=>(v.lat===null)===(v.lng===null),"Provide both coordinates or neither");
export const readingInput=z.object({barId:uuid,sourceKey:text(),source:text(500),temperature:z.number().finite().min(-100).max(200),
  unit:z.enum(["C","F"]).nullable().default(null),measuredAt:z.string().datetime({offset:true}).nullable().default(null)}).strict();
export async function saveBar(a:Actor,input:unknown){
  await authorize(a.tenantId,"directory");owner(a);const v=barInput.parse(input);
  return transaction(async c=>{
    const r=await c.query(`INSERT INTO cbt_bars(tenant_id,name,city,address,lat,lng,verification,source_key,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now())
      ON CONFLICT(tenant_id,source_key) DO UPDATE SET name=excluded.name,city=excluded.city,address=excluded.address,lat=excluded.lat,lng=excluded.lng,verification=excluded.verification RETURNING *`,
    [a.tenantId,v.name,v.city,v.address,v.lat,v.lng,v.verification,v.sourceKey]);
    await audit(c,a,"bar.saved",r.rows[0].id);return r.rows[0];
  });
}
/** Remove a bar with its readings and video. Partner bars with staff locations are kept: unassign them first. */
export async function deleteBar(a:Actor,barId:string){
  await authorize(a.tenantId,"directory");owner(a);
  return transaction(async c=>{
    const bar=(await c.query("SELECT id,name FROM cbt_bars WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[a.tenantId,barId])).rows[0];
    if(!bar)fail(404,"Bar not found");
    if((await c.query("SELECT 1 FROM cbt_locations WHERE tenant_id=$1 AND bar_id=$2 LIMIT 1",[a.tenantId,barId])).rowCount)
      fail(409,"This bar has staff locations. Remove them under Import and advanced tools first.");
    await c.query("DELETE FROM cbt_partners WHERE tenant_id=$1 AND bar_id=$2",[a.tenantId,barId]);
    await c.query("DELETE FROM cbt_bars WHERE tenant_id=$1 AND id=$2",[a.tenantId,barId]);
    await audit(c,a,"bar.deleted",barId,{name:bar.name});return {deleted:true,id:barId};
  });
}
export async function saveReading(a:Actor,input:unknown){
  await authorize(a.tenantId,"directory");owner(a);const v=readingInput.parse(input);
  return transaction(async c=>{
    if(!(await c.query("SELECT 1 FROM cbt_bars WHERE tenant_id=$1 AND id=$2",[a.tenantId,v.barId])).rowCount)fail(404,"Bar not found");
    const r=await c.query(`INSERT INTO cbt_readings(tenant_id,bar_id,source_key,source,temperature,unit,measured_at) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(tenant_id,source_key) DO NOTHING RETURNING *`,[a.tenantId,v.barId,v.sourceKey,v.source,v.temperature,v.unit,v.measuredAt]);
    const row=r.rows[0]??(await c.query("SELECT * FROM cbt_readings WHERE tenant_id=$1 AND source_key=$2",[a.tenantId,v.sourceKey])).rows[0];
    if(!r.rowCount&&(row.bar_id!==v.barId||Number(row.temperature)!==v.temperature||row.unit!==v.unit||row.source!==v.source||
      (row.measured_at?new Date(row.measured_at).toISOString():null)!==(v.measuredAt?new Date(v.measuredAt).toISOString():null)))fail(409,"Source key already identifies a different reading");
    if(r.rowCount)await audit(c,a,"reading.imported",row.id);return row;
  });
}
const directoryQuery=pagination.extend({
  name:z.string().max(200).optional(),city:z.string().max(120).optional(),
  lat:z.coerce.number().min(-90).max(90).optional(),lng:z.coerce.number().min(-180).max(180).optional(),
  radiusKm:z.coerce.number().positive().max(1000).optional(),
  minTemp:z.coerce.number().finite().optional(),maxTemp:z.coerce.number().finite().optional(),
  unit:z.enum(["C","F","unknown"]).optional(),
}).strict().refine(v=>(v.lat===undefined)===(v.lng===undefined),"Both search coordinates required")
 .refine(v=>v.radiusKm===undefined||v.lat!==undefined,"Coordinates required for radius");
export async function directory(a:Actor,input:unknown){
  await authorize(a.tenantId,"directory");const q=directoryQuery.parse(input);
  // Search coordinates stay in transient SQL parameters and are never saved to a member profile or request audit.
  const result=await pool.query(`WITH entries AS (
    SELECT b.*,r.temperature,r.unit,r.source,r.measured_at,r.id AS reading_id,
    CASE WHEN $4::float8 IS NOT NULL AND b.lat IS NOT NULL THEN
      6371*2*asin(sqrt(least(1.0,power(sin(radians(b.lat-$4)/2),2)+cos(radians($4))*cos(radians(b.lat))*power(sin(radians(b.lng-$5)/2),2)))) ELSE NULL END AS distance_km,
    EXISTS(SELECT 1 FROM cbt_partners p WHERE p.tenant_id=b.tenant_id AND p.bar_id=b.id AND p.enrolled) AS partner
    FROM cbt_bars b LEFT JOIN LATERAL(SELECT * FROM cbt_readings WHERE tenant_id=b.tenant_id AND bar_id=b.id ORDER BY measured_at DESC NULLS LAST,id DESC LIMIT 1) r ON true
    WHERE b.tenant_id=$1 AND ($2::text IS NULL OR b.name ILIKE '%'||$2||'%') AND ($3::text IS NULL OR b.city ILIKE '%'||$3||'%')
  ), filtered AS(SELECT * FROM entries WHERE ($6::float8 IS NULL OR distance_km<=$6)
    AND ($7::text IS NULL OR ($7='unknown' AND unit IS NULL) OR unit=$7)
    AND ($8::float8 IS NULL OR (unit IS NOT NULL AND (CASE WHEN unit='F' THEN (temperature-32)*5/9 ELSE temperature END)>=$8))
    AND ($9::float8 IS NULL OR (unit IS NOT NULL AND (CASE WHEN unit='F' THEN (temperature-32)*5/9 ELSE temperature END)<=$9)))
    SELECT *,count(*) OVER()::int AS total FROM filtered ORDER BY distance_km ASC NULLS LAST,name,id LIMIT $10 OFFSET $11`,
  [a.tenantId,q.name??null,q.city??null,q.lat??null,q.lng??null,q.radiusKm??null,q.unit??null,q.minTemp??null,q.maxTemp??null,q.pageSize,(q.page-1)*q.pageSize]);
  return {items:result.rows,page:q.page,pageSize:q.pageSize,total:result.rows[0]?.total??0,temperatureFilterUnit:"C"};
}
