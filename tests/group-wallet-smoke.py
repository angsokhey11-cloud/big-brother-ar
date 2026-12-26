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
  p.set_content('<div class="filters"></div>')
  p.evaluate("""()=>{window.BBCustomersAdapter={rpc:async(f,{p}={})=>f==='bb_bank_register_customers'?[{customer_id:'1',customer_name:'Makara'},{customer_id:'2',customer_name:'Makara'}]:p.op==='save'?(window.chosen=p):{groups:[]}};window.BBARAdapter={rpc:async(f,{p})=>!p.tid?[{name:'Test',tid:'T1',remaining:4000,currency:'KHR',received:'2026-12-20',rate:1}]:p.confirm?{payments:[1]}:{lines:[{date:'2026-12-10',invoice:'INV-1',customer:'Makara',amount:1,outstanding:3,currency:'USD'}],remaining:0,currency:'KHR'}};window.loadAR=()=>{};}""")
  p.add_script_tag(content=script('customers-editor/index.html','bb_wallet_admin'))
  p.get_by_text("Customer Groups").click()
  p.get_by_placeholder("Group name").fill("Outlets")
  for i in [0,1]:p.get_by_role('checkbox').nth(i).check()
  p.get_by_text("Save group").click()
  assert p.evaluate('chosen.members')==['1','2']
  p.add_script_tag(content=script('index.html','bb_wallet_fifo'))
  p.get_by_text('Group wallet · FIFO').click()
  p.get_by_role('spinbutton').fill('4000')
  p.get_by_text('Preview FIFO').click()
  assert p.get_by_text('Confirm payment').is_enabled()
  p.get_by_role('spinbutton').fill('4100')
  assert p.get_by_text('Confirm payment').is_disabled()
  p.get_by_text('Preview FIFO').click()
  p.get_by_text('Confirm payment').click()
  p.get_by_text('1 payments recorded').wait_for()
  assert not errors,errors
  print('PASS',width)
 b.close()
