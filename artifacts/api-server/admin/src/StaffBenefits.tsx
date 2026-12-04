import {useEffect,useRef,useState} from 'react';
import {api} from './api';
import {Button} from './ui2';
type Benefit={key:string;title:string;description:string;periodKey:string;expiresAt:string;redeemedAt:string|null};
/* Member benefits in the staff app. Redeeming asks for a second confirmation and is safe to retry. */
export function StaffBenefits({memberId}:{memberId:string}){
 const [rows,S]=useState<Benefit[]>([]),[error,E]=useState(''),[confirm,C]=useState<Benefit|null>(null),[busy,B]=useState(false);const id=useRef('');
 async function load(){try{S((await api<{benefits:Benefit[]}>(`/api/staff/club/benefits/${memberId}`)).benefits)}catch(e){E((e as Error).message)}}
 useEffect(()=>{void load()},[memberId]);
 async function redeem(){if(!confirm||busy)return;B(true);E('');try{await api('/api/staff/club/benefits/redeem',{method:'POST',body:JSON.stringify({memberId,benefitKey:confirm.key,periodKey:confirm.periodKey,idempotencyKey:id.current,staffPresent:true})});C(null);await load()}catch(e){E((e as Error).message)}finally{B(false)}}
 return <div className="sp-benefits"><h3>Available benefits</h3>
  {error&&<p className="sp-banner sp-banner--error" role="alert">{error}</p>}
  {!rows.length&&<p className="sp-note">No benefits are available for this member right now.</p>}
  {rows.map(r=><article className="sp-benefit" key={r.key}><strong>{r.title}</strong><p>{r.description}</p>{r.redeemedAt?<p>Redeemed {new Date(r.redeemedAt).toLocaleString()}</p>:<Button size="lg" block disabled={busy} onClick={()=>{id.current=crypto.randomUUID();C(r)}}>Redeem {r.title}</Button>}</article>)}
  {confirm&&<section className="sp-benefit" role="alertdialog" aria-label={`Confirm ${confirm.title}`}><strong>Serve {confirm.title.toLowerCase()} now?</strong><p>This uses the member's benefit for this period. Confirm only when you're ready to serve it.</p><Button variant="primary" className="tv-btn--business" size="lg" block disabled={busy} onClick={()=>void redeem()}>{busy?'Confirming…':'Confirm redemption'}</Button><Button size="lg" block disabled={busy} onClick={()=>C(null)}>Cancel</Button></section>}
 </div>;
}
