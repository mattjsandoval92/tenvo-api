import {useEffect,useState} from 'react';
import {api} from './api';
type Campaign={id:string;title:string;body:string;status:string;accepted:number;failed:number;providerAccepted?:number;deliveryFailed?:number;createdAt:string};
export function PushPanel({tenantId}:{tenantId:string|null}){
 const [data,D]=useState<{recipients:number;campaigns:Campaign[]}>({recipients:0,campaigns:[]});
 const [title,T]=useState(''),[body,B]=useState(''),[review,R]=useState(false),[busy,S]=useState(false),[error,E]=useState(''),[notice,N]=useState(''),[requestId,I]=useState('');
 async function load(){try{D(await api('/api/admin/push'));}catch(e){E((e as Error).message)}}
 useEffect(()=>{D({recipients:0,campaigns:[]});T('');B('');R(false);I('');E('');N('');if(tenantId)void load()},[tenantId]);
 async function send(){if(busy)return;S(true);E('');const id=requestId||crypto.randomUUID();I(id);try{const result=await api<{message?:string;campaign:{status:string}}>('/api/admin/push',{method:'POST',body:JSON.stringify({id,title,body,confirm:true})});N(result.message||`Announcement status: ${result.campaign.status}.`);R(false);I('');T('');B('');await load()}catch(e){E((e as Error).message);await load()}finally{S(false)}}
 if(!tenantId)return <section className="panel"><h2>Announcements</h2><p>Select a client workspace first.</p></section>;
 return <section className="panel"><p className="eyebrow">MEMBER NOTIFICATIONS</p><h2>Announcements</h2><p>Send a push notification to members of this workspace who enabled notifications. Email and SMS are separate channels.</p><p><strong>{data.recipients}</strong> opted-in members</p>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 <label>Title<input maxLength={80} value={title} disabled={busy||review} onChange={e=>{T(e.target.value);I('')}}/></label>
 <label>Message<textarea maxLength={240} value={body} disabled={busy||review} onChange={e=>{B(e.target.value);I('')}}/></label><p>{body.length}/240 characters</p>
 {!review?<button disabled={!title.trim()||!body.trim()||!data.recipients||busy} onClick={()=>{R(true);E('')}}>Preview announcement</button>:<div style={{border:'1px solid currentColor',borderRadius:12,padding:20,marginBlock:16}}><h3>Ready to notify {data.recipients} members?</h3><strong>{title}</strong><p>{body}</p><p>This sends immediately. Submitted means accepted by the push service, not guaranteed delivery.</p><button disabled={busy} onClick={()=>void send()}>{busy?'Submitting…':'Send notification'}</button> <button disabled={busy} onClick={()=>R(false)}>Keep editing</button></div>}
 <h3>Send history</h3><button disabled={busy} onClick={()=>void load()}>Refresh status</button>{!data.campaigns.length&&<p>No announcements yet.</p>}{data.campaigns.map(c=><article key={c.id} style={{borderTop:'1px solid currentColor',paddingBlock:16}}><strong>{c.title}</strong><p>{c.body}</p><p>{c.status} · {c.accepted} device submissions · {c.failed} rejected · {c.providerAccepted||0} accepted by Apple/Google · {c.deliveryFailed||0} delivery errors</p><small>{new Date(c.createdAt).toLocaleString()}</small></article>)}
 </section>
}
