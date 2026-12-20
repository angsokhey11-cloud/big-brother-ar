/* BIG BROTHER · A/R Bank Assistant V2 — customer ledger. No money is posted until Admin approval. */
(function(){
'use strict';
if(window.BBARBankAssistantV1)return;window.BBARBankAssistantV1=true;
const $=id=>document.getElementById(id);
const el=(tag,klass,txt)=>{const x=document.createElement(tag);if(klass)x.className=klass;if(txt!==undefined)x.textContent=String(txt);return x};
const norm=x=>String(x??'').trim();
const decimals=cur=>norm(cur).toUpperCase()==='KHR'?0:2,scale=cur=>decimals(cur)?100:1;
const money=(amt,cur)=>((cur==='KHR')?'៛':'$')+Number(amt||0).toLocaleString('en-US',{minimumFractionDigits:decimals(cur),maximumFractionDigits:decimals(cur)});
const fmt=v=>{const m=norm(v).match(/^(\d{4})-(\d{2})-(\d{2})/);return m?m[3]+'-'+(['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m[2])-1]||m[2])+'-'+m[1]:'Not recorded'};
const minor=(amount,cur)=>Math.round(Math.max(0,Number(amount)||0)*scale(cur));
const availableMinor=b=>Math.floor(Math.max(0,Number(b.equivalentRemaining)||0)*scale(b.invoiceCurrency)+0.000001);
const key=b=>norm(b.transactionId)+'|'+norm(b.customerId);
const state={balances:[],invoices:[],canSubmit:false,canApprove:false,canConsolidate:false,canRefund:false,active:'',search:'',location:'',expanded:new Set(),expandedSources:new Set(),selected:new Map(),busy:false};
let overlay,contents,notification,locationFilter,searchInput,refundHistoryButton;
const current=()=>state.balances.find(x=>key(x)===state.active);
function invoicesFor(b){
 return state.invoices.filter(i=>norm(i.customerId)===norm(b.customerId)&&
  norm(i.currency).toUpperCase()===norm(b.invoiceCurrency).toUpperCase()&&
  !norm(i.pendingRequestId)&&Number(i.outstanding)>0)
  .sort((a,b)=>norm(a.invoiceDate).localeCompare(norm(b.invoiceDate))||
    norm(a.invoiceNo).localeCompare(norm(b.invoiceNo),undefined,{numeric:true}));
}
function recommend(b){
 const arr=invoicesFor(b),limit=availableMinor(b),cur=b.invoiceCurrency;
 if(limit<=0||!arr.length)return {label:'No eligible outstanding A/R',picks:[]};
 const items=arr.map(i=>({i,n:minor(i.outstanding,cur)}));
 const exact=items.find(x=>x.n===limit);
 if(exact)return {label:'Exact invoice amount',picks:[{id:exact.i.invoiceId,amount:exact.n/scale(cur)}]};
 const pool=items.slice(0,25);
 function find(count,start,left,chosen){
  if(!count)return left===0?chosen:null;
  for(let j=start;j<=pool.length-count;j++){
   if(pool[j].n>left)continue;
   const v=find(count-1,j+1,left-pool[j].n,chosen.concat(pool[j]));
   if(v)return v;
  }
  return null;
 }
 for(let n=2;n<=4;n++){
  const match=find(n,0,limit,[]);
  if(match)return {label:'Exact combination · '+n+' invoices',
    picks:match.map(x=>({id:x.i.invoiceId,amount:x.n/scale(cur)}))};
 }
 let rest=limit;const picks=[];
 for(const row of items){
  if(rest<=0||picks.length===50)break;
  const use=Math.min(rest,row.n);
  if(use>0)picks.push({id:row.i.invoiceId,amount:use/scale(cur)});
  rest-=use;
 }
 return {label:'Oldest invoices first · partial payments allowed',picks};
}
function validate(){
 const b=current(),summary=$('bbBAChosen'),warning=$('bbBAWarning'),send=$('bbBASend');
 if(!b)return;
 const valid=new Map(invoicesFor(b).map(i=>[norm(i.invoiceId),i]));
 let total=0,count=0,error='';
 for(const [id,amt] of state.selected){
  const invoice=valid.get(id);
  if(!invoice){error='An invoice is no longer eligible; refresh';continue}
  const value=Number(amt);
  if(value<=0)continue;
  if(value>Number(invoice.outstanding)+0.000001)error='Amount exceeds '+invoice.invoiceNo;
  if(Math.abs(value*scale(b.invoiceCurrency)-Math.round(value*scale(b.invoiceCurrency)))>0.00001)
   error='Incorrect decimal precision for '+b.invoiceCurrency;
  total+=value;count++;
 }
 const remain=availableMinor(b)/scale(b.invoiceCurrency);
 if(total>remain+0.000001)error='Allocation exceeds remaining bank balance';
 if(summary)summary.textContent=count+' invoice(s) selected · '+money(total,b.invoiceCurrency)+
  ' of '+money(remain,b.invoiceCurrency)+' · After approval '+money(Math.max(0,remain-total),b.invoiceCurrency)+' remains';
 if(warning)warning.textContent=error;
 if(send)send.disabled=!!error||!count||!state.canSubmit||state.busy;
}
function detail(){
 const area=$('bbBADetail');if(!area)return;area.replaceChildren();
 const b=current();if(!b)return;
 const box=el('div','bbba-detail');
 box.append(el('h3','',b.customer+' · '+money(b.remainingAmount,b.currency)));
 box.append(el('p','bbba-muted','Receipt '+b.transactionId+' · Received '+fmt(b.receivedDate)+
  ' · Bank '+(norm(b.bankName)||'Unrecorded (Admin must enter actual bank)')+
  ' · Payer '+(norm(b.payer)||'—')));
 if(norm(b.invoiceCurrency)!==norm(b.currency))
  box.append(el('p','bbba-muted','Available in invoice currency: '+money(b.equivalentRemaining,b.invoiceCurrency)+
    ' at approved bank exchange rate '+b.exchangeRate));
 const suggestion=recommend(b);
 const buttons=el('div','bbba-buttons');
 const select=el('button','bbba-secondary','✓ Suggested Match');
 select.onclick=()=>{state.selected=new Map(suggestion.picks.map(x=>[norm(x.id),x.amount]));detail()};
 const clear=el('button','bbba-secondary','Clear Selection');clear.onclick=()=>{state.selected.clear();detail()};
 buttons.append(select,clear);box.append(buttons);
 box.append(el('p','bbba-muted','Recommendation: '+suggestion.label+' · No automatic clearing'));
 const list=el('div','bbba-invoices');
 const all=invoicesFor(b);
 if(!all.length)list.append(el('div','bbba-empty','No eligible A/R invoices. Balance remains visible until fully used.'));
 for(const invoice of all){
  const id=norm(invoice.invoiceId),line=el('div','bbba-invoice');
  const checkbox=el('input');checkbox.type='checkbox';checkbox.checked=state.selected.has(id);
  const label=el('label','bbba-invoice-label');
  const info=el('span');
  info.append(el('strong','',invoice.invoiceNo+' · '+money(invoice.outstanding,invoice.currency)));
  info.append(el('small','bbba-muted','Sale '+fmt(invoice.invoiceDate)));
  label.append(checkbox,info);
  const amount=el('input','bbba-amount');amount.type='number';
  amount.inputMode='decimal';amount.step=String(1/scale(invoice.currency));amount.min=amount.step;
  amount.max=String(invoice.outstanding);amount.placeholder='Amount';
  amount.value=state.selected.has(id)?String(state.selected.get(id)):'';
  amount.disabled=!checkbox.checked;
  checkbox.onchange=()=>{if(checkbox.checked)state.selected.set(id,Math.min(Number(invoice.outstanding),
   availableMinor(b)/scale(invoice.currency)));else state.selected.delete(id);detail()};
  amount.oninput=()=>{state.selected.set(id,Number(amount.value));validate()};
  line.append(label,amount);list.append(line);
 }
 box.append(list);
 const summary=el('div','bbba-summary');summary.id='bbBAChosen';box.append(summary);
 const warning=el('div','bbba-error');warning.id='bbBAWarning';box.append(warning);
 const note=el('textarea','bbba-note');note.id='bbBANote';note.placeholder='Optional message for Admin';
 note.rows=2;note.maxLength=300;box.append(note);
 const send=el('button','bbba-primary','Submit to Pending Payment Review');send.id='bbBASend';
 send.onclick=()=>{void submit(b,note.value,send)};box.append(send);
 box.append(el('p','bbba-muted','Received date stays linked to the bank receipt. A/R Payment Date = Admin approval date.'));
 area.append(box);validate();
}
const groupKey=b=>JSON.stringify([norm(b.customerId),norm(b.locationCode)]);
function totals(rows){
 const t={USD:0,KHR:0};
 for(const b of rows){const c=norm(b.currency).toUpperCase();if(c in t)t[c]+=minor(b.remainingAmount,c)}
 return {USD:t.USD/100,KHR:t.KHR};
}
function groupsFor(rows,location='',search=''){
 const map=new Map(),q=norm(search).toLowerCase();
 for(const b of rows){
  if(!(Number(b.remainingAmount)>0)||location&&norm(b.locationCode)!==location)continue;
  const id=groupKey(b);
  if(!map.has(id))map.set(id,{id,name:norm(b.customer)||norm(b.customerId),customerId:norm(b.customerId),location:norm(b.locationCode),rows:[]});
  map.get(id).rows.push(b);
 }
 return [...map.values()].filter(g=>!q||g.rows.some(b=>[b.customer,b.customerId,b.transactionId,b.payer,b.bankName,b.locationCode].some(x=>norm(x).toLowerCase().includes(q))))
 .map(g=>({...g,total:totals(g.rows),rows:g.rows.sort((a,b)=>(norm(a.receivedDate)||'9999-99-99').localeCompare(norm(b.receivedDate)||'9999-99-99')||norm(a.transactionId).localeCompare(norm(b.transactionId),undefined,{numeric:true}))}))
 .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'})||a.location.localeCompare(b.location)||a.customerId.localeCompare(b.customerId));
}
function clearActive(){state.active='';state.selected.clear()}
function updateLocations(){
 if(!locationFilter)return;
 const locs=[...new Set(state.balances.map(b=>norm(b.locationCode)).filter(Boolean))].sort();
 if(!locs.includes(state.location))state.location='';
 locationFilter.replaceChildren();
 for(const loc of ['',...locs]){const option=el('option','',loc||'All Locations');option.value=loc;locationFilter.append(option)}
 locationFilter.value=state.location;
}
function cell(row,tag,label,klass=''){const c=el(tag,klass,label);row.append(c);return c}
function headings(table,labels){
 const head=el('thead'),row=el('tr');
 for(const [label,klass] of labels)cell(row,'th',label,klass).scope='col';
 head.append(row);table.append(head);
}
// A customer-level consolidated view uses original receipts, not a new bank transaction.
let balancePanel=null;
function closeBalancePanel(){balancePanel?.remove();balancePanel=null;}
function localDay(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Phnom_Penh',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).reduce((o,p)=>(o[p.type]=p.value,o),{});}
function today(){const p=localDay();return p.year+'-'+p.month+'-'+p.day;}
function sourceGroups(rows){
 const result=new Map();
 for(const b of rows){const c=norm(b.currency).toUpperCase();if(!['USD','KHR'].includes(c)||!(Number(b.remainingAmount)>0))continue;
 const inv=norm(b.invoiceCurrency||c).toUpperCase(),rate=c===inv?1:Number(b.exchangeRate||0);
 if(!(rate>0))continue;
 const k=JSON.stringify([c,inv,rate]);
 if(!result.has(k))result.set(k,{key:k,currency:c,invoiceCurrency:inv,rate,rows:[]});
 result.get(k).rows.push(b);}
 return [...result.values()];
}
function ledgerEntries(rows){
 const entries=[],byGroup=new Map();
 for(const b of rows){
  const id=norm(b.consolidationId);
  if(!id){entries.push({receipt:b});continue;}
  if(!byGroup.has(id)){const x={groupId:id,currency:norm(b.currency),invoiceCurrency:norm(b.invoiceCurrency||b.currency),rows:[]};byGroup.set(id,x);entries.push(x);}
  byGroup.get(id).rows.push(b);
 }
 return entries.map(x=>x.receipt?x:{...x,remainingAmount:x.rows.reduce((n,b)=>n+minor(b.remainingAmount,x.currency),0)/scale(x.currency),sources:x.rows.map(b=>({transactionId:b.transactionId,remainingAmount:b.remainingAmount}))});
}
function recordedSource(b){return !!norm(b.bankName)&&!!norm(b.receivedDate);}
function openConsolidatedPayment(g,group){
 if(state.busy||!state.canSubmit)return;
 closeBalancePanel();
 const ids=new Set((group.sources||[]).map(x=>x.transactionId));
 const sources=g.rows.filter(x=>ids.has(x.transactionId)&&x.consolidationId===group.groupId);
 const invCurrency=group.invoiceCurrency,unit=scale(invCurrency);
 const capacity=sources.filter(recordedSource).reduce((sum,x)=>sum+availableMinor(x),0);
 const synthetic={customerId:g.customerId,invoiceCurrency:invCurrency,equivalentRemaining:capacity/unit};
 const invoices=invoicesFor(synthetic);
 const picks=new Map(recommend(synthetic).picks.map(x=>[norm(x.id),x.amount]));
 const backdrop=el('div','bbba-overlay'),modal=el('div','bbba-modal');
 backdrop.style.zIndex='2147482001';modal.style.maxWidth='780px';modal.style.height='auto';modal.style.maxHeight='94dvh';
 const head=el('div','bbba-head');head.append(el('h2','','Use Consolidated Balance'));
 const close=el('button','','✕ Close');close.type='button';head.append(close);
 const body=el('div','bbba-scroll');body.style.padding='12px';modal.append(head,body);backdrop.append(modal);document.body.append(backdrop);balancePanel=backdrop;
 let busy=false;close.onclick=()=>{if(!busy)closeBalancePanel()};backdrop.onclick=e=>{if(e.target===backdrop&&!busy)closeBalancePanel()};
 body.append(el('strong','',g.name+' · '+group.groupId),el('p','bbba-muted','Original bank receipts remain separate; Admin approves one request. Eligible sources are used oldest first.'));
 const list=el('div','bbba-summary');for(const x of sources)list.append(el('div','',fmt(x.receivedDate)+' · '+x.transactionId+' · '+money(x.equivalentRemaining,invCurrency)+(recordedSource(x)?'':' · Missing bank/date — not eligible for consolidated A/R payment')));body.append(list);
 if(sources.some(x=>!recordedSource(x)))body.append(el('p','bbba-error','Some receipts need their original bank or received date verified before consolidated A/R approval. Their remaining balances are still included in your customer ledger.'));
 const rows=el('div','bbba-invoices'),summary=el('div','bbba-summary'),warning=el('div','bbba-error'),note=el('textarea','bbba-note');
 note.placeholder='Optional message for Admin';note.maxLength=300;note.rows=2;
 const submit=el('button','bbba-primary','Submit to Pending Payment Review');submit.type='button';
 function validateLocal(){
  let total=0,error='';
  for(const x of invoices){const n=Number(picks.get(norm(x.invoiceId))||0);if(!Number.isFinite(n)||n<0||n>Number(x.outstanding)||Math.abs(n*unit-Math.round(n*unit))>0.00001)error='Check invoice amounts and currency precision.';total+=Math.round(n*unit);}
  if(total>capacity)error='Selected amount exceeds consolidated available balance.';
  summary.textContent=money(total/unit,invCurrency)+' selected of '+money(capacity/unit,invCurrency);
  warning.textContent=error;submit.disabled=busy||!!error||total<=0;return !submit.disabled;
 }
 for(const x of invoices){
  const id=norm(x.invoiceId),line=el('div','bbba-invoice'),label=el('label','bbba-invoice-label'),check=el('input'),amount=el('input','bbba-amount');
  check.type='checkbox';check.checked=picks.has(id);amount.type='number';amount.min='0';amount.step=String(1/unit);amount.max=String(x.outstanding);amount.value=picks.has(id)?String(picks.get(id)):'';amount.disabled=!check.checked;
  label.append(check,el('span','',x.invoiceNo+' · '+money(x.outstanding,x.currency)));line.append(label,amount);rows.append(line);
  check.onchange=()=>{if(check.checked){picks.set(id,Math.min(Number(x.outstanding),capacity/unit));amount.value=String(picks.get(id));}else{picks.delete(id);amount.value='';}amount.disabled=!check.checked;validateLocal();};
  amount.oninput=()=>{picks.set(id,Number(amount.value));validateLocal();};
 }
 if(!invoices.length)rows.append(el('p','bbba-muted','No eligible outstanding invoices for this currency.'));
 body.append(rows,summary,warning,note,submit);validateLocal();
 submit.onclick=async()=>{if(!validateLocal())return;const allocations=[...picks].filter(([id,n])=>n>0).map(([invoiceId,amount])=>({invoiceId,amount:String(amount)}));
  if(!confirm('Send consolidated balance allocations for Admin approval? No money is deducted until approval.'))return;
  busy=true;close.disabled=true;submit.disabled=true;rows.querySelectorAll('input').forEach(x=>x.disabled=true);
  try{const r=await window.BBARAdapter.rpc('bb_ar_consolidated_submit_v1',{p_payload:{customerId:g.customerId,groupId:group.groupId,allocations,note:norm(note.value)}});
   if(!r?.success)throw Error('Request not confirmed');
   busy=false;closeBalancePanel();await load();alert('Sent '+r.requestId+' to Pending Payment Review · '+r.sources.length+' original receipt(s).');
  }catch(e){warning.textContent=(e.message||e)+' · Refresh the ledger before retrying if the result is uncertain.';busy=false;close.disabled=false;rows.querySelectorAll('input').forEach(x=>x.disabled=true);submit.disabled=true;}
 };
}
function openRefundHistory(){
 if(state.busy||!state.canRefund&&!state.canApprove)return;
 closeBalancePanel();
 const backdrop=el('div','bbba-overlay'),modal=el('div','bbba-modal');
 backdrop.style.zIndex='2147482001';modal.style.maxWidth='840px';modal.style.height='auto';modal.style.maxHeight='94dvh';
 const head=el('div','bbba-head');head.append(el('h2','','Customer Balance Refund History'));
 const dismiss=el('button','','✕ Close');dismiss.type='button';head.append(dismiss);
 const body=el('div','bbba-scroll');modal.append(head,body);backdrop.append(modal);document.body.append(backdrop);balancePanel=backdrop;
 const filters=el('div','bbba-buttons'),search=el('input','bbba-search'),go=el('button','bbba-secondary','Search'),status=el('p','bbba-muted'),rows=el('div');
 search.placeholder='Refund ID, customer or location';search.setAttribute('aria-label','Search refund history');go.type='button';filters.append(search,go);
 body.append(filters,el('p','bbba-muted','Latest 100 matching refunds. Edit or reverse only unclaimed refunds; pending and approved cash settlements are locked.'),status,rows);
 let busy=false,epoch=0;dismiss.onclick=()=>{if(!busy)closeBalancePanel()};backdrop.onclick=e=>{if(e.target===backdrop&&!busy)closeBalancePanel()};
 async function refresh(){
  if(busy)return;const token=++epoch;go.disabled=true;status.textContent='Loading refund history…';
  try{
   const data=await window.BBARAdapter.rpc('bb_customer_balance_refund_history_v1',{p_query:norm(search.value)});
   if(balancePanel!==backdrop||token!==epoch)return;
   if(!Array.isArray(data))throw Error('Invalid refund history');
   rows.replaceChildren();status.textContent=data.length+' refund record(s)';
   for(const x of data){
    const card=el('div','bbba-detail');card.append(el('strong','',x.refundId+' · '+money(x.amount,x.currency)+' · '+x.status),
     el('p','bbba-muted',x.customer+' · '+x.locationCode+' · '+fmt(x.date)+(x.closeId?' · '+x.closeId:'')),
     el('p','','Reason: '+(x.reason||'—')));
    for(const a of x.sources||[])card.append(el('div','bbba-muted',a.transactionId+' · '+money(a.amount,x.currency)+(a.reversedAt?' · Reversed':'')));
    if(x.reversalReason)card.append(el('p','bbba-muted','Correction: '+x.reversalReason+' · '+fmt(x.reversedAt)));
    for(const edit of x.dateEdits||[])card.append(el('p','bbba-muted','Date edited: '+fmt(edit.oldDate)+' → '+fmt(edit.newDate)+' · '+(edit.editedBy||'Admin')+' · '+fmt(edit.editedAt)+' · '+edit.reason));
    if(x.canEditDate&&state.canRefund){
     const edit=el('button','bbba-secondary','Edit Refund Date');edit.type='button';card.append(edit);
     edit.onclick=()=>{
      if(busy||card.querySelector('textarea'))return;
      const date=el('input','bbba-search');date.type='date';date.value=x.date;date.max=today();if(x.earliestDate)date.min=x.earliestDate;date.setAttribute('aria-label','New refund date');
      const reason=el('textarea','bbba-note');reason.placeholder='Date correction reason (required)';reason.maxLength=1000;
      const save=el('button','bbba-secondary','Save Refund Date'),cancel=el('button','bbba-secondary','Cancel date edit'),feedback=el('p','bbba-muted');save.type=cancel.type='button';
      const form=el('div','bbba-summary');form.append(el('p','','Current refund date: '+fmt(x.date)),date,reason,feedback,save,cancel);card.append(form);edit.disabled=true;
      cancel.onclick=()=>{if(!busy){form.remove();edit.disabled=false;}};
      save.onclick=async()=>{
       if(busy)return;
       if(!date.value||date.value>today()||(date.min&&date.value<date.min)||date.value===x.date||norm(reason.value).length<3){feedback.textContent='Choose a different valid date and enter a reason.';return;}
       busy=true;++epoch;save.disabled=cancel.disabled=dismiss.disabled=go.disabled=date.disabled=reason.disabled=true;
       try{
        const r=await window.BBARAdapter.rpc('bb_customer_balance_refund_edit_date_v1',{p_payload:{refundId:x.refundId,refundDate:date.value,expectedDate:x.date,reason:norm(reason.value)}});
        if(!r?.success||r.refundDate!==date.value)throw Error('Date edit not confirmed');
        busy=false;await refresh();
       }catch(e){feedback.textContent=(e.message||e)+' · Refresh history if the result is uncertain.';}
       finally{busy=false;save.disabled=cancel.disabled=dismiss.disabled=go.disabled=date.disabled=reason.disabled=false;}
      };
     };
    }
    if(x.canReverse&&state.canRefund){
     const button=el('button','bbba-secondary','Reverse unsettled refund');button.type='button';card.append(button);
     button.onclick=()=>{
      if(busy||card.querySelector('textarea'))return;
      const reason=el('textarea','bbba-note');reason.placeholder='Correction reason (required)';reason.maxLength=1000;
      const label=el('label'),check=el('input');check.type='checkbox';label.append(check,document.createTextNode(' I confirm no cash left the salesman, or the same cash has been recovered by the salesman.'));
      const submit=el('button','bbba-secondary','Confirm full reversal'),feedback=el('p','bbba-muted');submit.type='button';card.append(reason,label,feedback,submit);
      submit.onclick=async()=>{
       if(busy)return;if(!check.checked||norm(reason.value).length<3){feedback.textContent='Confirm cash restoration and enter a reason.';return;}
       if(!confirm('Restore '+money(x.amount,x.currency)+' to the original bank receipts? This correction cannot change approved cash settlements.'))return;
       busy=true;submit.disabled=true;dismiss.disabled=true;go.disabled=true;reason.disabled=true;check.disabled=true;
       try{
        const r=await window.BBARAdapter.rpc('bb_customer_balance_refund_reverse_v1',{p_payload:{refundId:x.refundId,reason:norm(reason.value),cashRestoredConfirmed:true}});
        if(!r?.success||r.status!=='REVERSED')throw Error('Correction not confirmed');
        busy=false;await load();await refresh();
       }catch(e){feedback.textContent=(e.message||e)+' · Refresh history if the result is uncertain.';}
       finally{busy=false;submit.disabled=false;dismiss.disabled=false;go.disabled=false;reason.disabled=false;check.disabled=false;}
      };
     };
    }
    rows.append(card);
   }
  }catch(e){if(balancePanel===backdrop)status.textContent=e.message||'Could not load refund history';}
  finally{if(token===epoch)go.disabled=false;}
 }
 go.onclick=()=>void refresh();search.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();void refresh();}};void refresh();
}
function openBalancePanel(g,refundMode){
 if(state.busy)return;
 closeBalancePanel();
 const backdrop=el('div','bbba-overlay'),modal=el('div','bbba-modal');
 backdrop.style.zIndex='2147482001';modal.style.maxWidth='720px';modal.style.height='auto';modal.style.maxHeight='94dvh';
 const header=el('div','bbba-head');header.append(el('h2','',refundMode?'Refund Customer Balance':'Consolidate Balance'));
 const dismiss=el('button','','✕ Close');dismiss.type='button';header.append(dismiss);
 const body=el('div','bbba-scroll');body.style.padding='12px';
 modal.append(header,body);backdrop.append(modal);document.body.append(backdrop);balancePanel=backdrop;
 let sending=false;dismiss.onclick=()=>{if(!sending)closeBalancePanel()};backdrop.onclick=e=>{if(e.target===backdrop&&!sending)closeBalancePanel()};
 body.append(el('strong','',g.name+' · '+g.location),el('p','bbba-muted','Original bank receipts and dates are retained. No new cash or bank receipt is created.'));
 const choices=refundMode?['USD','KHR'].map(c=>({key:c,currency:c,invoiceCurrency:c,rows:g.rows.filter(b=>norm(b.currency).toUpperCase()===c)})).filter(x=>x.rows.length):sourceGroups(g.rows);
 if(!choices.length){body.append(el('p','','No available balance. Refresh the ledger.'));return;}
 const groupSelect=el('select','bbba-location');groupSelect.setAttribute('aria-label','Balance currency and group');
 choices.forEach(x=>{const o=el('option','',x.currency+(refundMode?'':(' · invoice '+x.invoiceCurrency+(x.currency!==x.invoiceCurrency?' · rate '+x.rate:''))));o.value=x.key;groupSelect.append(o)});
 body.append(groupSelect);
 const list=el('div'),total=el('div','bbba-summary');body.append(list,total);
 let selected=new Set(),context=null,storageKey='';
 const currentGroup=()=>choices.find(x=>x.key===groupSelect.value)||choices[0];
 const selectedRows=()=>currentGroup().rows.filter(b=>selected.has(b.transactionId));
 const totalMinor=()=>selectedRows().reduce((n,b)=>n+minor(b.remainingAmount,currentGroup().currency),0);
 const amount=el('input','bbba-search');amount.type='number';amount.min='0';amount.inputMode='decimal';amount.setAttribute('aria-label','Refund amount');
 const date=el('input','bbba-search');date.type='date';date.value=today();date.max=today();date.setAttribute('aria-label','Refund date');
 const reason=el('textarea','bbba-search');reason.placeholder='Refund reason (required)';reason.maxLength=1000;
 const paid=el('input');paid.type='checkbox';const paidLabel=el('label');paidLabel.append(paid,document.createTextNode(' I confirm the salesman already returned this cash to the customer.'));
 const who=el('p','bbba-muted','Checking assigned salesman…'),feedback=el('p','bbba-muted');
 const save=el('button','bbba-secondary','Register confirmed refund');save.type='button';
 const toRefund=el('button','bbba-secondary','Refund selected balance');toRefund.type='button';
 const saveGroup=el('button','bbba-secondary','Save Consolidation');saveGroup.type='button';
 function refreshTotal(resetAmount=false){
  const c=currentGroup().currency,n=totalMinor()/scale(c);
  total.textContent='Selected '+selectedRows().length+' original receipt(s) · '+money(n,c);
  amount.step=c==='KHR'?'1':'0.01';amount.max=String(n);
  if(resetAmount)amount.value=String(n);
  save.disabled=sending||!context||n<=0;toRefund.disabled=sending||n<=0;saveGroup.disabled=sending||selectedRows().length<2;
 }
 function paint(){
  selected=new Set(currentGroup().rows.map(b=>b.transactionId));list.replaceChildren();
  for(const b of currentGroup().rows){
   const label=el('label');label.style.cssText='display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid #dce7f0';
   const check=el('input');check.type='checkbox';check.checked=true;check.onchange=()=>{if(check.checked)selected.add(b.transactionId);else selected.delete(b.transactionId);refreshTotal(true)};
   const name=el('span','',fmt(b.receivedDate)+' · '+b.transactionId+' · '+money(b.remainingAmount,b.currency)+(b.consolidationId?' · '+b.consolidationId:''));label.append(check,name);list.append(label);
  }refreshTotal(true);
 }
 groupSelect.onchange=paint;
 if(refundMode){
  for(const [title,node] of [['Assigned salesman / location',who],['Refund amount',amount],['Refund date',date],['Reason',reason]]){const label=el('label','',title);label.style.display='block';body.append(label,node);}
  body.append(paidLabel,feedback,save);
  const recover=el('button','bbba-secondary','Retry unresolved refund');recover.type='button';recover.hidden=true;body.append(recover);
  const syncRecovery=()=>{try{recover.hidden=!storageKey||!sessionStorage.getItem(storageKey)}catch(_){recover.hidden=true}};
  const setBusy=v=>{sending=v;save.disabled=v||!context;dismiss.disabled=v;recover.disabled=v;groupSelect.disabled=v;amount.disabled=v;date.disabled=v;reason.disabled=v;paid.disabled=v;list.querySelectorAll('input').forEach(x=>x.disabled=v);};
  async function postRefund(payload){
   setBusy(true);
   try{
    const r=await window.BBARAdapter.rpc('bb_customer_balance_refund_save_v1',{p_payload:payload});if(!r?.success)throw Error('Refund not confirmed');
    try{sessionStorage.removeItem(storageKey)}catch(_){}
    sending=false;closeBalancePanel();await load();alert(r.status==='REVERSED'?'Refund '+r.refundId+' was already corrected. No new refund was posted.':'Refund '+r.refundId+' registered. Status: '+(r.status||'AVAILABLE')+'.');
   }catch(e){
    const rejected=Number(e.httpStatus)>=400&&Number(e.httpStatus)<500&&/^(P0001|22[A-Z0-9]{3}|23[A-Z0-9]{3}|42501)$/.test(e.dbCode||'');
    if(rejected){try{sessionStorage.removeItem(storageKey)}catch(_){};feedback.textContent='Refund rejected: '+(e.message||e)+' · Refresh if the available balance changed.';}
    else feedback.textContent='Refund result is uncertain: '+(e.message||e)+' · Use Retry unresolved refund to check with the original request ID.';
   }finally{setBusy(false);syncRecovery();refreshTotal();}
  }
  recover.onclick=async()=>{if(sending||!storageKey)return;let pending;try{pending=JSON.parse(sessionStorage.getItem(storageKey)||'null')}catch(_){}if(!pending?.id||!pending.fingerprint)return;let payload;try{payload=JSON.parse(pending.fingerprint)}catch(_){feedback.textContent='Invalid stored refund details';return;}if(payload.customerId!==g.customerId)return;payload.requestId=pending.id;if(!confirm('Retry the same refund request for '+money(payload.amount,payload.currency)+'? The existing request ID prevents posting twice.'))return;await postRefund(payload);};
  Promise.all([window.BBARAdapter.ensureSession(),window.BBARAdapter.rpc('bb_customer_balance_refund_context_v1',{p_customer_id:g.customerId})]).then(([session,r])=>{if(balancePanel!==backdrop)return;const actor=norm(session?.user?.id);if(!actor)throw Error('Signed-in user identity unavailable');storageKey='bb:refund:pending:'+actor+':'+g.customerId;context=r;who.textContent=r.salesmanName+' · '+r.locationCode;syncRecovery();refreshTotal()}).catch(e=>{who.textContent=e.message||'Refund access denied';save.disabled=true});
  save.onclick=async()=>{
   if(sending||!context)return;const c=currentGroup().currency,n=Number(amount.value),ids=selectedRows().map(b=>b.transactionId);
   if(!ids.length||!Number.isFinite(n)||n<=0||n*scale(c)>totalMinor()+0.00001||Math.abs(n*scale(c)-Math.round(n*scale(c)))>0.00001||!date.value||date.value>today()||norm(reason.value).length<3||!paid.checked){feedback.textContent='Check amount, date, reason and physical cash confirmation.';return;}
   const payload={customerId:g.customerId,salesmanStaffId:context.salesmanStaffId,currency:c,amount:n,refundDate:date.value,reason:norm(reason.value),cashPaidConfirmed:true,transactionIds:ids.sort()};
   const fingerprint=JSON.stringify(payload);if(!storageKey){feedback.textContent='Secure refund session unavailable.';return;}
   let previous=null;try{previous=JSON.parse(sessionStorage.getItem(storageKey)||'null')}catch(_){}
   if(previous&&previous.fingerprint!==fingerprint){feedback.textContent='A previous refund result is unresolved. Use Retry unresolved refund before entering a different refund.';syncRecovery();return;}
   if(!globalThis.crypto?.randomUUID){feedback.textContent='Secure request identifier unavailable.';return;}
   payload.requestId=previous?.id||crypto.randomUUID();
   if(!confirm('Register '+money(n,c)+' already refunded to '+g.name+'? This immediately reduces the customer balance.'))return;
   try{sessionStorage.setItem(storageKey,JSON.stringify({fingerprint,id:payload.requestId}))}catch(_){feedback.textContent='Unable to protect refund retry. Enable session storage.';return;}
   await postRefund(payload);
  };
 }else{
  body.append(el('p','bbba-muted','Save compatible receipts as one live consolidation. Its balance is the sum of the original remaining receipts, never additional credit.'));
  const saved=el('div','bbba-summary','Loading saved consolidations…');body.append(saved);
  window.BBARAdapter.rpc('bb_customer_balance_group_list_v1',{p_customer_id:g.customerId}).then(groups=>{if(balancePanel!==backdrop)return;saved.replaceChildren();if(!groups?.length){saved.textContent='No saved consolidations.';return;}for(const group of groups){const row=el('div');row.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap';row.append(el('strong','',group.groupId+' · '+money(group.remainingAmount,group.currency)));if(state.canSubmit&&Number(group.remainingAmount)>0){const pay=el('button','bbba-secondary','Use for A/R Payment');pay.type='button';pay.onclick=()=>openConsolidatedPayment(g,group);row.append(pay);}if(state.canRefund&&Number(group.remainingAmount)>0){const use=el('button','bbba-secondary','Refund this consolidation');use.type='button';use.onclick=()=>{const refs=new Set((group.sources||[]).map(x=>x.transactionId));openBalancePanel({...g,rows:g.rows.filter(x=>refs.has(x.transactionId))},true);};row.append(use);}saved.append(row);}}).catch(e=>{saved.textContent=e.message||'Could not load saved consolidations';});
  if(state.canConsolidate){body.append(feedback,saveGroup);saveGroup.onclick=async()=>{if(sending||selectedRows().length<2)return;sending=true;saveGroup.disabled=true;dismiss.disabled=true;groupSelect.disabled=true;list.querySelectorAll('input').forEach(x=>x.disabled=true);try{const r=await window.BBARAdapter.rpc('bb_customer_balance_group_save_v1',{p_customer_id:g.customerId,p_transaction_ids:selectedRows().map(x=>x.transactionId)});if(!r?.success)throw Error('Consolidation not confirmed');sending=false;closeBalancePanel();await load();alert('Saved '+r.groupId+' · '+money(r.remainingAmount,r.currency)+'. No new bank transaction or credit was created.');}catch(e){feedback.textContent=e.message||'Could not save consolidation';}finally{sending=false;dismiss.disabled=false;groupSelect.disabled=false;list.querySelectorAll('input').forEach(x=>x.disabled=false);refreshTotal();}};}
  if(state.canRefund){body.append(toRefund);toRefund.onclick=()=>openBalancePanel({...g,rows:selectedRows()},true);}
 }
 paint();
}
function render(){
 if(!contents)return;
 const scroll=contents.scrollTop;contents.replaceChildren();
 const groups=groupsFor(state.balances,state.location,state.search),rows=groups.flatMap(g=>g.rows),sum=totals(rows);
 if(state.active&&!rows.some(b=>key(b)===state.active))clearActive();
 contents.append(el('div','bbba-summary',groups.length+' customers · '+rows.length+' available transactions · USD '+money(sum.USD,'USD')+' · KHR '+money(sum.KHR,'KHR')));
 if(!groups.length){contents.append(el('div','bbba-empty','No available registered balances match this view.'));return}
 const table=el('table','bbba-ledger'),body=el('tbody');
 headings(table,[['#','bbba-no'],['Customer',''],['Location',''],['Transactions','bbba-num'],['USD Available','bbba-num'],['KHR Available','bbba-num']]);
 groups.forEach((g,i)=>{
  const expanded=state.expanded.has(g.id),row=el('tr','bbba-customer'+(expanded?' expanded':''));
  cell(row,'td',i+1,'bbba-no');
  const name=cell(row,'td',undefined,'bbba-name'),toggle=el('button','bbba-toggle',(expanded?'▾ ':'▸ ')+g.name);
  toggle.type='button';toggle.setAttribute('aria-expanded',String(expanded));
  function flip(){if(state.busy)return;if(expanded){state.expanded.delete(g.id);if(g.rows.some(b=>key(b)===state.active))clearActive()}else state.expanded.add(g.id);render()}
  row.onclick=flip;toggle.onclick=e=>{e.stopPropagation();flip()};name.append(toggle,el('small','bbba-muted',g.customerId));
  cell(row,'td',g.location||'—');cell(row,'td',g.rows.length,'bbba-num');cell(row,'td',money(g.total.USD,'USD'),'bbba-num');cell(row,'td',money(g.total.KHR,'KHR'),'bbba-num');body.append(row);
  if(!expanded)return;
  const er=el('tr','bbba-expanded'),ec=el('td');ec.colSpan=6;
  const actions=el('div');actions.style.cssText='display:flex;gap:8px;flex-wrap:wrap;margin:0 0 10px';
  const consolidate=el('button','bbba-secondary','Consolidate Balance');consolidate.type='button';consolidate.onclick=()=>openBalancePanel(g,false);actions.append(consolidate);
  if(state.canRefund){const refund=el('button','bbba-secondary','Refund Balance');refund.type='button';refund.onclick=()=>openBalancePanel(g,true);actions.append(refund);}
  ec.append(actions);
  const wrap=el('div','bbba-transactions-wrap'),tx=el('table','bbba-transactions'),tb=el('tbody');
  headings(tx,[['#','bbba-no'],['Received date ↑',''],['Transaction ID / Bank',''],['Original','bbba-num'],['Used','bbba-num'],['Available','bbba-num'],['Status',''],['Action','']]);
  function renderReceipt(b,j,source=false){
   const active=state.active===key(b),line=el('tr',active?'active':'');
   cell(line,'td',j+1,'bbba-no');cell(line,'td',fmt(b.receivedDate));if(source)line.classList.add('bbba-source-row');
   const ref=cell(line,'td');ref.append(el('strong','',b.transactionId),el('small','bbba-muted',norm(b.bankName)||'Bank unknown'));
   if(norm(b.payer))ref.append(el('small','bbba-muted','Payer: '+norm(b.payer)));
   if(norm(b.consolidationId))ref.append(el('small','bbba-muted','Consolidated: '+norm(b.consolidationId)));
   cell(line,'td',money(b.originalAmount??(Number(b.remainingAmount)+Number(b.usedAmount||0)),b.currency),'bbba-num');
   cell(line,'td',money(b.usedAmount,b.currency),'bbba-num');
   const av=cell(line,'td',money(b.remainingAmount,b.currency),'bbba-num');
   if(norm(b.invoiceCurrency)!==norm(b.currency))av.append(el('small','bbba-muted','A/R '+money(b.equivalentRemaining,b.invoiceCurrency)));
   cell(line,'td',Number(b.usedAmount)>0?'Partially used':'Never used');
   const action=cell(line,'td'),pick=el('button','bbba-secondary',active?'Hide details':'Select');pick.type='button';
   pick.onclick=()=>{if(state.busy)return;if(active)clearActive();else{state.active=key(b);state.selected=new Map(recommend(b).picks.map(x=>[norm(x.id),x.amount]))}render();if(state.active)$('bbBADetail')?.scrollIntoView({block:'nearest'})};
   action.append(pick);tb.append(line);
   if(active){const dr=el('tr'),dc=el('td'),area=el('div');dc.colSpan=8;area.id='bbBADetail';dc.append(area);dr.append(dc);tb.append(dr)}
  }
  ledgerEntries(g.rows).forEach((entry,j)=>{
   if(entry.receipt){renderReceipt(entry.receipt,j);return;}
   const group=entry,groupKey=JSON.stringify([g.id,group.groupId]),expanded=state.expandedSources.has(groupKey);
   const line=el('tr','bbba-consolidated-row');
   line.dataset.consolidationId=group.groupId;
   cell(line,'td',j+1,'bbba-no');
   const dates=group.rows.map(x=>norm(x.receivedDate)).filter(Boolean).sort();
   cell(line,'td',dates.length?(fmt(dates[0])+(dates[0]!==dates.at(-1)?' – '+fmt(dates.at(-1)):'')):'Not recorded');
   const ref=cell(line,'td');ref.append(el('strong','',group.groupId),el('small','bbba-muted','Consolidated balance · '+group.rows.length+' available original receipt(s)'));
   const sumField=field=>group.rows.reduce((n,b)=>n+minor(field(b),group.currency),0)/scale(group.currency);
   cell(line,'td',money(sumField(b=>b.originalAmount??(Number(b.remainingAmount)+Number(b.usedAmount||0))),group.currency),'bbba-num');
   cell(line,'td',money(sumField(b=>b.usedAmount),group.currency),'bbba-num');
   const av=cell(line,'td',undefined,'bbba-num');av.append(el('strong','bbba-group-total',money(group.remainingAmount,group.currency)));
   const eligible=group.rows.filter(recordedSource).reduce((n,b)=>n+availableMinor(b),0)/scale(group.invoiceCurrency);
   if(group.rows.some(b=>!recordedSource(b)))av.append(el('small','bbba-muted',money(eligible,group.invoiceCurrency)+' with recorded bank/date'));
   else if(group.invoiceCurrency!==group.currency)av.append(el('small','bbba-muted','A/R '+money(eligible,group.invoiceCurrency)));
   cell(line,'td','Consolidated');
   const action=cell(line,'td'),buttons=el('div','bbba-group-actions');
   if(state.canSubmit){const select=el('button','bbba-secondary','Select consolidated balance');select.type='button';select.disabled=eligible<=0;select.onclick=()=>openConsolidatedPayment(g,group);buttons.append(select);}
   const show=el('button','bbba-secondary',expanded?'Hide sources':'View sources ('+group.rows.length+')');show.type='button';show.setAttribute('aria-expanded',String(expanded));show.onclick=()=>{if(state.busy)return;if(expanded){state.expandedSources.delete(groupKey);if(group.rows.some(b=>key(b)===state.active))clearActive();}else state.expandedSources.add(groupKey);render();};buttons.append(show);action.append(buttons);tb.append(line);
   if(expanded){const note=el('tr','bbba-source-row'),td=cell(note,'td','Original receipts below are already included in the consolidated balance (not additional credit).');td.colSpan=8;tb.append(note);group.rows.forEach((b,k)=>renderReceipt(b,k,true));}
  });
  tx.append(tb);wrap.append(tx);ec.append(wrap);er.append(ec);body.append(er);
 });
 table.append(body);contents.append(table);detail();contents.scrollTop=scroll;
}
async function load(){
 if(state.busy)return;state.busy=true;
 if(notification)notification.textContent='Loading live registered balances and A/R…';
 try{
  const data=await window.BBARAdapter.rpc('bb_ar_bank_assistant_list_v1');
  if(!data?.success)throw Error('Invalid Bank Assistant response');
  state.balances=Array.isArray(data.balances)?data.balances:[];
  state.invoices=Array.isArray(data.invoices)?data.invoices:[];
  state.canSubmit=!!data.canSubmit;state.canApprove=!!data.canApprove;state.canConsolidate=!!data.canConsolidate;state.canRefund=!!data.canRefund;
  if(refundHistoryButton)refundHistoryButton.hidden=!(state.canRefund||state.canApprove);
  state.balances=state.balances.filter(b=>Number(b.remainingAmount)>0);
  if(!state.balances.some(b=>key(b)===state.active))clearActive();
  const valid=new Set(state.balances.map(groupKey));state.expanded=new Set([...state.expanded].filter(id=>valid.has(id)));
  updateLocations();
  if(notification)notification.textContent='Live ledger · '+valid.size+' customers · '+state.balances.length+' available transactions · '+state.invoices.length+' outstanding invoice rows';
  render();
 }catch(e){
  if(notification)notification.textContent='Bank Assistant error: '+(e.message||e)+
    ' · Ensure the Cloud/Local database upgrade is installed';
 }finally{state.busy=false;validate()}
}
async function submit(b,note,btn){
 validate();if(btn.disabled||state.busy||!state.canSubmit)return;
 const valid=new Map(invoicesFor(b).map(i=>[norm(i.invoiceId),i]));
 const allocations=[...state.selected].filter(([id,n])=>valid.has(id)&&Number(n)>0)
  .map(([invoiceId,amount])=>({invoiceId,amount:String(amount)}));
 if(!allocations.length)return;
 if(!confirm('Send '+allocations.length+' invoice allocation(s) to Admin review?\nNo money deducted until approval.'))return;
 state.busy=true;btn.disabled=true;btn.textContent='Submitting…';
 try{
  const result=await window.BBARAdapter.rpc('bb_ar_bank_assistant_submit_v1',
   {p_payload:{customerId:b.customerId,transactionId:b.transactionId,allocations,note:norm(note)}});
  if(!result?.success)throw Error('Recommendation was not accepted');
  if(typeof loadAR==='function'){
   try{await loadAR(true)}catch(refreshError){console.warn('Bank Assistant: recommendation saved but A/R list refresh failed',refreshError)}
  }
  state.busy=false;state.selected.clear();await load();
  if(state.canApprove&&typeof window.openRequestReview==='function'&&
   (typeof VIEW==='undefined'||VIEW==='all')){
   if(confirm('Request '+result.requestId+' created.\nOpen the existing Admin Payment Review now?')){
    close();void window.openRequestReview(result.requestId);
   }
  }else alert('Sent '+result.requestId+' to A/R Pending Payment Review.\nNo registered balance was deducted.');
 }catch(e){alert('Could not submit recommendation: '+(e.message||e))}
 finally{state.busy=false;btn.disabled=false;btn.textContent='Submit to Pending Payment Review'}
}
function open(){if(!overlay||state.busy)return;state.expanded.clear();clearActive();state.expandedSources.clear();state.search='';state.location='';state.balances=[];state.invoices=[];state.canSubmit=false;state.canRefund=false;state.canApprove=false;if(refundHistoryButton)refundHistoryButton.hidden=true;if(searchInput)searchInput.value='';updateLocations();overlay.hidden=false;document.body.classList.add('bbba-open');render();void load()}
function close(){if(balancePanel)return;if(overlay)overlay.hidden=true;document.body.classList.remove('bbba-open')}
function install(){
 if(!window.BBARAdapter?.rpc)return;
 const anchor=$('bbARBankSyncControls')||document.querySelector('.filters');if(!anchor)return;
 const style=el('style');
 style.textContent='body.bbba-open{overflow:hidden}.bbba-overlay[hidden]{display:none!important}'+
 '.bbba-overlay{position:fixed;inset:0;z-index:2147482000;background:#10253fb8;padding:10px;display:flex;justify-content:center;align-items:center}'+
 '.bbba-modal{background:#fff;color:#233b52;width:min(1700px,100%);height:calc(100vh - 20px);border-radius:14px;display:flex;flex-direction:column;overflow:hidden;font-family:inherit}'+
 '.bbba-head{display:flex;align-items:center;flex-wrap:wrap;gap:9px;background:#edf6fd;border-bottom:1px solid #d3e3f0;padding:12px}'+
 '.bbba-head h2{font-size:18px;margin:0;flex:1}.bbba-head button,.bbba-secondary{background:#fff;color:#185991;border:1px solid #abc6df;border-radius:8px;padding:8px;cursor:pointer;font-weight:700}'+
 '.bbba-search{padding:8px;border:1px solid #bcd0e2;border-radius:8px;flex:1;max-width:260px;min-width:140px}.bbba-status{padding:9px 12px;color:#607890;font-size:12px}'+
 '.bbba-scroll{overflow:auto;flex:1;padding:12px}.bbba-summary{background:#eef7fe;padding:9px;font-size:12px;font-weight:700;border-radius:8px;margin:8px 0}'+
 '.bbba-location{padding:8px;border:1px solid #bcd0e2;border-radius:8px;background:white;color:#233b52}.bbba-ledger,.bbba-transactions{width:100%;border-collapse:separate;border-spacing:0;font-size:13px;color:#233b52}.bbba-ledger>thead>tr>th{position:sticky;top:0;z-index:2;background:#e6f1fb;white-space:nowrap}.bbba-ledger th,.bbba-ledger td{padding:10px 9px;border-bottom:1px solid #dce7f0;text-align:left;vertical-align:middle}.bbba-ledger .bbba-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.bbba-ledger .bbba-no{width:36px;text-align:center;color:#62798e}.bbba-customer{cursor:pointer;background:#fff}.bbba-customer:hover,.bbba-customer.expanded{background:#eef7fe}.bbba-toggle{border:0;background:none;color:#185991;font-weight:800;font-size:13px;text-align:left;cursor:pointer;padding:0}.bbba-name{min-width:155px}.bbba-expanded>td{padding:8px 12px 12px!important;background:#f5f9fd}.bbba-transactions-wrap{overflow-x:auto}.bbba-transactions{background:white;min-width:760px}.bbba-transactions th{background:#eaf2f8;font-size:11px}.bbba-transactions td{font-size:12px}.bbba-transactions tr.active{background:#e5f3ff}.bbba-transactions .bbba-detail{margin:2px 0;background:#fff} .bbba-transactions .bbba-secondary{white-space:nowrap}.bbba-consolidated-row{background:#eef7fe}.bbba-group-total{font-size:16px;color:#185991}.bbba-group-actions{display:flex;flex-wrap:wrap;gap:6px}.bbba-source-row{background:#f8fbfd}.bbba-source-row td{color:#526a80}'+
 '.bbba-muted{font-size:11px;color:#5f7489;line-height:1.55;display:block;overflow-wrap:anywhere}.bbba-detail{border:1px solid #d8e4ed;padding:12px;border-radius:9px;margin:14px 0}'+
 '.bbba-detail h3{margin:0;font-size:16px}.bbba-buttons{display:flex;gap:7px;margin:10px 0}.bbba-invoices{max-height:275px;overflow:auto;border:1px solid #dce7f0;border-radius:8px}'+
 '.bbba-invoice{display:flex;gap:12px;align-items:center;border-bottom:1px solid #edf1f6;padding:8px}.bbba-invoice-label{display:flex;align-items:center;gap:9px;flex:1}'+
 '.bbba-invoice-label small{display:block}.bbba-amount{width:100px;max-width:35%;border:1px solid #c1d2e1;border-radius:7px;padding:7px}.bbba-primary{background:#1b6cad;color:#fff;border:0;border-radius:8px;padding:11px;font-weight:800;cursor:pointer}'+
 '.bbba-primary:disabled{opacity:.5}.bbba-error{color:#b34426;font-size:12px}.bbba-note{width:100%;box-sizing:border-box;border:1px solid #d0dfec;border-radius:8px;padding:9px;margin:9px 0}'+
 '#bbARBankAssistantBtn{background:#185c96;color:#fff;border:1px solid #185c96}.bbba-empty{padding:15px;color:#62798e;font-size:12px}'+
 '@media(max-width:640px){.bbba-overlay{padding:0}.bbba-modal{height:100dvh;max-height:100dvh;border-radius:0}.bbba-ledger{min-width:590px}.bbba-search{max-width:none}.bbba-head h2{flex-basis:100%}}';
 document.head.append(style);
 const button=el('button','btn','🏦 Bank Assistant');button.id='bbARBankAssistantBtn';
 button.type='button';button.onclick=open;
 if(anchor.id==='bbARBankSyncControls')anchor.insertAdjacentElement('afterend',button);else anchor.append(button);
 overlay=el('div','bbba-overlay');overlay.id='bbARBankAssistantOverlay';overlay.hidden=true;
 const modal=el('div','bbba-modal'),header=el('div','bbba-head');
 header.append(el('h2','', '🏦 Bank Assistant'));
 header.append(el('small','bbba-muted','Grouped ledger · Refund date edit v3'));
 const refresh=el('button','','↻ Refresh');refresh.onclick=()=>void load();header.append(refresh);
 refundHistoryButton=el('button','','Refund History');refundHistoryButton.type='button';refundHistoryButton.hidden=true;refundHistoryButton.onclick=openRefundHistory;header.append(refundHistoryButton);
 locationFilter=el('select','bbba-location');locationFilter.setAttribute('aria-label','Filter location');updateLocations();locationFilter.onchange=()=>{if(state.busy){locationFilter.value=state.location;return}state.location=locationFilter.value;render()};header.append(locationFilter);
 const search=el('input','bbba-search');searchInput=search;search.placeholder='Search customer, payer, transaction';search.setAttribute('aria-label','Search customer or transaction');search.oninput=()=>{if(state.busy){search.value=state.search;return}state.search=search.value;render()};header.append(search);
 const dismiss=el('button','','✕ Close');dismiss.onclick=close;header.append(dismiss);
 notification=el('div','bbba-status','Ready to load current balances');
 contents=el('div','bbba-scroll');
 modal.append(header,notification,contents);overlay.append(modal);
 overlay.onclick=e=>{if(e.target===overlay)close()};
 document.body.append(overlay);window.BBAROpenBankAssistant=open;
 const oldReview=window.openRequestReview;
 if(typeof oldReview==='function')window.openRequestReview=async function(...args){
  const result=await oldReview.apply(this,args);
  const request=(typeof currentRequest!=='undefined')?currentRequest:null;
  const method=$('reviewPaymentMethod'),transaction=$('reviewTransactionId');
  if(method)method.disabled=false;if(transaction)transaction.readOnly=false;
  if(request?.requestType==='Bank Assistant'){
   const meta=$('requestReviewMeta');
   if(meta){meta.append(el('div','bbba-summary','Bank Assistant · Original bank received date is preserved. A/R Payment Date will be Admin approval date.'));for(const x of request.consolidatedSources||[])meta.append(el('div','bbba-muted',fmt(x.receivedDate)+' · '+x.transactionId+' · '+x.bankName+' · '+money(x.amount,request.currency)));}
   if(method){method.value='Bank';method.disabled=true}
   if(transaction){transaction.value=request.transactionId;transaction.readOnly=true}
  }
  return result;
 };
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install,{once:true});else install();
})();
