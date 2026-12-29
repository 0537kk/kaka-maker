import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {HttpError} from '../src/crud.js';
import {parseContractVersion,verifyContractVersion} from '../src/contract-version.js';

// Synthetic internal content only; not a legal contract or signature.
const ORG=17,base={
 title:' 示例草稿版本 ',party_a:' 示例主体甲方 ',party_b:' 示例主体乙方 ',start_date:'2028-02-29',end_date:'2028-12-31',
 amount_fen:12345,terms:'  TEST ONLY 草稿测试文本\r\n\t第二行，仅验证内容哈希。\n '
};
const canonical={title:'示例草稿版本',party_a:'示例主体甲方',party_b:'示例主体乙方',start_date:base.start_date,end_date:base.end_date,amount_fen:12345,terms:'  TEST ONLY 草稿测试文本\n\t第二行，仅验证内容哈希。\n '};
const parse=(patch={},orgId=ORG)=>parseContractVersion({...base,...patch},{orgId});
const bad=(code,status)=>e=>{assert.ok(e instanceof HttpError,e?.stack);assert.equal(e.code,code);assert.equal(e.statusCode,status);assert.doesNotMatch(e.message,/TEST ONLY|示例主体|示例草稿/);return true;};
const invalid=bad('invalid_contract_version',400),corrupt=bad('contract_integrity_failed',409);

