import {StaffBenefits} from "./StaffBenefits";
import {useEffect,useRef,useState} from 'react';
import {BrowserQRCodeReader,type IScannerControls} from '@zxing/browser';
import {ScanLine,CalendarDays,History,LogOut,Smartphone,CheckCircle2} from 'lucide-react';
import {TvRoot,Button,Badge,Card,Segmented,TabBar,TabItem,EmptyState,BusinessMark} from './ui2';
import {brandStyle,initials,useBusinessBrand} from './business-brand';
import {api,type Session} from './api';
import {EventsPanel} from './EventsPanel';
import './staff-pwa.css';
/* Staff check-in app on Service UI v2. The business's colour is on the main action only. */
type Lookup={member:{id:string;name:string};membership:null|{tier:string;status:string};eligible:boolean;alreadyCheckedIn:boolean};
type Event={id:string;title:string;startAt:string};
export function StaffPwa({session,name,onLogout}:{session:Session;name:string;onLogout:()=>void}){
 const [tab,T]=useState('checkin'),[mode,M]=useState('event'),[events,E]=useState<Event[]>([]),[eventId,EV]=useState(''),[kind,K]=useState('code'),[value,V]=useState(''),[member,U]=useState<Lookup|null>(null),[busy,B]=useState(false),[error,ERR]=useState(''),[success,S]=useState(''),[online,O]=useState(navigator.onLine),[scanning,SC]=useState(false),[recent,R]=useState<any[]>([]),[install,I]=useState<any>(null);
 const video=useRef<HTMLVideoElement>(null),controls=useRef<IScannerControls|null>(null),generation=useRef(0),requestGen=useRef(0),lock=useRef(false),attempt=useRef('');
 const owner=['owner','platform_admin'].includes(session.staff.role);
 const brand=useBusinessBrand(session.tenantSlug),pass=brand?.pass??'member card';
 function stop(){generation.current++;controls.current?.stop();controls.current=null;(video.current?.srcObject as MediaStream|null)?.getTracks().forEach(t=>t.stop());SC(false);}
 function reset(){requestGen.current++;stop();U(null);V('');ERR('');S('');}
 async function request<T>(url:string,body?:unknown):Promise<T>{const c=new AbortController(),timer=setTimeout(()=>c.abort(),15000);try{return await api<T>(url,{signal:c.signal,...(body?{method:'POST',body:JSON.stringify(body)}:{})});}finally{clearTimeout(timer);}}
 async function history(){try{const r=await request<{activity:any[]}>('/api/staff/club/activity');R(r.activity);}catch{ERR('Activity could not be loaded. Check your connection and refresh.');}}
 useEffect(()=>{let active=true;request<{events:Event[]}>('/api/staff/club/events').then(d=>{if(active)E(d.events)}).catch(()=>{if(active)ERR('Events could not be loaded. Reopen this screen to retry.')});const network=()=>{O(navigator.onLine);if(!navigator.onLine)stop();};const visibility=()=>{if(document.hidden)stop();};const prompt=(e:any)=>{e.preventDefault();I(e)};window.addEventListener('online',network);window.addEventListener('offline',network);document.addEventListener('visibilitychange',visibility);window.addEventListener('beforeinstallprompt',prompt);return()=>{active=false;requestGen.current++;stop();window.removeEventListener('online',network);window.removeEventListener('offline',network);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('beforeinstallprompt',prompt)}},[]);
 useEffect(()=>{if(tab==='activity')history();if(tab==='checkin')request<{events:Event[]}>('/api/staff/club/events').then(d=>E(d.events)).catch(()=>ERR('Events could not be loaded. Check your connection.'))},[tab]);
 async function lookup(k:string,v:string){if(lock.current||!navigator.onLine)return;lock.current=true;B(true);ERR('');S('');U(null);const seq=++requestGen.current;try{const r=await request<Lookup>('/api/staff/club/lookup',{[k]:k==='phone'?(v.replace(/[^0-9]/g,'').length===10?'+1'+v.replace(/[^0-9]/g,''):'+'+v.replace(/[^0-9]/g,'')):v.trim(),...(mode==='event'&&eventId?{eventId}:{})});if(seq===requestGen.current){U(r);attempt.current=crypto.randomUUID();}}catch(e){if(seq===requestGen.current)ERR((e as Error).name==='AbortError'?'Lookup timed out. Please retry.':(e as Error).message)}finally{lock.current=false;B(false)}}
 async function scan(){if(busy||!online)return;ERR('');S('');U(null);if(!navigator.mediaDevices?.getUserMedia){ERR('Camera unavailable. Use member code or phone below.');return;}const gen=++generation.current;SC(true);try{const c=await new BrowserQRCodeReader().decodeFromConstraints({video:{facingMode:{ideal:'environment'}},audio:false},video.current!,r=>{if(r&&generation.current===gen){stop();lookup('qrToken',r.getText())}});if(gen!==generation.current)c.stop();else controls.current=c;}catch{if(gen===generation.current){stop();ERR('Allow camera access in browser settings, or use code or phone.')}}}
 async function confirm(){if(!member||lock.current||!online)return;lock.current=true;B(true);ERR('');try{const r=await request<{duplicate:boolean}>(mode==='event'?'/api/staff/club/check-ins':'/api/staff/club/visits',mode==='event'?{eventId,memberId:member.member.id,confirm:true}:{memberId:member.member.id,confirm:true,requestId:attempt.current});S(r.duplicate?'Already recorded. No duplicate added.':mode==='event'?'Attendance confirmed. One event punch saved.':'Visit saved. No event punch awarded.');U(null);V('');}catch(e){ERR((e as Error).name==='AbortError'?'Confirmation was not received. Retry to safely check the same attendance.':(e as Error).message)}finally{lock.current=false;B(false)}}
 const tabs:[string,string,any][]=[['checkin','Check in',ScanLine],['activity','Activity',History],...(owner?[['events','Events',CalendarDays] as [string,string,any]]:[]),['help','Install',Smartphone]];
 const eventNeeded=mode==='event'&&!eventId;
 return <TvRoot className="sp" ><div className="sp-app" style={brandStyle(brand??undefined)}>
 <header className="sp-head">
  <BusinessMark initials={initials(name)}/>
  <div className="sp-head__text"><strong>{name}</strong><span>{session.staff.name}{online?'':' · Offline, check-ins paused'}</span></div>
  <button type="button" className="tv-iconbtn" aria-label="Sign out" disabled={busy} onClick={onLogout}><LogOut size={20}/></button>
 </header>
 {!online&&<p className="sp-banner sp-banner--warn" role="status">You're offline. Check-ins pause until the connection is back.</p>}
 <main className="sp-main">
 {tab==='checkin'&&<>
  <h1 className="sp-title">Check in</h1>
  <div className="sp-row">
   <label className="tv-field"><span className="tv-field__label">Recording</span><select className="tv-field__control" disabled={busy||scanning} value={mode} onChange={e=>{reset();M(e.target.value)}}><option value="event">Event check-in · adds a punch</option><option value="visit">General visit · no punch</option><option value="benefit">Member benefits · redemption</option></select></label>
   {mode==='event'&&<label className="tv-field"><span className="tv-field__label">Event</span><select className="tv-field__control" value={eventId} disabled={busy||scanning} onChange={e=>{reset();EV(e.target.value)}}><option value="">Choose an event</option>{events.map(e=><option key={e.id} value={e.id}>{e.title} · {new Date(e.startAt).toLocaleDateString()}</option>)}</select></label>}
  </div>
  <video ref={video} muted playsInline className="sp-camera" style={{display:scanning?'block':'none'}}/>
  {scanning&&<Button block size="lg" onClick={stop}>Stop camera</Button>}
  {error&&<p className="sp-banner sp-banner--error" role="alert">{error}</p>}
  {success&&<div className="sp-banner sp-banner--ok" role="status"><CheckCircle2 size={20} aria-hidden/><span>{success}</span><Button size="md" onClick={scan}>Scan next member</Button></div>}
  {member?<Card className="sp-member">
   <div className="sp-member__body">
    <span className="tv-field__label">Confirm member</span>
    <h2>{member.member.name}</h2>
    <div className="sp-badges"><Badge tone={member.membership?'brand':'neutral'}>{member.membership?.tier||'No paid tier'}</Badge><Badge tone={member.membership?.status==='active'?'success':'neutral'}>{member.membership?.status?member.membership.status.charAt(0).toUpperCase()+member.membership.status.slice(1):'No membership'}</Badge></div>
    {mode==='event'&&!member.eligible&&<p className="sp-note sp-note--warn" role="alert">An active eligible membership is required for this event.</p>}
    {mode==='event'&&member.alreadyCheckedIn&&<p className="sp-note">Already checked in to this event.</p>}
    {mode==='benefit'?<StaffBenefits key={member.member.id} memberId={member.member.id}/>:<Button variant="primary" className="tv-btn--business" size="lg" block disabled={busy||!online||(mode==='event'&&(!eventId||!member.eligible||member.alreadyCheckedIn))} onClick={confirm}>{busy?'Confirming…':mode==='event'?'Confirm event check-in':'Confirm general visit'}</Button>}
    <Button size="lg" block disabled={busy} onClick={reset}>Find another member</Button>
   </div>
  </Card>:<>
   {!scanning&&<button type="button" className="sp-scan" onClick={scan} disabled={busy||!online||eventNeeded}><ScanLine size={28} aria-hidden/><strong>Scan {pass}</strong><span>{eventNeeded?'Choose an event first':"Point the camera at the member's code"}</span></button>}
   <p className="sp-or">or find by code or phone</p>
   <Segmented label="Find by" value={kind as 'code'|'phone'} onChange={v=>{reset();K(v)}} options={[{value:'code',label:'Member code'},{value:'phone',label:'Phone'}]}/>
   <form className="sp-form" onSubmit={e=>{e.preventDefault();lookup(kind,value)}}>
    <label className="tv-field"><span className="tv-field__label">{kind==='code'?'Four-digit member code':'Phone number'}</span><input className="tv-field__control" inputMode={kind==='code'?'numeric':'tel'} type={kind==='code'?'text':'tel'} maxLength={kind==='code'?4:25} pattern={kind==='code'?'[0-9]{4}':undefined} autoComplete="off" required value={value} onChange={e=>V(e.target.value)} placeholder={kind==='code'?'0000':'(555) 555-0123'}/></label>
    <Button type="submit" variant="primary" className="tv-btn--business" size="lg" block disabled={busy||scanning||!online||!value.trim()||eventNeeded}>{busy?'Looking up…':'Find member'}</Button>
   </form>
   <p className="sp-hint">Finding a member records nothing. You confirm on the next screen.</p>
  </>}
 </>}
 {tab==='activity'&&<>
  <div className="sp-titlerow"><h1 className="sp-title">Activity</h1><Button size="md" onClick={history} disabled={!online}>Refresh</Button></div>
  {error&&<p className="sp-banner sp-banner--error" role="alert">{error}</p>}
  {recent.length===0?<EmptyState icon={<History size={28} aria-hidden/>} title="No check-ins yet" body="Check-ins and visits you confirm show up here."/>:<Card><ul className="sp-list">{recent.map(r=><li key={r.id}><strong>{r.memberName}</strong><span>{r.eventTitle||'General visit'}</span><time dateTime={r.at}>{new Date(r.at).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}</time></li>)}</ul></Card>}
 </>}
 {tab==='events'&&owner&&<EventsPanel tenantId={session.tenantId}/>}
 {tab==='help'&&<>
  <h1 className="sp-title">Ready for your shift</h1>
  {install&&<Button variant="primary" className="tv-btn--business" size="lg" block onClick={async()=>{await install.prompt();I(null)}}>Install staff app</Button>}
  <Card><div className="sp-help">
   <h2>Add to your home screen</h2><p>iPhone: open this page in Safari, tap Share, then Add to Home Screen. Android: open it in Chrome and choose Install app.</p>
   <h2>Camera access</h2><p>Allow the camera when asked. If it's blocked, turn it on in your browser's site settings. Member code and phone work without the camera.</p>
   <h2>Stay connected</h2><p>Check-ins need a connection. Wait for the confirmation before letting a member in. If a request times out, try again: the same event won't add a second punch, and repeat visits within five minutes count once.</p>
   <a className="tv-link" href="/admin/">Open the full dashboard</a>
  </div></Card>
 </>}
 </main>
 <div className="sp-tabbar"><TabBar>{tabs.map(([id,label,Icon])=><TabItem key={id} icon={<Icon size={22} aria-hidden/>} label={label} active={tab===id} onClick={()=>{if(busy)return;reset();T(id)}}/>)}</TabBar></div>
 </div></TvRoot>;
}
