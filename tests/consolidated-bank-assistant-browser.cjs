const {chromium}=require('playwright');
const assert=require('node:assert/strict');
async function main(){
 const browser=await chromium.launch({headless:true});
 try{
  for(const admin of [true,false]){
   const page=await browser.newPage({viewport:admin?{width:1280,height:900}:{width:390,height:844}});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
   await page.route('**/*',route=>route.request().url()==='https://test.invalid/'?route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body><div id="bbARBankSyncControls"></div></body></html>'}):route.abort());
   await page.goto('https://test.invalid/');
   await page.evaluate(admin=>{
    const group={groupId:'CBG-TEST',currency:'USD',invoiceCurrency:'USD',exchangeRate:1,remainingAmount:18,sources:[{transactionId:'TX1',remainingAmount:13},{transactionId:'TX2',remainingAmount:5}]};
    const base={customerId:'C1',customer:'Test Cafe',locationCode:'TEST-01',currency:'USD',invoiceCurrency:'USD',bankName:'ABA',usedAmount:0,exchangeRate:1};
    const rows=[{...base,transactionId:'TX1',receivedDate:'2026-12-18',remainingAmount:13,equivalentRemaining:13},{...base,transactionId:'TX2',receivedDate:'2026-12-19',remainingAmount:5,equivalentRemaining:5}];
    const invoices=[{customerId:'C1',currency:'USD',invoiceId:'I1',invoiceNo:'INV-1',invoiceDate:'2026-12-18',outstanding:10},{customerId:'C1',currency:'USD',invoiceId:'I2',invoiceNo:'INV-2',invoiceDate:'2026-12-19',outstanding:8},{customerId:'OTHER',currency:'USD',invoiceId:'OTHER',invoiceNo:'INV-OTHER',outstanding:18}];
    window.calls=[];window.saved=!admin;window.failRefund=true;window.corrected=false;window.refundDate='2026-12-18';
    window.BBARAdapter={ensureSession:async()=>({user:{id:'synthetic-user'}}),rpc:async(name,args={})=>{
      window.calls.push({name,args});
      if(name==='bb_ar_bank_assistant_list_v1')return {success:true,balances:rows.map(x=>({...x,consolidationId:window.saved?group.groupId:''})),invoices,canSubmit:true,canApprove:admin,canRefund:admin,canConsolidate:admin};
      if(name==='bb_customer_balance_group_list_v1')return window.saved?[group]:[];
      if(name==='bb_customer_balance_group_save_v1'){window.saved=true;return {success:true,groupId:group.groupId,currency:'USD',remainingAmount:18};}
      if(name==='bb_ar_consolidated_submit_v1')return {success:true,requestId:'ARR-TEST',sources:group.sources};
      if(name==='bb_customer_balance_refund_context_v1')return {salesmanStaffId:'TEST-SALE',salesmanName:'Test Salesman',locationCode:'TEST-01'};
      if(name==='bb_customer_balance_refund_save_v1'){if(window.failRefund){window.failRefund=false;throw Error('Synthetic lost response');}return {success:true,refundId:'CBR-TEST'};}
      if(name==='bb_customer_balance_refund_history_v1')return [{refundId:'CBR-HISTORY',customer:'Test Cafe',locationCode:'TEST-01',date:window.refundDate,earliestDate:'2026-12-17',canEditDate:!window.corrected,dateEdits:window.refundDate==='2026-12-19'?[{oldDate:'2026-12-18',newDate:'2026-12-19',editedBy:'Admin',editedAt:'2026-12-19',reason:'Fix recorded date'}]:[],amount:12,currency:'USD',status:window.corrected?'REVERSED':'AVAILABLE',reason:'Original refund',canReverse:!window.corrected,sources:[{transactionId:'TX1',amount:12}],reversalReason:window.corrected?'Recovered cash':''},{refundId:'CBR-SETTLED',customer:'Test Cafe',locationCode:'TEST-01',amount:5,currency:'USD',status:'USED',closeId:'DCC-TEST',canReverse:false}];
      if(name==='bb_customer_balance_refund_edit_date_v1'){window.refundDate=args.p_payload.refundDate;return {success:true,refundDate:window.refundDate};}
      if(name==='bb_customer_balance_refund_reverse_v1'){window.corrected=true;return {success:true,status:'REVERSED',refundId:'CBR-HISTORY'};}
      throw Error('Unexpected RPC: '+name);
    }};
   },admin);
   await page.addScriptTag({path:'ar-bank-assistant-v1.js'});
   await page.locator('#bbARBankAssistantBtn').click();
   await page.getByRole('button',{name:/Test Cafe/}).click();
   if(admin){
    await page.getByRole('button',{name:'Consolidate Balance',exact:true}).click();
    const panel=page.locator('.bbba-overlay').last();
    await panel.getByRole('button',{name:'Save Consolidation'}).click();
    await page.waitForFunction(()=>window.saved&&document.querySelectorAll('.bbba-overlay').length===1);
    const saved=await page.evaluate(()=>window.calls.find(x=>x.name==='bb_customer_balance_group_save_v1').args);
    assert.deepEqual(saved.p_transaction_ids,['TX1','TX2']);
   }else{
    assert.equal(await page.getByRole('button',{name:'Refund Balance',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Refund History',exact:true}).count(),0);
   }
   const groupRow=page.locator('tr[data-consolidation-id="CBG-TEST"]');
   await groupRow.waitFor();
   assert.equal(await groupRow.locator('.bbba-group-total').textContent(),'$18.00');
   assert.equal(await page.locator('.bbba-transactions tbody tr').count(),1);
   await groupRow.getByRole('button',{name:'View sources (2)'}).click();
   assert.equal(await page.locator('.bbba-source-row').count(),3);
   await page.getByRole('button',{name:'Hide sources',exact:true}).click();
   assert.equal(await page.locator('.bbba-source-row').count(),0);
   await groupRow.getByRole('button',{name:'Select consolidated balance'}).click();
   let panel=page.locator('.bbba-overlay').last();
   assert.equal(await panel.locator('input[type=checkbox]:checked').count(),2);
   assert.deepEqual(await panel.locator('input[type=number]').evaluateAll(xs=>xs.map(x=>x.value)),['10','8']);
   await panel.locator('input[type=number]').first().fill('11');
   assert.equal(await panel.getByRole('button',{name:'Submit to Pending Payment Review'}).isDisabled(),true);
   await panel.locator('input[type=number]').first().fill('10');
   await panel.getByRole('button',{name:'Submit to Pending Payment Review'}).click();
   await page.waitForFunction(()=>document.querySelectorAll('.bbba-overlay').length===1);
   const submitted=await page.evaluate(()=>window.calls.find(x=>x.name==='bb_ar_consolidated_submit_v1').args.p_payload);
   assert.equal(submitted.groupId,'CBG-TEST');assert.deepEqual(submitted.allocations,[{invoiceId:'I1',amount:'10'},{invoiceId:'I2',amount:'8'}]);
   if(admin){
    await page.getByRole('button',{name:'Refund Balance',exact:true}).click();
    panel=page.locator('.bbba-overlay').last();
    const register=panel.getByRole('button',{name:'Register confirmed refund'});
    await panel.getByLabel('Refund amount').fill('7');
    await panel.getByPlaceholder('Refund reason (required)').fill('Synthetic test refund');
    await register.click();
    assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.name==='bb_customer_balance_refund_save_v1').length),0);
    await panel.getByLabel(/I confirm the salesman/).check();
    await register.click();
    await panel.getByRole('button',{name:'Retry unresolved refund'}).waitFor({state:'visible'});
    await panel.getByRole('button',{name:'Retry unresolved refund'}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.bbba-overlay').length===1);
    const attempts=await page.evaluate(()=>window.calls.filter(x=>x.name==='bb_customer_balance_refund_save_v1').map(x=>x.args.p_payload));
    assert.equal(attempts.length,2);assert.deepEqual(attempts[0],attempts[1]);assert.equal(attempts[0].amount,7);
    assert.equal(await page.evaluate(()=>sessionStorage.length),0);
    await page.getByRole('button',{name:'Refund History',exact:true}).click();
    panel=page.locator('.bbba-overlay').last();
    await panel.getByRole('button',{name:'Edit Refund Date',exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'Edit Refund Date',exact:true}).count(),1);
    await panel.getByRole('button',{name:'Edit Refund Date',exact:true}).click();
    await panel.getByLabel('New refund date').fill('2026-12-19');
    await panel.getByPlaceholder('Date correction reason (required)').fill('Fix recorded date');
    await panel.getByRole('button',{name:'Save Refund Date'}).click();
    await panel.getByText(/Date edited:.*Fix recorded date/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls.find(x=>x.name==='bb_customer_balance_refund_edit_date_v1').args.p_payload),{refundId:'CBR-HISTORY',refundDate:'2026-12-19',expectedDate:'2026-12-18',reason:'Fix recorded date'});
    assert.equal(await panel.getByRole('button',{name:'Reverse unsettled refund'}).count(),1);
    await panel.getByRole('button',{name:'Reverse unsettled refund'}).click();
    await panel.getByPlaceholder('Correction reason (required)').fill('Recovered cash');
    await panel.getByRole('button',{name:'Confirm full reversal'}).click();
    assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.name==='bb_customer_balance_refund_reverse_v1').length),0);
    await panel.getByLabel(/I confirm no cash left/).check();
    await panel.getByRole('button',{name:'Confirm full reversal'}).click();
    await panel.getByText('CBR-HISTORY · $12.00 · REVERSED',{exact:true}).waitFor();
    assert.equal(await panel.getByRole('button',{name:'Reverse unsettled refund'}).count(),0);
    const correction=await page.evaluate(()=>window.calls.find(x=>x.name==='bb_customer_balance_refund_reverse_v1').args.p_payload);
    assert.deepEqual(correction,{refundId:'CBR-HISTORY',reason:'Recovered cash',cashRestoredConfirmed:true});
   }
   assert.deepEqual(errors,[]);
   console.log((admin?'Admin desktop':'Staff mobile')+' Bank Assistant Chromium workflow: PASS');
   await page.close();
  }
 }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