test('合同版本canonical固定字段顺序、可信org、CRLF规范及其它空白原样，输出不可变且不含传输字段',()=>{
 const input={...base};const parsed=parseContractVersion(input,{orgId:ORG});
 const expected=crypto.createHash('sha256').update(JSON.stringify({org_id:ORG,...canonical}),'utf8').digest('hex');
 assert.deepEqual(parsed,{...canonical,content_hash:expected});
 assert.equal(Object.isFrozen(parsed),true);
 assert.throws(()=>{parsed.terms='篡改';},TypeError);
 input.terms='修改调用方对象';input.party_a='变化';assert.equal(parsed.terms,canonical.terms);assert.equal(parsed.party_a,canonical.party_a);
 assert.equal(parse({terms:canonical.terms}).content_hash,expected);
 assert.equal(parse({title:'示例草稿版本'}).content_hash,expected);
 const reordered=Object.fromEntries(Object.entries(base).reverse());assert.equal(parseContractVersion(reordered,{orgId:ORG}).content_hash,expected);
 const row={...parsed,org_id:ORG,id:7,version_no:2,created_at:'synthetic',shared_at:null};
 assert.equal(verifyContractVersion(row,ORG),true);
});
test('canonical hash必须绑定全部字段与tenant，保留语义或空白变化，null/0区分',()=>{
 const a=parse(),changes=[
  {title:'变化'}, {party_a:'变化'}, {party_b:'变化'}, {start_date:'2028-03-01'}, {end_date:'2029-01-01'},
  {amount_fen:12346},{amount_fen:null},{terms:canonical.terms+' '},{terms:canonical.terms.replace('\t',' ')},
  {terms:canonical.terms+'é'}, {terms:canonical.terms+'e\u0301'}
 ];
 const hashes=[a.content_hash,...changes.map(p=>parse(p).content_hash),parse({},ORG+1).content_hash];
 assert.equal(new Set(hashes).size,hashes.length);
 assert.notEqual(parse({amount_fen:0}).content_hash,parse({amount_fen:null}).content_hash);
 const omitted={...base};delete omitted.amount_fen;
 assert.deepEqual(parseContractVersion(omitted,{orgId:ORG}),parse({amount_fen:null}));
 assert.equal(parse({amount_fen:-0}).amount_fen,0);
 assert.equal(Object.is(parse({amount_fen:-0}).amount_fen,-0),false);
});
test('拒绝客户端自带org_id/hash/revision/schema扩展、未知字段、原型与getter、缺必填字段',()=>{
 for(const input of [null,[],1,'contract',Object.create({title:base.title}),{...base,org_id:ORG},{...base,content_hash:'a'.repeat(64)},{...base,revision:1},{...base,extra:true},{...base,terms:undefined}]){
  assert.throws(()=>parseContractVersion(input,{orgId:ORG}),invalid);
 }
 const getter={...base};let accessed=false;Object.defineProperty(getter,'title',{enumerable:true,get(){accessed=true;return '不应调用';}});
 assert.throws(()=>parseContractVersion(getter,{orgId:ORG}),invalid);assert.equal(accessed,false);
 const symbol={...base,[Symbol('extra')]:true};assert.throws(()=>parseContractVersion(symbol,{orgId:ORG}),invalid);
 const missing={...base};delete missing.party_b;assert.throws(()=>parseContractVersion(missing,{orgId:ORG}),invalid);
 for(const orgId of [undefined,null,'17',0,-1,1.1,Number.MAX_SAFE_INTEGER+1,true])assert.throws(()=>parseContractVersion(base,{orgId}),invalid);
});
test('合同真实日历YYYY-MM-DD与起止顺序、精确可选整数分校验',()=>{
 for(const start_date of ['2026-2-01','2026-02-30','2027-02-29','1900-02-29','2026-13-01','2026-00-01','2026-03-00','0000-01-01','2028-02-29T00:00:00Z',' 2028-02-29','99999-01-01'])assert.throws(()=>parse({start_date}),invalid);
 assert.throws(()=>parse({start_date:'2028-12-31',end_date:'2028-12-30'}),invalid);
 assert.equal(parse({start_date:'2000-02-29',end_date:'2000-02-29'}).start_date,'2000-02-29');
 assert.equal(parse({start_date:'9999-12-31',end_date:'9999-12-31'}).end_date,'9999-12-31');
 for(const amount_fen of [-1,1.5,'100',true,{},[],NaN,Infinity,1_000_000_000_001,Number.MAX_SAFE_INTEGER+1,1n])assert.throws(()=>parse({amount_fen}),invalid);
 for(const amount_fen of [null,0,1,1_000_000_000_000])assert.equal(parse({amount_fen}).amount_fen,amount_fen);
});
test('文本边界、控制与bidi安全，不悄悄去除条款有意义的字节或规范Unicode',()=>{
 assert.equal(parse({title:'甲'.repeat(120),party_a:'甲'.repeat(160),party_b:'乙'.repeat(160),terms:'中'.repeat(20000)}).terms.length,20000);
 assert.equal(parse({terms:'a\r\n'.repeat(10000)}).terms.length,20000);
 for(const p of [{title:'甲'.repeat(121)},{party_a:'甲'.repeat(161)},{party_b:'乙'.repeat(161)},{terms:'中'.repeat(20001)},{title:'  '},{party_a:''},{terms:' \n\t '},{title:'甲\n乙'},{party_b:'甲\t乙'},{terms:'孤立\rCR'},
  {terms:'控制\x00'},{terms:'控制\u0085'},{terms:'方向\u202e隐藏'},{party_a:'\u2066甲'},{title:'\ufeff文字'},{terms:'不可见\u200b字符'},{terms:'孤立代理\ud800'}])
  assert.throws(()=>parse(p),invalid);
 const meaningful='\t开始  \n\n含 ZWJ: 👩‍🏫 和未规范Unicode e\u0301 \n\t结束\n';
 assert.equal(parse({terms:meaningful}).terms,meaningful);
});
test('存储行完整性重新核对原字段/tenant/hash，而非信任renderer或仅比较重算规范化值',()=>{
 const parsed=parse(),record={...parsed,org_id:ORG,id:2,version_no:1,created_by:5};
 assert.equal(verifyContractVersion(record,ORG),true);
 const missing={...record};delete missing.amount_fen;
 for(const row of [null,missing,{...record,org_id:ORG+1},{...record,org_id:String(ORG)},{...record,title:' '+record.title},{...record,terms:record.terms.replaceAll('\n','\r\n')},{...record,terms:record.terms+' '},
  {...record,end_date:'2028-12-30'},{...record,amount_fen:'12345'},{...record,content_hash:record.content_hash.toUpperCase()},{...record,content_hash:'0'.repeat(64)},{...record,content_hash:null}])
  assert.throws(()=>verifyContractVersion(row,ORG),corrupt);
 assert.throws(()=>verifyContractVersion(record,ORG+1),corrupt);assert.throws(()=>verifyContractVersion(record,String(ORG)),corrupt);
 const differentTenant={...parse({},ORG+1),org_id:ORG+1};
 assert.throws(()=>verifyContractVersion({...differentTenant,org_id:ORG},ORG),corrupt);
 const canonicalChange=parse({terms:'新的草稿内容'});
 assert.equal(verifyContractVersion({...canonicalChange,org_id:ORG},ORG),true);
});
