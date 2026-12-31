import express,{Router} from "express";
import {deleteBarVideo,getBarVideo,setBarVideo} from "./videos";
import {pool} from "@workspace/db";
import {z} from "zod";
import {requireMember,requireStaff} from "../middlewares/auth";
import {actor,authorize,capabilities,endpoint,isSynthetic,owner,pagination,uuid} from "./core";
import {deleteBar,directory,saveBar,saveReading} from "./directory";
import {MAX_BYTES,approveUpload,discardUpload,getUpload,listUploads,previewCsv,submitCsv} from "./csv-import";
import {assignStaff,enrollPartner,redeemOffer,saveLocation,saveOffer} from "./offers";
import * as community from "./community";
import * as shop from "./shopify";
import {baseUrls} from "../config/base-urls";

export const cbtWebhooks=Router();
cbtWebhooks.post("/:tenantId",express.raw({type:"application/json",limit:"100kb"}),endpoint(async(req,res)=>{
  if(!Buffer.isBuffer(req.body)){res.status(400).json({message:"Raw signed request required"});return}
  res.json(await shop.webhook(uuid.parse(req.params.tenantId),req.get("x-shopify-shop-domain")??"",req.get("x-shopify-topic")??"",req.body,req.get("x-shopify-hmac-sha256")??""));
}));
const router=Router();
// Availability is decided per business (see authorize in core.ts), not per environment.
router.use("/admin",requireStaff("staff"));
router.use("/staff",requireStaff("staff"));
router.use("/member",requireMember);
router.use(["/admin","/staff"],(req,res,next)=>{
  if(["GET","HEAD","OPTIONS"].includes(req.method)){next();return}
  try{if(new URL(req.get("origin")??"").origin===new URL(baseUrls.admin).origin){next();return}}catch{}
  res.status(403).json({message:"Open the configured owner dashboard to make changes"});
});
router.use(["/admin","/staff","/member"],(req,res,next)=>{authorize(actor(req).tenantId).then(()=>next()).catch(()=>res.status(403).json({message:"Cold Beer Tracker business access required"}))});

router.get("/admin/state",endpoint(async(req,res)=>{
  const a=actor(req);owner(a);
  const granted=await capabilities(a.tenantId);
  const data=await Promise.all([
    pool.query("SELECT * FROM cbt_bars WHERE tenant_id=$1 ORDER BY name",[a.tenantId]),
    pool.query("SELECT * FROM cbt_locations WHERE tenant_id=$1 ORDER BY name",[a.tenantId]),
    pool.query("SELECT * FROM cbt_partners WHERE tenant_id=$1",[a.tenantId]),
    pool.query("SELECT * FROM cbt_offers WHERE tenant_id=$1 ORDER BY name",[a.tenantId]),
    pool.query("SELECT id,name,role FROM staff_users WHERE tenant_id=$1 AND active",[a.tenantId]),
    pool.query("SELECT * FROM cbt_assignments WHERE tenant_id=$1",[a.tenantId]),
    pool.query("SELECT id,name FROM members WHERE tenant_id=$1 ORDER BY name LIMIT 200",[a.tenantId]),
    pool.query("SELECT id,name FROM plans WHERE tenant_id=$1 ORDER BY name",[a.tenantId]),
    pool.query("SELECT * FROM cbt_member_controls WHERE tenant_id=$1",[a.tenantId]),
  ]);
  res.json({bars:data[0].rows,locations:data[1].rows,partners:data[2].rows,offers:data[3].rows,staff:data[4].rows,assignments:data[5].rows,
    members:data[6].rows,plans:data[7].rows,memberControls:data[8].rows,store:granted.has("store")?await shop.storeStatus(a):null,
    capabilities:[...granted],synthetic:await isSynthetic(a.tenantId),liveOffersEnabled:false});
}));
// Bars page: every bar with its latest reading and how many readings it has, in one request.
router.get("/admin/bars/summary",endpoint(async(req,res)=>{
  const a=actor(req);owner(a);await authorize(a.tenantId,"directory");
  const r=await pool.query(`SELECT b.id,b.name,b.city,b.address,b.lat,b.lng,b.verification,b.source_key,b.created_at,
      r.temperature,r.unit,r.measured_at,r.source,
      (SELECT count(*)::int FROM cbt_readings x WHERE x.tenant_id=b.tenant_id AND x.bar_id=b.id) AS readings,
      EXISTS(SELECT 1 FROM cbt_partners p WHERE p.tenant_id=b.tenant_id AND p.bar_id=b.id AND p.enrolled) AS partner
    FROM cbt_bars b LEFT JOIN LATERAL(SELECT * FROM cbt_readings WHERE tenant_id=b.tenant_id AND bar_id=b.id ORDER BY measured_at DESC NULLS LAST,id DESC LIMIT 1) r ON true
    WHERE b.tenant_id=$1 ORDER BY b.name,b.id LIMIT 2000`,[a.tenantId]);
  res.json({bars:r.rows});
}));
// One bar's reading history, newest first.
router.get("/admin/bars/:barId/readings",endpoint(async(req,res)=>{
  const a=actor(req);owner(a);await authorize(a.tenantId,"directory");
  const barId=uuid.parse(req.params.barId);
  const r=await pool.query("SELECT id,temperature,unit,measured_at,source FROM cbt_readings WHERE tenant_id=$1 AND bar_id=$2 ORDER BY measured_at DESC NULLS LAST,id DESC LIMIT 100",[a.tenantId,barId]);
  res.json({readings:r.rows});
}));
router.get("/admin/directory",endpoint(async(req,res)=>res.json(await directory(actor(req),req.query))));
router.post("/admin/bars",endpoint(async(req,res)=>res.status(201).json(await saveBar(actor(req),req.body))));
router.delete("/admin/bars/:id",endpoint(async(req,res)=>res.json(await deleteBar(actor(req),uuid.parse(req.params.id)))));
router.post("/admin/readings",endpoint(async(req,res)=>res.status(201).json(await saveReading(actor(req),req.body))));
router.post("/admin/import",endpoint(async(req,res)=>{
  owner(actor(req));const rows=z.array(z.object({bar:z.unknown(),reading:z.record(z.string(),z.unknown()).optional()}).strict()).min(1).max(200).parse(req.body);
  // Imports are restartable per source key. Explicit partial progress lets a corrected file resume safely.
  let imported=0;
  for(const item of rows){try{const bar=await saveBar(actor(req),item.bar);if(item.reading)await saveReading(actor(req),{...item.reading,barId:bar.id});imported++}
    catch{res.status(400).json({message:"Import stopped at invalid row; correct and retry with the same source keys",imported,failedRow:imported+1});return}}
  res.json({imported,synthetic:await isSynthetic(actor(req).tenantId)});
}));
router.put("/admin/partners/:barId",endpoint(async(req,res)=>res.json(await enrollPartner(actor(req),uuid.parse(req.params.barId),z.object({enrolled:z.boolean()}).strict().parse(req.body).enrolled))));
// Spreadsheet upload: the CSV is the raw body (it can be larger than the JSON limit); options ride in the query.
const csvParser=express.text({type:["text/csv","text/plain","application/csv","application/vnd.ms-excel"],limit:MAX_BYTES});
const csvBody:express.RequestHandler=(req,res,next)=>csvParser(req,res,(err?:unknown)=>{
  if(!err){next();return}
  const status=(err as {status?:number}).status===413?413:400;
  res.status(status).json({message:status===413?"This file is over 2 MB. Split it into smaller files.":"Couldn't read this file. Save it as CSV and try again."});
});
const csvJson=(v:unknown)=>{try{return typeof v==="string"&&v?JSON.parse(v):undefined}catch{return null}};
const csvOptions=(q:Record<string,unknown>)=>{const mapping=csvJson(q.mapping),separate=csvJson(q.separate);
  return {...(mapping!==undefined?{mapping}:{}),...(separate!==undefined?{separate}:{}),...(q.defaultUnit?{defaultUnit:q.defaultUnit}:{})}};
