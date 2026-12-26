(function(){
let selectedSingle=null,selectedBatch=null;
function protectTransactionIdFields(){
 // The actual Admin status comes from the authenticated A/R access profile.
 // Read-only is fail-closed while the profile loads; Supabase also guards writes.
 const admin=typeof sessionProfile!=='undefined'&&sessionProfile?.role==='admin';
 for(const fieldId of ['transactionId','batchTransactionId','reviewTransactionId']){
  const input=document.getElementById(fieldId);
  if(!input)continue;
  input.readOnly=!admin;
  input.setAttribute('aria-readonly',String(!admin));
  input.placeholder=admin?'Enter manual Transaction ID or choose Use':'Choose an Admin-registered transaction (manual ID locked)';
  const noteId='bbManualIdNote_'+fieldId;
  let note=document.getElementById(noteId);
  if(!note){note=document.createElement('div');note.id=noteId;note.style.cssText='font-size:11px;line-height:1.4;color:#5d7087;margin-top:4px';input.insertAdjacentElement('afterend',note);}
  note.textContent=admin?'Admin: manual Transaction ID permitted.':'Staff: manual Transaction ID locked. Select Use for a registered balance or ask Admin to register a new payment.';
 }
}

// Registered bank metadata comes from the VERIFIED transaction, not a guessed payer bank.
// Keep date values as ISO YYYY-MM-DD for native <input type="date"> on PC, PWA and APK.
function registeredBankReceivedISO(row){
 const match=String(row?.received_date||'').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
 if(!match)return '';
 const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]);
 const dt=new Date(Date.UTC(year,month-1,day));
 return year>=2000&&year<=2100&&dt.getUTCFullYear()===year&&
  dt.getUTCMonth()+1===month&&dt.getUTCDate()===day
  ?match[1]+'-'+match[2]+'-'+match[3]:'';
}
function registeredBankReceivedLabel(row){
 const iso=registeredBankReceivedISO(row);
 if(!iso)return 'Not recorded';
 const m=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
 return iso.slice(8,10)+'-'+m[Number(iso.slice(5,7))-1]+'-'+iso.slice(0,4);
}
function registeredBankDetailLine(row){
 const bankName=String(row?.bank_name||'').trim();
 return 'Received: '+registeredBankReceivedLabel(row)+' · Bank: '+(bankName||'Not recorded — enter manually');
}
function applyRegisteredBankDetails(row,transactionIdField,bankField,dateField){
 const tx=document.getElementById(transactionIdField);
 const bank=document.getElementById(bankField);
 const date=document.getElementById(dateField);
 if(tx)tx.value=String(row.transaction_id||'').trim();
 // Clear stale bank name from another receipt. Never invent a bank from payer identity.
 if(bank)bank.value=String(row.bank_name||'').trim();
 const receivedISO=registeredBankReceivedISO(row);
 if(date&&receivedISO)date.value=receivedISO;
 return !String(row.bank_name||'').trim()
  ?'This receipt has no receiving Bank name recorded. Please enter the actual Bank name before saving.'
  :'Registered receipt selected. Received date and Bank name filled from Bank Register.';
}
function appendRegisteredBankDetails(line,row){
 const details=document.createElement('div');
 details.style.cssText='font-size:11px;line-height:1.5;color:#58748e;margin:4px 0 8px;overflow-wrap:anywhere';
 details.textContent=registeredBankDetailLine(row);
 line.append(details);
}
function appendBankSelectionNote(panel,text){
 let note=panel.querySelector?.('[data-registered-bank-selection-note]');
 if(!note){note=document.createElement('div');note.setAttribute('data-registered-bank-selection-note','');
  note.style.cssText='font-size:11px;line-height:1.5;border-radius:7px;padding:7px;margin:7px 0;background:#edf6ff;color:#27527c';
  panel.append(note);}
 note.textContent=text;
}
function bankSnapshot(customerId){try{const s=JSON.parse(localStorage.getItem('BB_SUPABASE_DEV_SESSION_V1')||'null');const t=s?.access_token||'';const sub=JSON.parse(atob(t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).sub;if(!sub)return null;const data=JSON.parse(localStorage.getItem('bb-bank-bulk-v1:'+sub)||'null');if(!data)return null;return (data.rows||[]).filter(x=>String(x.customer_id)===String(customerId)&&Number(x.remaining_amount)>0);}catch(_){return null;}}
function removeUsedBankCache(customerId,transactionId){
 try{const s=JSON.parse(localStorage.getItem('BB_SUPABASE_DEV_SESSION_V1')||'null');const sub=JSON.parse(atob((s?.access_token||'').split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).sub;
 if(!sub||!customerId||!transactionId)return;
 const key='bb-bank-bulk-v1:'+sub;const saved=JSON.parse(localStorage.getItem(key)||'null');if(!saved)return;
 saved.rows=(saved.rows||[]).filter(x=>!(String(x.customer_id)===String(customerId)&&String(x.transaction_id)===String(transactionId)));
 localStorage.setItem(key,JSON.stringify(saved));
 }catch(_){}
}
async function refreshCustomerBankCache(customerId){
 // A/R must fetch the REAL remaining balance after each successful use.
 // The shared Invoice Generator bulk cache may have hidden a partially used
 // transaction. This RPC is authorized for A/R editors and Invoice creators.
 const id=String(customerId||'').trim();
 if(!id||typeof window.BBARAdapter?.rpc!=='function')return false;
 const fresh=await window.BBARAdapter.rpc('bb_customer_bank_balance_list_v2',{p_customer_id:id});
 if(!Array.isArray(fresh))throw Error('Invalid bank balance response');
 const session=JSON.parse(localStorage.getItem('BB_SUPABASE_DEV_SESSION_V1')||'null');
 const jwt=String(session?.access_token||'').split('.')[1]||'';
 if(!jwt)return false;
 const sub=JSON.parse(atob(jwt.replace(/-/g,'+').replace(/_/g,'/'))).sub;
 if(!sub)return false;
 const key='bb-bank-bulk-v1:'+sub;
 const saved=JSON.parse(localStorage.getItem(key)||'null')||{rows:[]};
 const normalized=fresh.filter(row=>Number(row.remaining_amount)>0).map(row=>{
  const currency=String(row.currency||'USD').toUpperCase();
  const invoiceCurrency=String(row.invoice_currency||currency).toUpperCase();
  const rate=Number(row.approved_exchange_rate||1);
  const remaining=Number(row.remaining_amount||0);
  const equiv=currency===invoiceCurrency?remaining:
   rate>1?(currency==='KHR'?remaining/rate:remaining*rate):0;
  return {
   customer_id:id,transaction_id:row.transaction_id,
   original_amount:Number(row.original_amount||0),
   used_amount:Number(row.used_amount||0),
   remaining_amount:remaining,amount:remaining,
   currency,invoice_currency:invoiceCurrency,
   approved_exchange_rate:rate,received_date:row.received_date,
   bank_name:row.bank_name||'',
   equivalent_remaining:equiv,equivalent_amount:equiv
  };
 });
 saved.rows=(Array.isArray(saved.rows)?saved.rows:[])
  .filter(row=>String(row.customer_id)!==id).concat(normalized);
 saved.syncedAt=Date.now();
 localStorage.setItem(key,JSON.stringify(saved));
 document.dispatchEvent(new CustomEvent('bb:bank-cache-updated',{
  detail:{customerId:id,balances:normalized,transactions:normalized,
   syncedAt:saved.syncedAt}
 }));
 return true;
}
function addBankRefreshButton(panel,customerId,render){
 const b=document.createElement('button');
 b.type='button';
 b.textContent='↻ Refresh Bank Balance';
 b.style.cssText='display:block;margin:9px 0 6px;border:1px solid #b5c7dc;border-radius:8px;padding:7px 10px;background:#f4f8fc;color:#174a91;font-size:12px;font-weight:700';
 b.onclick=async()=>{
  b.disabled=true;b.textContent='Refreshing bank balance…';
  try{await refreshCustomerBankCache(customerId);render();}
  catch(error){b.disabled=false;b.textContent='↻ Retry Bank Refresh';console.warn('A/R bank refresh:',error);}
 };
 panel.prepend(b);
}
// All amounts stay in their original currency; only A/R applied amount is converted.
function walletQuote(row,invoiceCurrency,rate,amount){
 const bank=String(row.currency||'').toUpperCase(),inv=String(invoiceCurrency||'').toUpperCase();
 const remaining=Number(row.remaining_amount),fx=Number(rate),applied=Number(amount);
 const cross=bank!==inv,approved=Number(row.approved_exchange_rate||0);
 const rateValid=!cross||(Number.isFinite(fx)&&fx>1&&(!Number.isFinite(approved)||approved<=1||Math.abs(fx-approved)<=0.000001));
 const factor=cross?(bank==='KHR'?fx:1/fx):1;
 const scale=inv==='KHR'?1:100;
 const max=rateValid?Math.floor((remaining/factor)*scale+1e-8)/scale:0;
 const debit=rateValid?applied*factor:0;
 const residual=remaining-debit;
 const roundingCandidate=rateValid&&Number.isFinite(applied)&&applied>0&&residual>0&&residual<(bank==='KHR'?500:0.10)-1e-8?residual:0;
 return {bank,inv,cross,approved,rateValid,max,debit,remaining,roundingCandidate,
  valid:rateValid&&Number.isFinite(applied)&&applied>0&&applied<=max+1e-8&&Math.abs(applied*scale-Math.round(applied*scale))<1e-6};
}
function walletMoney(value,currency){
 return currency+' '+Number(value||0).toLocaleString('en-US',{maximumFractionDigits:currency==='KHR'?4:2});
}
function singleWalletQuote(){
 if(!selectedSingle)return null;
 const input=document.getElementById('bbARWalletRate');
 const a=document.getElementById('payAmount');
 return walletQuote(selectedSingle.row,selectedSingle.invoiceCurrency,input?input.value:selectedSingle.rate,a?.value);
}
function renderSingleQuote(){
 const out=document.getElementById('bbARWalletQuote'),q=singleWalletQuote();
 if(!out||!q)return;
 if(!q.rateValid){out.textContent='Enter the actual payment exchange rate (1 USD = KHR).';return;}
 out.textContent='Available equivalent: '+walletMoney(q.max,q.inv)+' · Wallet debit: '+walletMoney(q.debit,q.bank)+' · Remaining before rounding: '+walletMoney(Math.max(0,q.remaining-q.debit),q.bank)+(q.valid&&q.roundingCandidate>0?' · Small balance: closes to zero on save if eligible (shared receipt safeguards apply).':'')+(q.valid?'':' · Check amount to clear');
 out.style.color=q.valid?'#146c43':'#b42318';
}
function selectSingleWallet(panel,row,item){
 const inv=String(item.currency||'').toUpperCase();
 selectedSingle={transactionId:String(row.transaction_id),rate:Number(row.approved_exchange_rate||1),customerId:String(item.customerId),invoiceId:String(item.invoiceId),invoiceCurrency:inv,row};
 const feedback=applyRegisteredBankDetails(row,'transactionId','payBank','payDate');
 appendBankSelectionNote(panel,feedback);
 panel.querySelector('#bbARWalletFx')?.remove();
 const box=document.createElement('div');box.id='bbARWalletFx';
 box.style.cssText='padding:10px;margin:8px 0;border:1px solid #b5c7dc;border-radius:8px;background:#f4f8fc';
 const q=walletQuote(row,inv,selectedSingle.rate,0);
 if(q.cross){
  const label=document.createElement('label');label.htmlFor='bbARWalletRate';label.textContent='Payment Exchange Rate · 1 USD = KHR';
  const input=document.createElement('input');input.id='bbARWalletRate';input.type='number';input.min='1.000001';input.step='any';input.inputMode='decimal';
  input.placeholder='Enter actual payment rate';
  if(q.approved>1){input.value=String(q.approved);input.readOnly=true;label.textContent+=' (approved rate)';}
  box.append(label,input);
  input.addEventListener('input',()=>{const quote=singleWalletQuote();const a=document.getElementById('payAmount');if(quote?.rateValid&&a&&(!Number(a.value)||Number(a.value)>quote.max))a.value=String(Math.min(Number(item.outstanding),quote.max));renderSingleQuote();});
 }
 const result=document.createElement('div');result.id='bbARWalletQuote';result.style.cssText='margin-top:6px;font-size:12px;font-weight:700';box.append(result);
 panel.append(box);
 const a=document.getElementById('payAmount');const quote=singleWalletQuote();
 if(a&&quote?.rateValid&&(!Number(a.value)||Number(a.value)>quote.max))a.value=String(Math.min(Number(item.outstanding),quote.max));
 renderSingleQuote();
}
function showWallet(){
 protectTransactionIdFields();
 const bank=document.getElementById('bankFields');
 if(!bank)return;
 let panel=document.getElementById('bbWalletAR');
 if(!panel){panel=document.createElement('div');panel.id='bbWalletAR';bank.append(panel);}
 if(selectedSingle){
  const tx=document.getElementById('transactionId');
  if(tx&&String(tx.value).trim()===selectedSingle.transactionId)tx.value='';
 }
 selectedSingle=null;
 const item=typeof currentInvoice!=='undefined'?currentInvoice:null;
 if(!item||document.getElementById('payMethod')?.value!=='Bank'){panel.textContent='';return;}
 const rows=bankSnapshot(item.customerId);
 if(rows===null){panel.textContent='Bank balance not synced. Press Refresh Bank Balance.';addBankRefreshButton(panel,item.customerId,showWallet);return;}
 {
   panel.replaceChildren();
   addBankRefreshButton(panel,item.customerId,showWallet);
   const valid=(Array.isArray(rows)?rows:[]).filter(x=>['USD','KHR'].includes(String(x.currency||'').toUpperCase())&&Number(x.remaining_amount)>0);
   if(!valid.length){const msg=document.createElement('div');msg.textContent='No available registered bank balance for this customer. Refresh to check the live wallet.';panel.append(msg);return;}
   const heading=document.createElement('strong');heading.textContent='Available Registered Bank Balance (optional)';panel.append(heading);
   const hint=document.createElement('div');hint.textContent='Use a listed balance only when it belongs to this collection. Admin can enter a new Transaction ID manually; staff must ask Admin to register a different transfer.';hint.style.cssText='font-size:12px;color:#61768c;margin-top:5px';panel.append(hint);
   valid.forEach(x=>{
     const line=document.createElement('div');line.style.margin='8px 0';
     const btn=document.createElement('button');btn.type='button';btn.textContent='Use '+x.transaction_id+' — remaining '+x.remaining_amount+' '+x.currency;
     if(String(x.currency).toUpperCase()!==String(item.currency).toUpperCase())btn.textContent+=' · Convert to '+item.currency;
     btn.onclick=()=>selectSingleWallet(panel,x,item);
     line.append(btn);appendRegisteredBankDetails(line,x);panel.append(line);
   });
 }
}
function currentBatchWalletRows(){
 return typeof selectedPaymentRows==='function'?selectedPaymentRows():[];
}
function batchWalletKey(rows){return rows.map(r=>String(r.invoiceId)).sort().join('|');}
function batchWalletTotal(rows){
 const scale=String(rows[0]?.currency||'USD').toUpperCase()==='KHR'?1:100;
 return Math.round(rows.reduce((sum,r)=>sum+Number(r.outstanding||0),0)*scale)/scale;
}
function clearBatchWalletSelection(){
 selectedBatch=null;
 document.getElementById('bbARBatchWalletFx')?.remove();
}
function batchWalletQuote(){
 if(!selectedBatch)return null;
 const rate=document.getElementById('bbARBatchWalletRate')?.value??selectedBatch.rate;
 return walletQuote(selectedBatch.row,selectedBatch.invoiceCurrency,Math.round(Number(rate)*1e6)/1e6,batchWalletTotal(currentBatchWalletRows()));
}
function renderBatchWalletQuote(){
 const out=document.getElementById('bbARBatchWalletQuote'),q=batchWalletQuote();
 if(!out||!q)return;
 if(!q.rateValid){out.textContent='Enter the actual payment exchange rate (1 USD = KHR).';out.style.color='#b42318';return;}
 const total=batchWalletTotal(currentBatchWalletRows());
 out.textContent='Selected outstanding: '+walletMoney(total,q.inv)+' · Available equivalent: '+walletMoney(q.max,q.inv)+' · Wallet debit: '+walletMoney(q.debit,q.bank)+' · Remaining before rounding: '+walletMoney(Math.max(0,q.remaining-q.debit),q.bank)+(q.valid&&q.roundingCandidate>0?' · Small balance: closes to zero on save if eligible (shared receipt safeguards apply).':'')+(q.valid?'':' · Insufficient balance: reduce the selected invoices, or choose a different receipt.');
 out.style.color=q.valid?'#146c43':'#b42318';
}
function selectBatchWallet(panel,row,selected,currency){
 clearBatchWalletSelection();
 selectedBatch={transactionId:String(row.transaction_id),rate:Number(row.approved_exchange_rate||1),customerId:String(selected[0].customerId),invoiceCurrency:currency,key:batchWalletKey(selected),row};
 const feedback=applyRegisteredBankDetails(row,'batchTransactionId','batchBank','batchDate');
 appendBankSelectionNote(panel,feedback);
 const box=document.createElement('div');box.id='bbARBatchWalletFx';
 box.style.cssText='padding:10px;margin:8px 0;border:1px solid #b5c7dc;border-radius:8px;background:#f4f8fc';
 const q=walletQuote(row,currency,selectedBatch.rate,batchWalletTotal(selected));
 if(q.cross){
  const label=document.createElement('label');label.htmlFor='bbARBatchWalletRate';label.textContent='Payment Exchange Rate · 1 USD = KHR';
  const input=document.createElement('input');input.id='bbARBatchWalletRate';input.type='number';input.min='1.000001';input.step='any';input.inputMode='decimal';input.placeholder='Enter actual payment rate';
  if(q.approved>1){input.value=String(q.approved);input.readOnly=true;label.textContent+=' (approved rate)';}
  input.addEventListener('input',renderBatchWalletQuote);
  box.append(label,input);
 }
 const out=document.createElement('div');out.id='bbARBatchWalletQuote';out.style.cssText='margin-top:6px;font-size:12px;font-weight:700;overflow-wrap:anywhere';box.append(out);
 panel.append(box);renderBatchWalletQuote();
}
function showBatchWallet(){
 protectTransactionIdFields();
 const bank=document.getElementById('batchBankFields');if(!bank)return;
 let box=document.getElementById('bbWalletBatch');
 if(!box){box=document.createElement('div');box.id='bbWalletBatch';bank.append(box);}
 if(selectedBatch){
  const tx=document.getElementById('batchTransactionId');
  // A refreshed wallet must be explicitly selected again, never submit a stale quote.
  if(tx&&String(tx.value).trim()===selectedBatch.transactionId)tx.value='';
 }
 clearBatchWalletSelection();box.replaceChildren();
 if(document.getElementById('batchMethod')?.value!=='Bank')return;
 const selected=currentBatchWalletRows();
 const ids=[...new Set(selected.map(r=>String(r.customerId||'')))];
 if(ids.length!==1||!ids[0]){box.textContent='Registered balances require invoices from one customer.';return;}
 const currency=String(selected[0]?.currency||'USD').toUpperCase();
 const rows=bankSnapshot(ids[0]);
 if(rows===null){box.textContent='Bank balance not synced. Press Refresh Bank Balance.';addBankRefreshButton(box,ids[0],showBatchWallet);return;}
 addBankRefreshButton(box,ids[0],showBatchWallet);
 const valid=(Array.isArray(rows)?rows:[]).filter(x=>['USD','KHR'].includes(String(x.currency||'').toUpperCase())&&Number(x.remaining_amount)>0);
 if(!valid.length){const msg=document.createElement('div');msg.textContent='No available registered bank balance for these invoices. Refresh to check the live wallet.';box.append(msg);return;}
 const title=document.createElement('strong');title.textContent='Available Registered Bank Balance (optional)';box.append(title);
 const hint=document.createElement('div');hint.textContent='Select the registered receipt for these invoices. The whole selected total must be covered. Only Admin can enter a new Transaction ID.';hint.style.cssText='font-size:12px;color:#61768c;margin-top:5px';box.append(hint);
 valid.forEach(x=>{
  const row=document.createElement('div');row.style.margin='8px 0';
  const button=document.createElement('button');button.type='button';button.textContent='Use '+x.transaction_id+' — remaining '+x.remaining_amount+' '+x.currency;
  if(String(x.currency).toUpperCase()!==currency)button.textContent+=' · Convert to '+currency;
  button.onclick=()=>selectBatchWallet(box,x,selected,currency);
  row.append(button);appendRegisteredBankDetails(row,x);box.append(row);
 });
}
function install(){
 protectTransactionIdFields();
 const original=window.openPayment;
 if(typeof original==='function')window.openPayment=async function(...args){const r=await original.apply(this,args);showWallet();return r;};
 document.getElementById('payMethod')?.addEventListener('change',showWallet);
 document.getElementById('payAmount')?.addEventListener('input',renderSingleQuote);
 document.getElementById('transactionId')?.addEventListener('input',()=>{if(selectedSingle&&String(document.getElementById('transactionId').value).trim()!==selectedSingle.transactionId){selectedSingle=null;document.getElementById('bbARWalletFx')?.remove();}});
 document.getElementById('singleFullAmountRow')?.addEventListener('click',()=>setTimeout(renderSingleQuote,0));
 const originalApi=window.apiPost;
 if(typeof originalApi==='function')window.apiPost=async function(params){
  if(params?.action==='arPayment'&&selectedSingle&&params.paymentData){
   const d=JSON.parse(params.paymentData);
   if(d.paymentMethod==='Bank'&&String(d.transactionId)===selectedSingle.transactionId){
    if(String(d.customerId)!==selectedSingle.customerId||String(d.invoiceId)!==selectedSingle.invoiceId)throw Error('Select the registered receipt again for this invoice.');
    const rate=document.getElementById('bbARWalletRate')?.value??selectedSingle.rate;
    const quote=walletQuote(selectedSingle.row,selectedSingle.invoiceCurrency,rate,d.amount);
    if(!quote.rateValid)throw Error('Enter a valid payment exchange rate before saving.');
    if(!quote.valid)throw Error('Amount to clear exceeds the wallet equivalent or has invalid currency precision.');
    d.exchangeRate=Number(rate);params={...params,paymentData:JSON.stringify(d)};
   }
  }
  if(params?.action==='arBatchPayment'&&params.paymentData){
   const d=JSON.parse(params.paymentData);
   if(d.paymentMethod==='Bank'&&selectedBatch){
    if(String(d.transactionId)!==selectedBatch.transactionId)throw Error('Select the registered receipt again.');
    const current=currentBatchWalletRows();
    if(String(d.customerId)!==selectedBatch.customerId||batchWalletKey(current)!==selectedBatch.key||!Array.isArray(d.invoiceIds)||d.invoiceIds.map(String).sort().join('|')!==selectedBatch.key)throw Error('Invoice selection changed. Reopen Batch Payment and select the receipt again.');
    const rate=document.getElementById('bbARBatchWalletRate')?.value??selectedBatch.rate;
    const actualRate=Math.round(Number(rate)*1e6)/1e6;
    const quote=walletQuote(selectedBatch.row,selectedBatch.invoiceCurrency,actualRate,batchWalletTotal(current));
    if(!quote.rateValid)throw Error('Enter the actual Payment Exchange Rate before saving.');
    if(!quote.valid)throw Error('Registered bank balance is insufficient for the full selected batch. Choose fewer invoices or another receipt.');
    d.exchangeRate=actualRate;params={...params,paymentData:JSON.stringify(d)};
   }
  }
  const receiving=['arPayment','arBatchPayment'].includes(params?.action);
  const data=receiving&&params.paymentData?(()=>{try{return JSON.parse(params.paymentData);}catch(_){return null;}})():null;
  const batchCustomer=params?.action==='arBatchPayment'&&typeof selectedPaymentRows==='function'
   ?(()=>{const ids=[...new Set(selectedPaymentRows().map(row=>String(row.customerId||'')))];return ids.length===1?ids[0]:'';})():'';
  const result=await originalApi.call(this,params);
  const customerId=String(data?.customerId||batchCustomer||'');
  if(receiving&&data?.paymentMethod==='Bank'&&data.transactionId&&customerId&&result?.success===true){
   // Hide the outdated balance immediately, then recover any remaining funds
   // from the authoritative ledger without blocking a completed payment.
   removeUsedBankCache(customerId,data.transactionId);
   void refreshCustomerBankCache(customerId).catch(error=>{
    console.warn('A/R remaining bank balance refresh:',error);
   });
  }
  return result;
 };
 const oldBatch=window.openBatchPayment;
 if(typeof oldBatch==='function')window.openBatchPayment=function(...args){const result=oldBatch.apply(this,args);showBatchWallet();return result;};
 document.getElementById('batchMethod')?.addEventListener('change',showBatchWallet);
 document.getElementById('batchTransactionId')?.addEventListener('input',()=>{if(selectedBatch&&String(document.getElementById('batchTransactionId').value).trim()!==selectedBatch.transactionId)clearBatchWalletSelection();});
 const oldReview=window.openRequestReview;
 if(typeof oldReview==='function')window.openRequestReview=async function(...args){
  protectTransactionIdFields();
  const response=await oldReview.apply(this,args);
  protectTransactionIdFields();
  return response;
 };
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install);else install();
})();