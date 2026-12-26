from pathlib import Path
import json, shutil
def script(filename, marker):
 lines=Path(filename).read_text().splitlines()
 line=next(l for l in lines if marker in l)
 return json.JSONDecoder().raw_decode(line[line.index('"(()=>'):] if '"(()=>' in line else line[line.index('"(async()=>'):])[0]
from playwright.sync_api import sync_playwright
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=shutil.which('google-chrome'),args=['--no-sandbox'])
 for width in [360,1280]:
  p=b.new_page(viewport={'width':width,'height':750})
  p.set_default_timeout(2500)
  errors=[]
  p.on('pageerror',lambda e:errors.append(str(e)))
  p.set_content("""<button id="customerExcelExportBtn"></button><select id="customerLocationFilter"></select><select id="dLocation"></select><select id="aLocation"></select><div id="customerDetailCard"><div class="section"></div><div class="section"></div></div><table><thead></thead><tbody id="customerTableBody"></tbody></table>""")
  p.evaluate("""()=>{window.$=id=>document.getElementById(id);window.state={customers:[1,2].map(n=>({name:'Makara',customerId:String(n),locationCode:'KP',active:true})),locations:[{locationCode:'KP',locationName:'Kampot'}]};window.renderCustomerTable=()=>{};window.bool=Boolean;window.filteredCustomers=()=>state.customers;window.bbSmartRows=a=>a;window.BBCustomersAdapter={rpc:async(f,{p})=>p.op==='save'?(window.chosen=p,{gid:'G'}):{groups:[],balances:[]}}}""")
  p.add_script_tag(content=script('customers-editor/index.html','bb_wallet_admin'))
  p.get_by_text("Customer Groups").click()
  p.get_by_placeholder("Group name").fill("Outlets")
  for i in [0,1]:p.get_by_role('checkbox').nth(i).check()
  p.locator('.go').click()
  assert p.evaluate('chosen.members')==['1','2']
  p.set_content('<div class="filters"></div>')
  p.evaluate("""()=>{window.BBARAdapter={rpc:async(f,{p})=>p.op==='list'?{wallets:[{tid:'T1',members:['1'],kind:'Individual',name:'Test',day:'2026-10-06',balance:20000,cur:'KHR',fx:1}],invoices:[{name:'Test',id:'I1',cid:'1',num:'INV-123',day:'2026-10-05',cur:'USD',balance:5}]}:(window.posted=p,{count:1})};window.loadAR=()=>{};window.confirm=()=>true;window.crypto.randomUUID=()=>String(Math.random())}""")
  p.add_script_tag(content=script('index.html','bb_smart_ar'))
  p.get_by_text('Smart A/R Clearing').click()
  p.get_by_role('checkbox').first.check()
  p.get_by_role('spinbutton').fill('4000')
  p.get_by_text('Find matches').click()
  p.get_by_text('Approve & clear').click()
  assert p.evaluate('posted.lines[0].amount')==5
  assert not errors,errors
  print('PASS',width)
 b.close()