router.post("/admin/bars/import-csv/preview",csvBody,endpoint(async(req,res)=>{
  const body=req.body;if(typeof body!=="string"||!body.trim()){res.status(400).json({message:"Upload a CSV file."});return}
  res.json(await previewCsv(actor(req),body,csvOptions(req.query as Record<string,unknown>)));
}));
router.post("/admin/bars/import-csv",csvBody,endpoint(async(req,res)=>{
  const body=req.body;if(typeof body!=="string"||!body.trim()){res.status(400).json({message:"Upload a CSV file."});return}
  const fileName=typeof req.query.fileName==="string"?req.query.fileName.replace(/[^\w .()-]/g,"").slice(0,120):"";
  // Saved for review: nothing changes in the directory until an owner approves it.
  res.status(201).json(await submitCsv(actor(req),body,csvOptions(req.query as Record<string,unknown>),fileName));
}));
router.get("/admin/bars/csv-uploads",endpoint(async(req,res)=>{res.json(await listUploads(actor(req)))}));
router.get("/admin/bars/csv-uploads/:id",endpoint(async(req,res)=>{res.json(await getUpload(actor(req),req.params.id))}));
router.post("/admin/bars/csv-uploads/:id/approve",endpoint(async(req,res)=>{res.json(await approveUpload(actor(req),req.params.id,req.body&&Object.keys(req.body).length?req.body:undefined))}));
router.post("/admin/bars/csv-uploads/:id/discard",endpoint(async(req,res)=>{res.json(await discardUpload(actor(req),req.params.id))}));
router.get("/admin/bars/:id/video",endpoint(async(req,res)=>res.json(await getBarVideo(actor(req),uuid.parse(req.params.id)))));
router.put("/admin/bars/:id/video",endpoint(async(req,res)=>res.json(await setBarVideo(actor(req),uuid.parse(req.params.id),req.body))));
router.delete("/admin/bars/:id/video",endpoint(async(req,res)=>res.json(await deleteBarVideo(actor(req),uuid.parse(req.params.id)))));
router.post("/admin/locations",endpoint(async(req,res)=>res.status(201).json(await saveLocation(actor(req),req.body))));
router.put("/admin/assignments",endpoint(async(req,res)=>res.json(await assignStaff(actor(req),req.body))));
router.post("/admin/offers",endpoint(async(req,res)=>res.json(await saveOffer(actor(req),req.body))));
router.get("/staff/state",endpoint(async(req,res)=>{
  const a=actor(req);await authorize(a.tenantId,"offers");
  const locations=(await pool.query(`SELECT l.* FROM cbt_locations l WHERE l.tenant_id=$1 AND l.active AND ($2 OR EXISTS(
    SELECT 1 FROM cbt_assignments s WHERE s.tenant_id=l.tenant_id AND s.location_id=l.id AND s.staff_id=$3))`,[a.tenantId,a.role==="owner",a.id])).rows;
  const offers=(await pool.query("SELECT * FROM cbt_offers WHERE tenant_id=$1 AND status='test'",[a.tenantId])).rows;
  res.json({locations,offers,synthetic:true});
}));
router.post("/staff/redemptions",endpoint(async(req,res)=>res.json(await redeemOffer(actor(req),req.body))));
router.get("/admin/audit",endpoint(async(req,res)=>{
  const a=actor(req);owner(a);const q=pagination.parse(req.query);
  res.json({items:(await pool.query("SELECT * FROM cbt_audit WHERE tenant_id=$1 ORDER BY id DESC LIMIT $2 OFFSET $3",[a.tenantId,q.pageSize,(q.page-1)*q.pageSize])).rows});
}));
router.get("/member/directory",endpoint(async(req,res)=>res.json(await directory(actor(req),req.query))));
router.get("/member/offers",endpoint(async(req,res)=>{await authorize(actor(req).tenantId,"offers");res.json({items:(await pool.query("SELECT * FROM cbt_offers WHERE tenant_id=$1",[actor(req).tenantId])).rows,synthetic:true,notice:"Draft/test configurations only; no live commercial offers"})}));
router.get("/member/posts",endpoint(async(req,res)=>res.json(await community.feed(actor(req),req.query))));
router.post("/member/posts",endpoint(async(req,res)=>res.status(201).json(await community.createPost(actor(req),req.body))));
router.get("/member/posts/:id",endpoint(async(req,res)=>res.json(await community.getPost(actor(req),uuid.parse(req.params.id)))));
router.patch("/member/posts/:id",endpoint(async(req,res)=>res.json(await community.editPost(actor(req),uuid.parse(req.params.id),z.object({body:z.string()}).strict().parse(req.body).body))));
router.delete("/member/posts/:id",endpoint(async(req,res)=>res.json(await community.editPost(actor(req),uuid.parse(req.params.id),null))));
router.put("/member/posts/:id/reaction",endpoint(async(req,res)=>res.json(await community.react(actor(req),uuid.parse(req.params.id),z.object({reaction:z.string().nullable()}).strict().parse(req.body).reaction))));
router.post("/member/posts/:id/report",endpoint(async(req,res)=>res.json(await community.report(actor(req),uuid.parse(req.params.id),z.object({reason:z.string()}).strict().parse(req.body).reason))));
router.put("/member/blocks/:id",endpoint(async(req,res)=>res.json(await community.block(actor(req),uuid.parse(req.params.id),z.object({blocked:z.boolean()}).strict().parse(req.body).blocked))));
for(const scope of ["admin","member"]){
  router.get(`/${scope}/moderation`,endpoint(async(req,res)=>res.json(await community.moderationQueue(actor(req),req.query))));
  router.post(`/${scope}/moderation/:id`,endpoint(async(req,res)=>res.json(await community.moderate(actor(req),uuid.parse(req.params.id),req.body))));
  router.put(`/${scope}/member-controls/:id`,endpoint(async(req,res)=>res.json(await community.controlMember(actor(req),uuid.parse(req.params.id),req.body))));
}
router.get("/admin/store",endpoint(async(req,res)=>{owner(actor(req));res.json(await shop.storeStatus(actor(req)))}));
router.post("/admin/store/authorize",endpoint(async(req,res)=>{
  owner(actor(req));res.status(409).json({message:"Authorization pending: per-business connection and permanent myshopify domain required. No global store credentials will be reused."});
}));
router.post("/admin/store/disconnect",endpoint(async(req,res)=>res.json(await shop.disconnect(actor(req)))));
router.get("/admin/store/catalog",endpoint(async(req,res)=>res.json(await shop.products(actor(req),true))));
router.put("/admin/store/products",endpoint(async(req,res)=>res.json(await shop.selectProducts(actor(req),z.object({productIds:z.unknown()}).strict().parse(req.body).productIds))));
router.get("/member/store/catalog",endpoint(async(req,res)=>res.json(await shop.products(actor(req)))));
router.post("/member/store/carts",endpoint(async(req,res)=>res.status(201).json(await shop.createCart(actor(req),z.object({lines:z.unknown()}).strict().parse(req.body).lines))));
router.get("/member/store/carts/:id/checkout",endpoint(async(req,res)=>res.json(await shop.checkout(actor(req),uuid.parse(req.params.id)))));
export default router;
