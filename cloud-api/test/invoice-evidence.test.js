import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import {HttpError} from '../src/crud.js';
import {MAX_EVIDENCE_BYTES,parseEvidencePdf,sendEvidencePdf} from '../src/invoice-evidence.js';

// Synthetic PDF-shaped container only. No invoice numbers, legal document,
// signatures, embedded content or actual customer data.
const fixture=Buffer.from('%PDF-1.7\n% TEST FIXTURE ONLY\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n','utf8');
const sha=crypto.createHash('sha256').update(fixture).digest('hex');
const b64=fixture.toString('base64');
const checkError=(code,status)=>e=>{assert.ok(e instanceof HttpError);assert.equal(e.code,code);assert.equal(e.statusCode,status);assert.doesNotMatch(e.message,/TEST FIXTURE ONLY|base64,|\/private\/|\r|\n/);return true;};

test('实际外部PDF凭证只接受canonical纯base64并保留原字节和sha，不伪称税务验真/签章解析',()=>{
 const actual=parseEvidencePdf(b64);
 assert.ok(Buffer.isBuffer(actual.bytes));assert.deepEqual(actual.bytes,fixture);assert.equal(actual.sha256,sha);assert.equal(actual.size_bytes,fixture.length);
 assert.deepEqual(Object.keys(actual).sort(),['bytes','sha256','size_bytes']);
 // Incremental PDF bytes and the final line ending remain untouched.
 const incremental=Buffer.concat([fixture,Buffer.from('% future update\r\n%%EOF\r\n')]);
 assert.deepEqual(parseEvidencePdf(incremental.toString('base64')).bytes,incremental);
 const cr=Buffer.from('%PDF-1.4\r% synthetic container\r%%EOF\r');
 assert.deepEqual(parseEvidencePdf(cr.toString('base64')).bytes,cr);
});
test('严格拒data URL、空白、非canonical base64、非PDF头、缺EOF、尾随额外数据',()=>{
 const invalid=[null,123,{},Buffer.from(fixture),'','data:application/pdf;base64,'+b64,b64+'\n',' '+b64,b64.slice(0,4)+' '+b64.slice(4),b64+'=',b64+'\u0000','@@@='];
 for(const item of invalid)assert.throws(()=>parseEvidencePdf(item),checkError('invalid_evidence_pdf',400));
 // Base64pad bits may be accepted by Buffer.from even though not canonical.
 const exact=Buffer.from('%PDF-1.7\n%%EOF\n ').subarray(0);const padded=exact.toString('base64');
 const raw=Buffer.concat([fixture,Buffer.from(' ')]);
 const canonical=(raw.length%3===0?Buffer.concat([raw,Buffer.from(' ')]):raw).toString('base64');
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
 const at=canonical.endsWith('==')?canonical.length-3:canonical.length-2;
 const mutated=canonical.slice(0,at)+alphabet[alphabet.indexOf(canonical[at])+1]+canonical.slice(at+1);
 assert.deepEqual(Buffer.from(canonical,'base64'),Buffer.from(mutated,'base64'));
 assert.throws(()=>parseEvidencePdf(mutated),checkError('invalid_evidence_pdf',400));
 for(const bytes of [
  Buffer.from('PK\x03\x04 fake zip\n%%EOF\n'),Buffer.concat([Buffer.from('prefix'),fixture]),
  Buffer.from('%PDF-foo\ncontent\n%%EOF\n'),Buffer.from('%PDF-1.7\nno marker'),Buffer.from('%PDF-1.7\ninline %%EOF\n'),
  Buffer.concat([fixture,Buffer.from('trailing payload')]),Buffer.concat([fixture,Buffer.from([0])]),
 ])assert.throws(()=>parseEvidencePdf(bytes.toString('base64')),checkError('invalid_evidence_pdf',400));
});
test('5MiB decoded硬边界，同步存储输入不过度分配，实际上限内字节与哈希可验证',()=>{
 assert.equal(MAX_EVIDENCE_BYTES,5*1024*1024);
 const head=Buffer.from('%PDF-2.0\n%'),tail=Buffer.from('\n%%EOF\n');
 const boundary=Buffer.concat([head,Buffer.alloc(MAX_EVIDENCE_BYTES-head.length-tail.length,'x'),tail]);
 const parsed=parseEvidencePdf(boundary.toString('base64'));
 assert.equal(parsed.size_bytes,MAX_EVIDENCE_BYTES);assert.equal(parsed.sha256,crypto.createHash('sha256').update(boundary).digest('hex'));
 const over=Buffer.concat([boundary,Buffer.from(' ')]);
 assert.throws(()=>parseEvidencePdf(over.toString('base64')),checkError('evidence_too_large',413));
});
test('真实Fastify附件下载：精确bytes+sha/size复核，固定安全文件名，绝不inline或Html',async t=>{
 const app=Fastify();
 t.after(async()=>app.close());
 app.setErrorHandler((e,_req,reply)=>reply.code(e.statusCode||500).send({error:{code:e.code,message:e.message}}));
 app.get('/evidence/:kind',async(req,reply)=>sendEvidencePdf(reply,req.params.kind,new Uint8Array(fixture),sha,fixture.length));
 app.get('/tampered',async(_req,reply)=>{
  const changed=Buffer.from(fixture);changed[15]^=1;return sendEvidencePdf(reply,'issued',changed,sha,fixture.length);
 });
 app.get('/bad-size',async(_req,reply)=>sendEvidencePdf(reply,'issued',fixture,sha,fixture.length+1));
 app.get('/bad-hash',async(_req,reply)=>sendEvidencePdf(reply,'issued',fixture,'bad',fixture.length));
 app.get('/bad-stored',async(_req,reply)=>{
  const bad=Buffer.from('<html>not PDF</html>');return sendEvidencePdf(reply,'issued',bad,crypto.createHash('sha256').update(bad).digest('hex'),bad.length);
 });
 for(const [kind,name] of [['issued','invoice-issued.pdf'],['red','invoice-red.pdf'],['void','invoice-void.pdf'],['contract','contract-record.pdf']]){
  const r=await app.inject({method:'GET',url:'/evidence/'+kind});
  assert.equal(r.statusCode,200);assert.deepEqual(r.rawPayload,fixture);
  assert.equal(r.headers['content-type'],'application/octet-stream');assert.equal(r.headers['content-disposition'],'attachment; filename="'+name+'"');
  assert.equal(r.headers['x-content-type-options'],'nosniff');assert.equal(r.headers['content-length'],String(fixture.length));
  assert.match(r.headers['cache-control'],/private/);assert.match(r.headers['cache-control'],/no-store/);assert.doesNotMatch(r.headers['content-disposition'],/inline|TEST|http/i);
 }
 for(const url of ['/tampered','/bad-size','/bad-hash','/bad-stored']){
  const r=await app.inject({method:'GET',url});assert.equal(r.statusCode,409);assert.equal(r.json().error.code,'evidence_integrity_failed');assert.equal(r.headers['content-disposition'],undefined);assert.doesNotMatch(r.body,/TEST FIXTURE ONLY|<html>|base64/);
 }
 const badKind=await app.inject({method:'GET',url:'/evidence/anything'});assert.equal(badKind.statusCode,400);assert.equal(badKind.json().error.code,'invalid_evidence_kind');assert.equal(badKind.headers['content-disposition'],undefined);
});
