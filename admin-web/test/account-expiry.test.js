import test from 'node:test';import assert from 'node:assert/strict';
import {accountExpiryDraft,accountExpiryPayload,accountExpiryView,beijingExpiryToUtc} from '../src/pages/account-expiry.js';
test('Beijing wall time is an exact UTC instant, not a calendar date or machine local time',()=>{
 assert.equal(beijingExpiryToUtc('2028-02-29T00:00'), '2028-02-28T16:00:00.000Z');
 assert.equal(beijingExpiryToUtc('2026-12-31T23:59:59.123'), '2026-12-31T15:59:59.123Z');
 assert.equal(beijingExpiryToUtc('2026-01-01T00:00:00.1'),'2025-12-31T16:00:00.100Z');
 for(const bad of ['','2027-02-29T01:02','2026-04-31T11:00','2026-01-01T24:00','2026-01-01T00:60','2026-01-01T00:00:60','2026-01-01T00:00Z','2026-01-01T00:00:00.1234',' 2026-01-01T00:00','2026-01-01T00:00\n','0001-01-01T00:00','10000-01-01T00:00'])assert.throws(()=>beijingExpiryToUtc(bad),/到期时间/);
});
test('untouched and invalid legacy expiry is never silently cleared or rounded; null is a deliberate unlimited setting',()=>{
 const original='2027-01-01T16:00:00.123Z';
 const d=accountExpiryDraft(original);
 assert.equal(d.local,'2027-01-02T00:00:00.123');
 assert.deepEqual(accountExpiryPayload(d),{});
 assert.deepEqual(accountExpiryPayload({...d,mode:'unlimited'}),{account_expires_at:null});
 assert.deepEqual(accountExpiryPayload({...d,local:'2027-01-02T00:00:00.124'}),{account_expires_at:'2027-01-01T16:00:00.124Z'});
 assert.throws(()=>accountExpiryPayload({...d,local:''}),/到期时间/);
 const newDraft=accountExpiryDraft(undefined,{creating:true});
 assert.deepEqual(accountExpiryPayload(newDraft,{key:'admin_account_expires_at'}),{admin_account_expires_at:null});
 for(const unknown of [undefined,'legacy-bad','2027-02-30T16:00:00.123Z']){
   const draft=accountExpiryDraft(unknown);assert.deepEqual(accountExpiryPayload(draft),{});
   assert.deepEqual(accountExpiryPayload({...draft,mode:'unlimited'}),{account_expires_at:null});
 }
 assert.equal(accountExpiryView(undefined).state,'unknown');
 assert.equal(accountExpiryView('bad').state,'invalid');
 assert.equal(accountExpiryView(null).state,'unlimited');
 assert.equal(accountExpiryView(original,Date.parse(original)).state,'expired');
 assert.equal(accountExpiryView(original,Date.parse(original)-1).state,'active');
});
test('account expiry 403 clears protected Web auth and preserves explanation, but target 400/409 does not',async()=>{
 const {api,auth}=await import('../src/api.js');const oldFetch=globalThis.fetch,oldStorage=globalThis.localStorage,oldWindow=globalThis.window;const values=new Map();let notices=0;
 globalThis.localStorage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 globalThis.window={location:{href:'https://fixture.invalid/'},dispatchEvent:e=>{if(e.type==='kaka:unauthorized')notices++;}};
 try{
  for(const [code,pattern] of [['account_expired',/到期/],['account_expiry_invalid',/有效期/]]){
   auth.set('synthetic-test-token');globalThis.fetch=async()=>Response.json({error:{code,message:'mock'}},{status:403});
   await assert.rejects(()=>api('/org/home'),e=>e.code===code&&pattern.test(e.message));assert.equal(auth.token,'');assert.match(auth.notice,pattern);
   auth.set('synthetic-test-token');await assert.rejects(()=>api('/auth/login'),e=>e.code===code&&pattern.test(e.message));assert.equal(auth.token,'synthetic-test-token');
  }
  for(const [status,code] of [[400,'account_expiry_invalid'],[409,'last_permanent_admin'],[400,'self_lock']]){
   auth.set('synthetic-test-token');globalThis.fetch=async()=>Response.json({error:{code,message:'mock'}},{status});
   await assert.rejects(()=>api('/admin/users/3'),e=>e.code===code);assert.equal(auth.token,'synthetic-test-token');
  }
  assert.equal(notices,2);
 }finally{globalThis.fetch=oldFetch;globalThis.localStorage=oldStorage;globalThis.window=oldWindow;}
});
