const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const src=read('legacy-google-v3.html'),your=read('your-receivable.html'),mobile=read('your-receivable-mobile.html'),rev='20261224-customer-filter1';
const pages=['legacy-google-v3.html','index.html','your-receivable.html','all-receivable-engine-mobile.html','all-receivable-mobile.html','your-receivable-mobile.html','your-receivable-mobile-cards-v1.html','receivable-notification-focus-v1.js'];
for(const p of pages)assert.doesNotMatch(read(p),/searchBox|bbInvoiceSuggestions|syncCustomerFromExactInvoice|Search invoice no\.|Type or choose invoice no\./,p);
for(const p of ['index.html','your-receivable.html','all-receivable-engine-mobile.html']){
 const html=read(p);assert(html.includes('legacy-google-v3.html?v='+rev));assert(html.includes('ar-sync-bank-all-customers-v1.js?v='+rev));
}
for(const p of ['all-receivable-mobile.html','your-receivable-mobile.html','your-receivable-mobile-cards-v1.html','sw.js'])assert(read(p).includes(rev),p);
assert(src.includes('id="customerFilter"')&&src.includes('id="locationFilter"')&&src.includes('id="currencyFilter"')&&src.includes('id="statusFilter"'));
assert(src.includes('<th>Invoice No</th>')&&src.includes('esc(r.invoiceNo)'));
assert(mobile.includes('.bb-ar-customer-combo{grid-column:1/-1!important;'));
assert(mobile.includes('width:100%!important;max-width:100%!important;margin:7px 0 0!important;'));
assert(!mobile.includes('margin-left:calc(-100%'));
assert(read('all-receivable-mobile.html').includes('all-receivable-engine-mobile.html?embed=1&view=all&mobileSkin=1&v='+rev));
const fnPrefix='function renderRows(){';
const renderFilters=[...src.matchAll(/function renderRows\(\)\{([\s\S]*?)\n  const totals=/g)].map(m=>m[1]);
assert.equal(renderFilters.length,2,'both shared render paths must be checked');
const common=src.slice(src.indexOf('function normSearch('),src.indexOf('function receivableDateParts('));
const date=src.slice(src.indexOf('function receivableDateParts('),src.indexOf('function formatReceivableInvoiceDate('));
const range=src.slice(src.indexOf('function arCalendarDate('),src.indexOf('function clearARRangeFilters('));
const fields={customerFilter:{value:''},locationFilter:{value:''},currencyFilter:{value:''},statusFilter:{value:''},arFromDateFilter:{value:''},arToDateFilter:{value:''},arMinAmountFilter:{value:''},arMaxAmountFilter:{value:''},arDateFieldFilter:{value:'invoiceDate'},arRangeExplain:{style:{}}};
const $=id=>{assert(Object.hasOwn(fields,id),'Unexpected filter input: '+id);return fields[id];};
const rows=[
 {invoiceNo:'INV-101',customer:'Cafe A',locationCode:'PP-01',currency:'USD',arStatus:'Outstanding',invoiceDate:'2026-12-01',dueDate:'2026-12-20',outstanding:12},
 {invoiceNo:'INV-102',customer:'Cafe A',locationCode:'PP-01',currency:'USD',arStatus:'Overdue',invoiceDate:'2026-12-03',dueDate:'2026-12-22',outstanding:25},
 {invoiceNo:'INV-103',customer:'Cafe B',locationCode:'SR-01',currency:'KHR',arStatus:'Overdue',invoiceDate:'2026-12-05',dueDate:'2026-12-24',outstanding:30000}
];
for(const prefix of renderFilters){
 const filter=new Function('rows','$','sortReceivablesOldestFirst',common+'\n'+date+'\n'+range+'\nlet visibleRows;'+prefix+'\nreturn visibleRows.map(r=>r.invoiceNo);');
 const run=values=>{for(const k of Object.keys(fields))if('value' in fields[k])fields[k].value=k==='arDateFieldFilter'?'invoiceDate':'';for(const[k,v]of Object.entries(values||{}))fields[k].value=v;return filter(rows,$,x=>x)};
 assert.deepEqual(run(),['INV-101','INV-102','INV-103']);
 assert.deepEqual(run({customerFilter:'cafe a'}),['INV-101','INV-102']);
 assert.deepEqual(run({locationFilter:'SR-01',currencyFilter:'KHR',statusFilter:'Overdue'}),['INV-103']);
 assert.deepEqual(run({customerFilter:'Cafe A',arFromDateFilter:'2026-12-02',arMaxAmountFilter:'25'}),['INV-102']);
 assert.deepEqual(run({arDateFieldFilter:'dueDate',arToDateFilter:'2026-12-20'}),['INV-101']);
 assert.deepEqual(run({arMinAmountFilter:'20',arMaxAmountFilter:'30'}),['INV-102']);
 assert.deepEqual(run({arFromDateFilter:'2026-12-31',arToDateFilter:'2026-12-01'}),[]);
}
const customerPatch=your.slice(your.indexOf('function refreshARFilterSuggestions(){'),your.indexOf('function filterChanged(){',your.indexOf('function refreshARFilterSuggestions(){')));
const options=[],list={replaceChildren(){options.length=0},appendChild(o){options.push(o)}};
new Function('rows','$','document',customerPatch+'\nrefreshARFilterSuggestions();')(rows,id=>{assert.equal(id,'bbCustomerSuggestions');return list},{createElement:()=>({})});
assert.deepEqual(options.map(x=>[x.value,x.label]),[['Cafe A','2 open invoices'],['Cafe B','1 open invoice']]);
const countSource=mobile.slice(mobile.indexOf('function activeFilterCount(doc){'),mobile.indexOf('function buildFilterUI(doc,win){'));
const count=new Function(countSource+'\nreturn activeFilterCount;')();
const doc={getElementById:id=>({value:id==='locationFilter'?'PP-01':id==='arDateFieldFilter'?'dueDate':''}),defaultView:{BBARCustomerExcelV1:{isFiltered:()=>true}}};
assert.equal(count(doc),3);
console.log('PASS All/Your Receivable desktop and mobile entrypoints, both list filters, customer suggestions, location/currency/status, date/amount, mobile drawer and count without invoice search');
