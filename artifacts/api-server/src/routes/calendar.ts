export function canonicalZone(value: unknown): string {
 if(typeof value!=='string'||!value.trim())throw Error('Choose an event timezone.');
 try{return new Intl.DateTimeFormat('en-US',{timeZone:value.trim()}).resolvedOptions().timeZone;}catch{throw Error('Enter a valid timezone, such as America/Los_Angeles.');}
}
function wall(date:Date,zone:string){const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date);const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;}
export function eventInstant(value:unknown,zone:string):Date{
 if(typeof value!=='string')throw Error('Enter a start and end time.');
 if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)){const d=new Date(value);if(Number.isFinite(+d))return d;}
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value))throw Error('Enter a valid event date and time.');
 const target=value.length===16?value+':00':value;const naive=Date.parse(target+'Z');
 if(!Number.isFinite(naive)||new Date(naive).toISOString().slice(0,19)!==target)throw Error('Enter a valid calendar date.');
 const matches=new Set<number>();
 for(const hours of [-36,0,36]){const probe=new Date(naive+hours*3600000);const offset=Date.parse(wall(probe,zone)+'Z')-+probe;const candidate=naive-offset;if(wall(new Date(candidate),zone)===target)matches.add(candidate);}
 if(matches.size!==1)throw Error(matches.size?'This time occurs twice during the daylight-saving change. Choose another time.':'This local time does not exist during the daylight-saving change. Choose another time.');
 return new Date([...matches][0]);
}
export function monthWindow(now=new Date(),zone='America/Los_Angeles'){
 const local=wall(now,zone);const year=+local.slice(0,4),month=+local.slice(5,7);const next=new Date(Date.UTC(year,month,1));const key=local.slice(0,7);
 return {key,year,month,start:eventInstant(key+'-01T00:00',zone),end:eventInstant(next.toISOString().slice(0,7)+'-01T00:00',zone)};
}
