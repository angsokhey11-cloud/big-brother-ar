const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../ar-multi-outlet-batch-bank-v1.js'),'utf8');
new vm.Script(src);
const nodes=[],events={},childEvents={},refresh=[];
function node(tag){return {tag,style:{},children:[],listeners:{},setAttribute(){},append(...a){this.children.push(...a)},remove(){this.removed=true},focus(){},addEventListener(k,f){this.listeners[k]=f},contentWindow:{addEventListener(k,f){childEvents[k]=f}}}}
const payment={tag:'original payment',transaction:'unchanged',invoices:['INV-1','INV-2']};
const context={URL,location:{href:'https://app.bigbrother.test/big-brother-ar/index.html',origin:'https://app.bigbrother.test'},document:{getElementById:id=>nodes.find(n=>n.id===id&&!n.removed),createElement:tag=>{const x=node(tag);nodes.push(x);return x},body:node('body')},window:{addEventListener:(k,f)=>events[k]=f,removeEventListener:k=>delete events[k]},cached:{clear(){refresh.push('cache cleared')}},modalOpen:()=>true,render:force=>refresh.push(force),console};
vm.createContext(context);vm.runInContext(src.slice(src.indexOf('function openAllocation('),src.indexOf('function note(')),context);
const btn=context.bankLink('123456','Allocate');assert.equal(btn.tag,'button');btn.onclick();
const frame=nodes.find(x=>x.tag==='iframe');assert.equal(frame.src,'https://app.bigbrother.test/big-brother-admin-work/bank-history.html?transaction=123456');
assert.equal(refresh.length,0);frame.listeners.load();
events.message({origin:'https://evil.example',source:frame.contentWindow,data:{type:'bb:bank-outlets-approved',transactionId:'123456'}});assert.equal(refresh.length,0);
childEvents['bb:bank-outlets-updated']({detail:{transactionId:'OTHER'}});assert.equal(refresh.length,0);
childEvents['bb:bank-outlets-updated']({detail:{transactionId:'123456'}});assert.equal(refresh.join(','),'cache cleared,true');
assert.equal(nodes.find(x=>x.id==='bbOutletBankOverlay').removed,true);assert.equal(payment.transaction,'unchanged');
context.location.origin='https://angsokhey11-cloud.github.io';context.openAllocation('654321');assert.equal(nodes.filter(x=>x.tag==='iframe').at(-1).src,'https://angsokhey11-cloud.github.io/big-brother-admin-work/bank-history.html?transaction=654321');
nodes.filter(x=>x.tag==='button'&&x.textContent==='Close & Refresh').at(-1).onclick();assert.equal(refresh.length,4);
console.log('PASS in-app allocation, exact receipt deep link, approval refresh, wrong event rejection, close refresh');
