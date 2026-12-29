import test from 'node:test';import assert from 'node:assert/strict';
import {parseRateLimit,rateScopeLabel,rateRulePatch,changedDefaultRate,rateLimitMessage,retryAfterSeconds} from '../src/pages/rate-limit-policy.js';
test('three canonical scopes only, strict integer 1–10000, no rounding or silent default',()=>{
 for(const x of [1,10000,'60'])assert.equal(parseRateLimit(x),Number(x));
 for(const x of [undefined,null,'',0,10001,-1,1.5,'1.5','1e2',' 1','NaN',true])assert.throws(()=>parseRateLimit(x),/1.*10000/);
 assert.match(rateScopeLabel('course_access'),/课程/);assert.match(rateScopeLabel('ai_request'),/AI/);assert.match(rateScopeLabel('works_publish'),/作品/);
 assert.equal(changedDefaultRate('60',60),null);assert.equal(changedDefaultRate('broken','broken'),null);assert.equal(changedDefaultRate('25',60),25);assert.throws(()=>changedDefaultRate('',60));
 const create=rateRulePatch({org_id:'3',scope:'ai_request',max_per_minute:'70',enabled:true});assert.deepEqual(create,{org_id:3,scope:'ai_request',max_per_minute:70,enabled:1});
 for(const scope of ['org','课程访问','ai_chat','export',''])assert.throws(()=>rateRulePatch({org_id:'3',scope,max_per_minute:'5',enabled:true}));
});
test('editing canonical legacy mapping preserves the original alias unless an authorized explicit scope changes; unknown is repaired not inferred',()=>{
 const row={id:1,org_id:3,scope:'org',scope_canonical:'course_access',max_per_minute:60,enabled:1,rule_valid:true};
 assert.deepEqual(rateRulePatch({org_id:'3',scope:'course_access',max_per_minute:'80',enabled:true},row),{max_per_minute:80,enabled:1});
 assert.deepEqual(rateRulePatch({org_id:'3',scope:'works_publish',max_per_minute:'20',enabled:false},row),{scope:'works_publish',max_per_minute:20,enabled:0});
 assert.throws(()=>rateRulePatch({org_id:'4',scope:'course_access',max_per_minute:'60',enabled:true},row));
 const unknown={...row,scope:'export',scope_canonical:null,rule_valid:false};
 assert.throws(()=>rateRulePatch({org_id:'3',scope:'',max_per_minute:'60',enabled:true},unknown));
 assert.deepEqual(rateRulePatch({org_id:'3',scope:'ai_request',max_per_minute:'60',enabled:true},unknown),{scope:'ai_request',max_per_minute:60,enabled:1});
});
test('validated Retry-After is explicit, not a fabricated interval or sign out',async()=>{
 assert.equal(retryAfterSeconds('17'),17);for(const x of ['','0','1.5','-1','x','100000'])assert.equal(retryAfterSeconds(x),null);
 assert.match(rateLimitMessage('org_rate_limited',17),/17 秒/);assert.doesNotMatch(rateLimitMessage('org_rate_limited',null),/\d+ 秒/);
 assert.equal(rateLimitMessage('meeting_cap_reached',17),null);
 const {api,auth}=await import('../src/api.js'),oldFetch=globalThis.fetch,oldStorage=globalThis.localStorage,oldWindow=globalThis.window;
 const values=new Map();let logout=0;globalThis.localStorage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};globalThis.window={dispatchEvent:()=>logout++};
 try{auth.set('synthetic-token');globalThis.fetch=async()=>Response.json({error:{code:'org_rate_limited',message:'mock'}},{status:429,headers:{'Retry-After':'17'}});await assert.rejects(()=>api('/org/courses'),e=>e.status===429&&e.code==='org_rate_limited'&&e.retryAfter===17&&/17 秒/.test(e.message));assert.equal(auth.token,'synthetic-token');assert.equal(logout,0);}
 finally{globalThis.fetch=oldFetch;globalThis.localStorage=oldStorage;globalThis.window=oldWindow;}
});
