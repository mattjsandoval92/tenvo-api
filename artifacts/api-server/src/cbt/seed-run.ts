import {pool} from "@workspace/db";
import {seedSynthetic} from "./synthetic";
import {saveBar,saveReading} from "./directory";
async function main(){
  const f=await seedSynthetic();
  const bar=await saveBar(f.owner,{name:"SYNTHETIC — Test Taproom",sourceKey:"synthetic-bar-1",city:"Test City",address:"Synthetic address",lat:33.75,lng:-117.87});
  await saveReading(f.owner,{barId:bar.id,sourceKey:"synthetic-reading-1",source:"Synthetic fixture, not an actual measurement",temperature:3,unit:"C",measuredAt:null});
  await saveBar(f.owner,{name:"SYNTHETIC — Unmapped Bar",sourceKey:"synthetic-bar-2",city:"Test City"});
  console.log("Seeded synthetic CBT owner/staff/member fixtures. No real directory import, partner offer or store authorization was activated.");
}
main().catch(()=>{console.error("Synthetic seed failed");process.exitCode=1}).finally(()=>pool.end());
