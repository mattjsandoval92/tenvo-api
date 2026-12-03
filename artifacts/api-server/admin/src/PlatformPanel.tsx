import {useEffect,useState,type FormEvent} from 'react';
import {api} from './api';
type Client={id:string;name:string;slug:string;status:string;members:number;staff:number;memberships:number;cold_beer?:boolean};
// Sections a Cold Beer Tracker owner needs. Sent when the feature is switched on; cleared when it is switched off.
const COLD_BEER_SECTIONS=["coldbeer","members","events","push","socials","brand","staff","settings"];
export function PlatformPanel({onSelect}:{onSelect:()=>Promise<void>}) {
 const [clients,setClients]=useState<Client[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false);
 const [name,setName]=useState(''),[slug,setSlug]=useState('');
 async function refresh(){const data=await api<{tenants:Client[]}>('/api/platform/tenants');setClients(data.tenants);setLoaded(true)}
 useEffect(()=>{refresh().catch(e=>setError(e.message))},[]);
 async function enter(id:string){setBusy(true);setError('');try{await api('/api/staff/switch-tenant',{method:'POST',body:JSON.stringify({tenantId:id})});await onSelect()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function setColdBeer(c:Client,enabled:boolean){setBusy(true);setError('');try{await api(`/api/platform/tenants/${c.id}/cold-beer`,{method:'PUT',body:JSON.stringify({enabled,capabilities:{directory:true,community:false},adminSections:enabled?COLD_BEER_SECTIONS:null})});await refresh()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function create(e:FormEvent){e.preventDefault();setBusy(true);setError('');try{await api('/api/platform/tenants',{method:'POST',body:JSON.stringify({name,slug})});setName('');setSlug('');await refresh()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <section><div className="metric-grid"><div className="metric"><span>Clients</span><strong>{loaded?clients.length:'—'}</strong></div><div className="metric"><span>Members</span><strong>{loaded?clients.reduce((n,c)=>n+c.members,0):'—'}</strong></div><div className="metric"><span>Active memberships</span><strong>{loaded?clients.reduce((n,c)=>n+c.memberships,0):'—'}</strong></div></div>
 {error&&<p role="alert" className="error">{error}</p>}
 <section className="card"><div className="card-heading"><div><p className="eyebrow">TENVO PLATFORM</p><h2>Client workspaces</h2></div><button disabled={busy} onClick={()=>refresh().catch(e=>setError(e.message))}>Refresh</button></div>
 <div className="platform-clients">{clients.map(c=><article className="platform-client" key={c.id}><div><h3>{c.name}</h3><p className="muted">{c.slug} · {c.status}</p></div><p>{c.members} members · {c.staff} staff{c.cold_beer?' · Cold Beer Tracker on':''}</p><div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button disabled={busy||c.status!=='active'} onClick={()=>setColdBeer(c,!c.cold_beer)} data-testid={`button-cold-beer-${c.slug}`}>{c.cold_beer?'Turn off Cold Beer Tracker':'Turn on Cold Beer Tracker'}</button><button className="primary" disabled={busy||c.status!=='active'} onClick={()=>enter(c.id)}>Open workspace</button></div></article>)}</div></section>
 <section className="card"><h2>Add a client</h2><form className="platform-create" onSubmit={create}><label>Business name<input value={name} onChange={e=>setName(e.target.value)} required maxLength={100}/></label><label>Client slug<input value={slug} onChange={e=>setSlug(e.target.value)} placeholder="second-test-client" pattern="[a-z0-9]+(-[a-z0-9]+)*" required maxLength={60}/></label><button className="primary" disabled={busy}>Create workspace</button></form></section></section>;
}
