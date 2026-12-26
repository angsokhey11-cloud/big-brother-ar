/* BIG BROTHER A/R – ONE registered bank receipt across multiple customer outlets.
   Additive UI. Preserves the original single-customer, Cash, and direct request flows.
   The server checks all amounts, duplicate references, admin permission and per-outlet shares. */
(function(){
'use strict';
if(window.BBARMultiOutletBatchBankV1)return;
window.BBARMultiOutletBatchBankV1=true;
const esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const clean=s=>String(s??'').trim();
const money=(n,cur)=>String(cur)+' '+Number(n).toLocaleString('en-US',{minimumFractionDigits:cur==='KHR'?0:2,maximumFractionDigits:cur==='KHR'?0:2});
const rowsSelected=()=>typeof selectedPaymentRows==='function'?selectedPaymentRows():[];
// Use exact verified-bank metadata. Never infer receiving bank from payer bank identity.
function receivedISO(value){
 const m=String(value||'').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
 if(!m)return '';
 const y=Number(m[1]),mm=Number(m[2]),d=Number(m[3]),dt=new Date(Date.UTC(y,mm-1,d));
 return y>=2000&&y<=2100&&dt.getUTCFullYear()===y&&dt.getUTCMonth()+1===mm&&dt.getUTCDate()===d
  ?m[1]+'-'+m[2]+'-'+m[3]:'';
}
function receivedLabel(row){
 const iso=receivedISO(row?.received_date);
 if(!iso)return 'Not recorded';
 const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
 return iso.slice(8,10)+'-'+months[Number(iso.slice(5,7))-1]+'-'+iso.slice(0,4);
}
function receiptMeta(rows){
 const dates=[...new Set(rows.map(r=>receivedISO(r.received_date)).filter(Boolean))];
 const banks=[...new Set(rows.map(r=>clean(r.bank_name)).filter(Boolean))];
 return {date:dates.length===1?dates[0]:'',bank:banks.length===1?banks[0]:'',
  dateMismatch:dates.length>1,bankMismatch:banks.length>1};
}
function receiptSummary(row){
 const bank=clean(row?.bank_name);
 return 'Received '+receivedLabel(row)+' · Bank: '+(bank||'Not recorded — enter manually');
}

let ticket=0;
let cached=new Map();
// A/R Sync Bank replaces the shared cache. Drop the short-lived in-modal
// multi-outlet snapshot before the payment-method change re-renders it.
document.addEventListener('bb:bank-cache-updated',event=>{
 if(event.detail?.source==='ar-sync-bank')cached.clear();
});
function modalOpen(){const modal=document.getElementById('batchOverlay');return modal&&!modal.classList.contains('hidden')}
function context(){
 const rows=rowsSelected();
 const customerIds=[...new Set(rows.map(r=>clean(r.customerId)).filter(Boolean))];
 const currency=clean(rows[0]?.currency||'USD').toUpperCase();
 const needed=new Map();
 for(const row of rows)needed.set(clean(row.customerId),Number((needed.get(clean(row.customerId))||0)+Number(row.outstanding||0)));
 return {rows,customerIds,currency,needed,total:[...needed.values()].reduce((a,b)=>a+b,0)};
}
function panel(){
 const parent=document.getElementById('batchBankFields');if(!parent)return null;
 let target=document.getElementById('bbWalletBatch');
 if(!target){target=document.createElement('div');target.id='bbWalletBatch';parent.append(target)}
 return target;
}
async function liveBalance(customerId,force=false){
 const old=cached.get(customerId);
 if(!force&&old&&Date.now()-old.when<12000)return old.rows;
 const items=await window.BBARAdapter.rpc('bb_customer_bank_balance_list_v2',{p_customer_id:customerId});
 if(!Array.isArray(items))throw Error('Invalid server bank balance for outlet '+customerId);
 cached.set(customerId,{when:Date.now(),rows:items});
 return items;
}
// Keep the existing Bank History approval UI in the same application origin.
// The payment overlay and all its fields remain mounted underneath.
function openAllocation(transaction){
 if(document.getElementById('bbOutletBankOverlay'))return;
 const url=new URL('/big-brother-admin-work/bank-history.html',location.origin);
 if(url.origin!==location.origin)throw Error('Bank History must use the application origin');
 if(transaction)url.searchParams.set('transaction',transaction);
 const host=document.createElement('div');host.id='bbOutletBankOverlay';
 host.style.cssText='position:fixed;inset:0;z-index:2147483000;background:#0f172a99;display:flex;align-items:center;justify-content:center;padding:10px;box-sizing:border-box';
 const dialog=document.createElement('section');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');dialog.setAttribute('aria-label','Bank History allocation');
 dialog.style.cssText='width:min(1200px,100%);height:min(94vh,100%);display:flex;flex-direction:column;background:white;border-radius:12px;overflow:hidden';
 const header=document.createElement('div');header.style.cssText='display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#edf4fc;color:#183e69;font-weight:800';
 const title=document.createElement('span');title.textContent='Bank History · Allocate Outlets';
 const close=document.createElement('button');close.type='button';close.textContent='Close & Refresh';close.style.cssText='padding:8px 12px;cursor:pointer';
 const frame=document.createElement('iframe');frame.title='Existing Bank History allocation';frame.style.cssText='flex:1;width:100%;min-height:0;border:0';
 let closed=false;
 function finish(){
  if(closed)return;
  closed=true;window.removeEventListener('message',message);
  host.remove();cached.clear();
  if(modalOpen())void render(true);
 }
 function message(event){
  if(event.origin!==location.origin||event.source!==frame.contentWindow||event.data?.type!=='bb:bank-outlets-approved')return;
  if(transaction&&String(event.data.transactionId)!==String(transaction))return;
  finish();
 }
 window.addEventListener('message',message);
 close.onclick=finish;
 header.append(title,close);dialog.append(header,frame);host.append(dialog);document.body.append(host);
 close.focus();
 // For same-origin Bank History, listen to its existing successful RPC event
 // without creating or duplicating any allocation endpoint.
 frame.addEventListener('load',()=>{
  try{frame.contentWindow.addEventListener('bb:bank-outlets-updated',event=>{
   if(!transaction||String(event.detail?.transactionId)===String(transaction))finish();
  })}catch(e){console.warn('Bank History frame unavailable:',e)}
 });
 frame.src=url.href;
}
function bankLink(transaction,label){
 const a=document.createElement('button');a.type='button';a.textContent=label;
 a.onclick=()=>openAllocation(transaction);
 a.style.cssText='display:inline-block;margin:6px 6px 4px 0;padding:8px 10px;border:1px solid #b9d1e9;border-radius:8px;background:#f0f7ff;color:#18518c;font-size:12px;font-weight:800;cursor:pointer';
 return a;
}
function note(target,text,warning=false){
 const el=document.createElement('div');
 el.textContent=text;
 el.style.cssText='font-size:12px;line-height:1.55;padding:8px;margin:7px 0;border-radius:8px;'+
 (warning?'background:#fff9e8;color:#8b5a16;border:1px solid #f2ddae':'background:#edf6ff;color:#395e87;border:1px solid #d0e3f6');
 target.append(el);return el;
}
function refreshControl(target){
 const b=document.createElement('button');
 b.type='button';b.textContent='↻ Refresh All Outlet Balances';
 b.style.cssText='margin:8px 0;padding:8px 12px;border-radius:8px;border:1px solid #c4d5e6;background:#eef6ff;color:#18518c;font-size:12px;font-weight:800;cursor:pointer';
 b.onclick=()=>{cached.clear();void render(true)};
 target.append(b);
}
async function render(force=false){
 const target=panel();if(!target)return;
 const contextAtStart=context(),ids=contextAtStart.customerIds;
 if(!modalOpen()||document.getElementById('batchMethod')?.value!=='Bank'||
    ids.length<2||(typeof VIEW!=='undefined'&&VIEW==='your'))return;
 const key=ids.join('|')+'|'+contextAtStart.rows.map(x=>x.invoiceId).join('|');
 const current=++ticket;
 target.replaceChildren();
 const heading=document.createElement('strong');
 heading.textContent='Shared Payer · '+ids.length+' Outlets · One Bank Receipt';target.append(heading);
 const rpc=window.BBARAdapter.rpc;
 note(target,'Use one shared group receipt or an approved allocation across all selected outlets.');
 refreshControl(target);
 let ws;
 try{ws=(await rpc('bb_smart_ar',{p:{op:'list'}})).wallets}catch(e){note(target,e.message,true);return}
 if(current!==ticket||!modalOpen())return;
 const seen=new Set();
 for(const w of ws){
 if(seen.has(w.tid))continue;
 const parts=ws.filter(v=>v.tid===w.tid);
 if(!ids.every(id=>parts.some(v=>v.members.includes(id))))continue;
 seen.add(w.tid);
 const cross=w.cur!==contextAtStart.currency;
 const line=document.createElement('div'),rate=document.createElement('input'),quote=document.createElement('div'),use=document.createElement('button');
 line.style.cssText='margin:9px 0;padding:10px;border:1px solid #cddde8;border-radius:8px';
 line.textContent=receivedLabel({received_date:w.day})+' · '+w.kind+' · '+money(parts.reduce((n,x)=>n+x.balance,0),w.cur)+' · '+w.tid;
 rate.type='number';rate.step='any';rate.placeholder='KHR per USD';rate.value=w.fx>1?w.fx:'';rate.disabled=w.fx>1;
 use.type='button';use.textContent=cross?'Convert and use':'Use receipt';
 function refresh(){
 const r=cross?+rate.value:1,convert=n=>!cross?n:w.cur==='KHR'?n*r:n/r;
 const enough=(!cross||r>1)&&parts.every(v=>convert(v.members.reduce((n,id)=>n+(contextAtStart.needed.get(id)||0),0))<=v.balance+1e-8);
 quote.textContent=enough?'Debit '+money(convert(contextAtStart.total),w.cur):cross&&!(r>1)?'Enter the rate to preview':'Insufficient balance or outlet allocation';
 use.disabled=!enough;
 if(document.getElementById('batchTransactionId').value===w.tid)document.getElementById('batchTransactionId').value='';
 }
 rate.oninput=refresh;refresh();
 use.onclick=()=>{
 const tx=document.getElementById('batchTransactionId');tx.value=w.tid;tx.dataset.walletRate=cross?rate.value:'1';tx.dataset.walletTx=w.tid;
 document.getElementById('batchBank').value=w.bank||'';
 document.getElementById('batchDate').value=w.day;
 quote.textContent='Selected · '+money(contextAtStart.total,contextAtStart.currency)+' · '+w.tid;
 };
 if(cross)line.append(rate);line.append(quote,use);target.append(line);
 }
 if(!seen.size)note(target,'No receipt covers every selected outlet. Check group membership or approved allocations.');
}
function updateLocalBulkBalances(customerId,rows){
 try{
  const session=JSON.parse(localStorage.getItem('BB_SUPABASE_DEV_SESSION_V1')||'null');
  const jwt=String(session?.access_token||'').split('.')[1];if(!jwt)return;
  const sub=JSON.parse(atob(jwt.replace(/-/g,'+').replace(/_/g,'/'))).sub;
  if(!sub)return;
  const key='bb-bank-bulk-v1:'+sub,saved=JSON.parse(localStorage.getItem(key)||'null')||{rows:[]};
  const fresh=rows.filter(r=>Number(r.remaining_amount)>0).map(r=>{
   const currency=clean(r.currency).toUpperCase(),invoiceCurrency=clean(r.invoice_currency||currency).toUpperCase();
   const rate=Number(r.approved_exchange_rate)||1,rem=Number(r.remaining_amount);
   const eq=currency===invoiceCurrency?rem:currency==='KHR'?rem/rate:rem*rate;
   return {...r,customer_id:customerId,original_amount:Number(r.original_amount),remaining_amount:rem,
    used_amount:Number(r.used_amount),equivalent_remaining:eq,equivalent_amount:eq};
  });
  saved.rows=(saved.rows||[]).filter(r=>String(r.customer_id)!==customerId).concat(fresh);
  saved.syncedAt=Date.now();
  localStorage.setItem(key,JSON.stringify(saved));
  document.dispatchEvent(new CustomEvent('bb:bank-cache-updated',{detail:{customerId,balances:fresh,syncedAt:saved.syncedAt}}));
 }catch(e){console.warn('Multi-outlet cache refresh:',e?.message||e)}
}
function install(){
 const open=window.openBatchPayment;
 if(typeof open==='function'&&!open.__bbMultiOutlet){
  const wrapped=function(...args){const result=open.apply(this,args);void render();return result};
  wrapped.__bbMultiOutlet=true;window.openBatchPayment=wrapped;
 }
 document.getElementById('batchMethod')?.addEventListener('change',()=>{void render()});
 const post=window.apiPost;
 if(typeof post==='function'&&!post.__bbMultiOutlet){
  const wrapped=async function(params){
    const d=params?.action==='arBatchPayment'&&params.paymentData?
      (()=>{try{return JSON.parse(params.paymentData)}catch{return null}})():null;
    const ids=d&&d.paymentMethod==='Bank'?[...new Set(rowsSelected().map(x=>clean(x.customerId)).filter(Boolean))]:[];
    if(ids.length>1){
      const tx=document.getElementById('batchTransactionId');
      if(tx.dataset.walletTx===d.transactionId){
       d.exchangeRate=Number(tx.dataset.walletRate);
       params.paymentData=JSON.stringify(d);
      }
    }
    const result=await post.apply(this,arguments);
    if(result?.success===true&&ids.length>1&&d?.transactionId){
      void (async()=>{
        for(const id of ids){
         const rows=await liveBalance(id,true);
         updateLocalBulkBalances(id,rows);
        }
      })().catch(e=>console.warn('Multi-outlet A/R sync:',e?.message||e));
    }
    return result;
  };
  wrapped.__bbMultiOutlet=true;window.apiPost=wrapped;
 }
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install,{once:true});
else install();
})();
