const assert=require('node:assert/strict'),fs=require('fs');
const match=new Function(JSON.parse(fs.readFileSync(__dirname+'/../index.html','utf8').split('\n').find(l=>l.includes('bb_smart_ar')).split("ipt>'+ ")[1].split(" +'</scr'")[0]).split('// Amounts on')[1].split('async function openSmart')[0].replace(/^.*?\n/,'')+';return match')();
const invoices=[25,30,40,25].map((balance,n)=>({num:n+1,day:'2026-10-0'+(2*n+1),cid:'a',balance,cur:'USD'}));
function test(amounts,day='2026-10-07',iv=invoices){return match(amounts.map((balance,n)=>({tid:n+1,balance,day,members:['a'],cur:'USD'})),iv,4000).lines.map(x=>[x.wallet.tid,x.invoice.num,x.amount])}
assert.deepEqual(test([95],'2026-10-06'),[[1,1,25],[1,2,30],[1,3,40]]);
assert.deepEqual(test([25,55]),[[1,1,25],[2,2,30],[2,4,25]]);
assert.deepEqual(test([25,70]),[[1,1,25],[2,2,30],[2,3,40]]);
assert.deepEqual(test([25,55],'2026-10-06'),[[1,1,25],[2,2,30],[2,3,25]]);
assert.deepEqual(test([10,15]),[[1,1,10],[2,1,15]]);
assert.equal(test([120],'2026-10-07',invoices.map(i=>({...i,cid:'b'}))).length,0);
assert.deepEqual(test([55,25,40]).length,4);
assert.equal(match([{tid:1,cur:'KHR',balance:380000,members:['a'],day:'2026-10-06'}],invoices,4000).lines.length,3);
console.log('PASS')
