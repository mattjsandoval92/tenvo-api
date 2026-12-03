// Turns a curated public temperature list into the JSON the owner dashboard's "Run import" accepts
// (POST /api/cbt/admin/import: up to 200 rows of {bar, reading}). Writes nothing to any database.
//
//   node scripts/src/cbt-build-import.mjs <reference.json> [--unit F|C|unknown] > import.json
//
// Bars are keyed by name + city, so several readings of one bar attach to the same bar, and re-running
// the import with the same file changes nothing. Exact duplicate rows in the source are skipped.
import {readFile} from "node:fs/promises";

const [file,...flags]=process.argv.slice(2);
if(!file){console.error("Usage: node scripts/src/cbt-build-import.mjs <reference.json> [--unit F|C|unknown]");process.exit(1)}
const unitFlag=flags.includes("--unit")?flags[flags.indexOf("--unit")+1]:"F";
if(!["F","C","unknown"].includes(unitFlag)){console.error("--unit must be F, C or unknown");process.exit(1)}
const unit=unitFlag==="unknown"?null:unitFlag;
const slug=s=>String(s??"").normalize("NFKD").replace(/[̀-ͯ]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
const data=JSON.parse(await readFile(file,"utf8"));
const seen=new Set(),rows=[];
for(const v of data.venues){
  const exact=[v.id,v.name,v.city,v.reportedTemperature].join("|");
  if(seen.has(exact))continue;seen.add(exact);
  const mapped=typeof v.latitude==="number"&&typeof v.longitude==="number";
  rows.push({
    bar:{sourceKey:`directory:${slug(v.name)}:${slug(v.city)}`,name:v.name,city:v.city??"",address:v.address??"",
      lat:mapped?v.latitude:null,lng:mapped?v.longitude:null,verification:"unverified"},
    reading:{sourceKey:`reading:${v.id}`,source:`${data.source} (public listing, observed ${data.observedDate})`,
      temperature:v.reportedTemperature,unit,measuredAt:v.measuredAt??null},
  });
}
if(rows.length>200){console.error(`${rows.length} rows: split the source into files of 200 or fewer.`);process.exit(1)}
process.stdout.write(JSON.stringify(rows,null,1)+"\n");
console.error(`${rows.length} rows, ${new Set(rows.map(r=>r.bar.sourceKey)).size} bars, unit ${unit??"unknown"}.`);
