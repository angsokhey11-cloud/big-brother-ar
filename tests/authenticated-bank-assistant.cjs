// Actual authenticated acceptance test. Never use production credentials.
const {chromium}=require('playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const URL='https://qdhdereppmhtjmeatsxz.supabase.co';
const KEY=process.env.BB_TEST_PUBLISHABLE_KEY;
const fixture='TEST-E2E-CUS';
const credentials=['ADMIN','STAFF'].map(role=>({role,email:process.env['BB_TEST_'+role+'_EMAIL'],password:process.env['BB_TEST_'+role+'_PASSWORD']}));
if(!KEY||!KEY.startsWith('sb_publishable_')||credentials.some(c=>!c.email||!c.password))throw Error('Configure isolated test credentials through environment secrets, never in repository files.');
const raw=fs.readFileSync('supabase-ar-adapter.js','utf8');
const adapter=raw.replace(/const URL='[^']+';/,"const URL='"+URL+"';").replace(/const KEY='[^']+';/,"const KEY="+JSON.stringify(KEY)+";");
if(!adapter.includes(URL)||adapter.includes('https://sjfhlaclgmkwwofzstok.supabase.co'))throw Error('Refusing non-test database adapter.');
async function main(){
 const browser=await chromium.launch({headless:true});
 const pages=[];
 try{
  for(const c of credentials){
   const r=await fetch(URL+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:KEY,'Content-Type':'application/json'},body:JSON.stringify({email:c.email,password:c.password})});
   if(!r.ok)throw Error(c.role+' test authentication failed: HTTP '+r.status);
   const session=await r.json();
   if(!session.access_token)throw Error(c.role+' session absent');
   const page=await browser.newPage({viewport:c.role==='ADMIN'?{width:1280,height:900}:{width:390,height:844}});
   pages.push(page);page.on('dialog',d=>d.accept());
   await page.route('**/*',route=>{
    const u=route.request().url();
    if(u==='https://test.invalid/')return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body><div id="bbARBankSyncControls"></div></body></html>'});
    if(u.startsWith(URL+'/'))return route.continue();
    return route.abort();
   });
   await page.goto('https://test.invalid/');
   await page.evaluate(s=>localStorage.setItem('BB_SUPABASE_DEV_SESSION_V1',JSON.stringify(s)),session);
   await page.addScriptTag({content:adapter});
   await page.addScriptTag({path:'ar-bank-assistant-v1.js'});
   await page.locator('#bbARBankAssistantBtn').click();
   await page.getByRole('button',{name:/Browser Acceptance Fixture/}).waitFor();
   const data=await page.evaluate(()=>window.BBARAdapter.rpc('bb_ar_bank_assistant_list_v1'));
   assert.equal(data.success,true);
   assert.equal(data.canRefund,c.role==='ADMIN');
   assert.equal(data.canSubmit,true);
   assert.equal(data.balances.filter(x=>x.customerId==='TEST-E2E-CUS').reduce((n,x)=>n+Number(x.remainingAmount),0),10,'Fresh acceptance fixture required; do not retry an already-cleared fixture.');
   await page.getByRole('button',{name:/Browser Acceptance Fixture/}).click();
   console.log(c.role+' authenticated Bank Assistant ledger: PASS');
  }
  const [admin,staff]=pages;
  await admin.getByRole('button',{name:'Consolidate Balance',exact:true}).click();
  await admin.getByRole('button',{name:'Save Consolidation'}).click();
  await admin.waitForFunction(()=>document.querySelectorAll('.bbba-overlay').length===1);
  const groups=await admin.evaluate(()=>window.BBARAdapter.rpc('bb_customer_balance_group_list_v1',{p_customer_id:'TEST-E2E-CUS'}));
  const g=groups.find(x=>x.currency==='USD');assert.equal(Number(g.remainingAmount),10);
  assert.deepEqual(g.sources.map(x=>x.transactionId).sort(),['TEST-E2E-TX1','TEST-E2E-TX2']);
  // Refresh staff ledger after Admin consolidation.
  await staff.getByRole('button',{name:'↻ Refresh',exact:true}).click();
  await staff.getByText('Consolidated: '+g.groupId,{exact:true}).first().waitFor();
  assert.equal(await staff.getByRole('button',{name:'Refund Balance',exact:true}).count(),0);
  await staff.getByRole('button',{name:'Consolidate Balance',exact:true}).click();
  await staff.getByRole('button',{name:'Use for A/R Payment',exact:true}).click();
  const panel=staff.locator('.bbba-overlay').last();
  assert.equal(await panel.locator('input[type=number]').first().inputValue(),'10');
  // Capture only the request ID from the actual successful RPC; never log auth payloads.
  const reply=staff.waitForResponse(r=>r.url()===URL+'/rest/v1/rpc/bb_ar_consolidated_submit_v1'&&r.ok());
  await panel.getByRole('button',{name:'Submit to Pending Payment Review'}).click();
  const submitted=await (await reply).json();
  assert.equal(submitted.success,true);assert.equal(Number(submitted.totalAmount),10);
  const request=await admin.evaluate(id=>window.BBARAdapter.rpc('bb_ar_request_detail',{p_request_id:id}),submitted.requestId);
  const clear={requestId:submitted.requestId,paymentMethod:'Bank',bankPayment:submitted.sources[0].bankName,transactionId:submitted.sources[0].transactionId};
  const unauthorized=await staff.evaluate(async p=>{try{await window.BBARAdapter.rpc('bb_ar_clear_request',{p_payload:p});return false}catch(e){return e.httpStatus===400||e.httpStatus===403}},clear);
  assert.equal(unauthorized,true);
  const approved=await admin.evaluate(p=>window.BBARAdapter.rpc('bb_ar_clear_request',{p_payload:p}),clear);
  assert.equal(approved.success,true);assert.equal(approved.paymentIds.length,2);
  const after=await admin.evaluate(()=>window.BBARAdapter.rpc('bb_customer_balance_group_list_v1',{p_customer_id:'TEST-E2E-CUS'}));
  assert.equal(Number(after.find(x=>x.groupId===g.groupId).remainingAmount),0);
  console.log('Authenticated consolidated A/R request, staff restriction and atomic Admin approval: PASS');
 }finally{
  for(const page of pages){try{await page.evaluate(()=>window.BBARAdapter?.signOut())}catch(_){}}
  await browser.close();
 }
}
main().catch(e=>{console.error('Acceptance failed:',e.message);process.exitCode=1;});
