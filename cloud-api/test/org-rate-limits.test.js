import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb,insertRow,row,run,rows,CURRENT_SCHEMA_VERSION } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth.js';
const code=(r,status,error)=>{assert.equal(r.statusCode,status,r.body);assert.equal(r.json().error.code,error,r.body);};
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data;};
function directory(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-rate-fixture-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
async function fixture(t,{file=':memory:'}={}){
 const db=openDb(file);let seq=0;
 const a=insertRow(db,'orgs',{name:'Rate A',code:'A',balance_points:100}),b=insertRow(db,'orgs',{name:'Rate B',code:'B',balance_points:100});
 const user=(role,org_id)=>insertRow(db,'users',{phone:'1399030'+String(++seq).padStart(4,'0'),name:'Rate fixture '+seq,role,org_id,password_hash:'synthetic fixture',status:'active'});
 const platform=user('platform_admin',null),manager=user('org_admin',a),teacher=user('teacher',a),student=user('student',a),foreign=user('student',b);
 const course=insertRow(db,'course_series',{source:'official',title:'Rate fixture course',status:'published'}),lesson=insertRow(db,'lessons',{series_id:course,title:'Lesson fixture',status:'published'});
 const app=await buildApp({db});
 const token=id=>'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[id]));
 const call=(id,method,url,payload,extra={})=>app.inject({method,url,...(payload===undefined?{}:{payload}),headers:{...(id?{authorization:token(id)}:{}),...extra}});
 const rule=(org_id,scope,max_per_minute=1,enabled=1)=>insertRow(db,'rate_limits',{org_id,scope,max_per_minute,enabled});
 const close=async()=>{await app.close();db.close();};let closed=false;t.after(async()=>{if(!closed){closed=true;await close();}});
 return {db,app,a,b,platform,manager,teacher,student,foreign,course,lesson,call,rule,token,close:async()=>{if(!closed){closed=true;await close();}}};
}
const pathRate='/api/admin/rate-limits';
const limited=r=>{code(r,429,'org_rate_limited');assert.match(String(r.headers['retry-after']),/^[1-9][0-9]*$/);};
test('course quota is shared by authenticated tenant roles, not tokens or headers; other tenant/metadata remain usable',async t=>{
 const f=await fixture(t);f.rule(f.a,'course_access',1);
 assert.equal((await f.call(null,'GET','/api/org/courses')).statusCode,401);
 assert.equal((await f.call(f.student,'GET','/api/org/courses?org_id='+f.b,undefined,{'x-org-id':String(f.b)})).statusCode,200);
 limited(await f.call(f.teacher,'GET','/api/org/courses/'+f.course));
 assert.equal((await f.call(f.foreign,'GET','/api/org/courses/'+f.course)).statusCode,200);
 assert.equal((await f.call(f.manager,'GET','/api/org/meetings')).statusCode,200);
 assert.equal((await f.call(f.platform,'GET','/api/admin/courses')).statusCode,200);
 const blocks=rows(f.db,"SELECT * FROM access_events WHERE kind='rate_limit'");
 assert.equal(blocks.length,1);assert.equal(blocks[0].org_id,f.a);assert.equal(blocks[0].user_id,null);assert.equal(blocks[0].ip,null);
 assert.match(blocks[0].detail,/course_access/);
 limited(await f.call(f.student,'GET','/api/org/courses'));
 assert.equal(rows(f.db,"SELECT * FROM access_events WHERE kind='rate_limit'").length,1);
});
test('legacy rules minimum valid override and disabled/unknown/default fallback with explicit policy/effective DTO',async t=>{
 const f=await fixture(t);
 const legacy=f.rule(f.a,'课程访问',4),seed=f.rule(f.a,'org',2),disabled=f.rule(f.a,'course_access',1,0),bad=f.rule(f.a,'course_access',-3),unknown=f.rule(f.a,'export',1);
 f.rule(f.a,'ai_chat',3);
 run(f.db,"INSERT INTO platform_settings(key,value_json) VALUES('access.rate_limit_default','9')");
 const policy=data(await f.call(f.platform,'GET',pathRate+'/policy'));
 assert.deepEqual(policy.defaults,{course_access:9,ai_request:9,works_publish:9});assert.equal(policy.window_seconds,60);assert.equal(policy.min,1);assert.equal(policy.max,10000);assert.equal(policy.default_valid,true);
 const e=data(await f.call(f.platform,'GET',pathRate+'/effective?org_id='+f.a));
 const course=e.scopes.find(s=>s.scope==='course_access');
 assert.equal(course.max_per_minute,2);assert.equal(course.source,'override');
 assert.deepEqual(course.active_rule_ids,[legacy,seed]);assert.deepEqual(course.invalid_rule_ids,[bad]);assert.equal(course.legacy_conflicts,true);
 assert.equal(e.scopes.find(s=>s.scope==='ai_request').max_per_minute,3);assert.equal(e.scopes.find(s=>s.scope==='works_publish').max_per_minute,9);
 const list=data(await f.call(f.platform,'GET',pathRate+'?org_id='+f.a));
 assert.equal(list.find(x=>x.id===unknown).scope_canonical,null);assert.equal(list.find(x=>x.id===unknown).rule_valid,false);assert.equal(list.find(x=>x.id===disabled).rule_valid,true);
 assert.equal(list.find(x=>x.id===legacy).legacy,true);assert.equal(list.find(x=>x.id===legacy).scope_canonical,'course_access');
 assert.equal((await f.call(f.manager,'GET',pathRate+'/policy')).statusCode,403);
 data(await f.call(f.platform,'PUT',pathRate+'/'+seed,{enabled:0}));
 assert.equal(data(await f.call(f.platform,'GET',pathRate+'/effective?org_id='+f.a)).scopes.find(s=>s.scope==='course_access').max_per_minute,4);
 data(await f.call(f.platform,'PUT',pathRate+'/'+legacy,{enabled:0}));
 assert.equal(data(await f.call(f.platform,'GET',pathRate+'/effective?org_id='+f.a)).scopes.find(s=>s.scope==='course_access').max_per_minute,9);
 run(f.db,"UPDATE platform_settings SET value_json=? WHERE key=?",[JSON.stringify('99999'),'access.rate_limit_default']);
 const fallback=data(await f.call(f.platform,'GET',pathRate+'/policy'));assert.equal(fallback.default_valid,false);assert.equal(fallback.defaults.course_access,60);
});
test('platform rate config CRUD validates exact raw values and prevents duplicate canonical aliases/org transfer atomically',async t=>{
 const f=await fixture(t),existing=f.rule(f.a,'org',2);
 code(await f.call(f.platform,'POST',pathRate,{org_id:f.a,scope:'course_access',max_per_minute:8,enabled:1}),409,'rate_rule_conflict');
 const r=data(await f.call(f.platform,'POST',pathRate,{org_id:f.a,scope:'ai_request',max_per_minute:4,enabled:true}),201);
 assert.equal(r.scope_canonical,'ai_request');assert.equal(r.rule_valid,true);
 code(await f.call(f.platform,'PUT',pathRate+'/'+r.id,{scope:'course_access'}),409,'rate_rule_conflict');
 code(await f.call(f.platform,'PUT',pathRate+'/'+r.id,{org_id:f.b}),409,'rate_rule_org_immutable');
 for(const bad of [0,-1,1.5,'1',true,null,10001]){
  code(await f.call(f.platform,'PUT',pathRate+'/'+r.id,{max_per_minute:bad}),400,'invalid_rate_limit');
  code(await f.call(f.platform,'PUT','/api/admin/settings',{'access.rate_limit_default':bad,'fixture.other':1}),400,'invalid_rate_limit');
 }
 assert.equal(row(f.db,"SELECT key FROM platform_settings WHERE key='fixture.other'"),undefined);
 code(await f.call(f.platform,'POST',pathRate,{org_id:f.a,scope:'export',max_per_minute:1}),400,'invalid_rate_scope');
 data(await f.call(f.platform,'PUT',pathRate+'/'+existing,{scope:'course_access',max_per_minute:3,enabled:1}));
 assert.equal(row(f.db,'SELECT scope FROM rate_limits WHERE id=?',[existing]).scope,'course_access');
});
test('new AI admission is independent of course, blocks before usage/balance/network, catalogs and video poll remain separate',async t=>{
 const f=await fixture(t);f.rule(f.a,'ai_request',1);f.rule(f.a,'course_access',1);
 const oldFetch=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw new Error('unexpected external');};t.after(()=>{globalThis.fetch=oldFetch;});
 assert.equal((await f.call(f.teacher,'GET','/api/org/courses')).statusCode,200);
 const first=await f.call(f.teacher,'POST','/api/org/ai/chat',{model:'kaka-local',messages:[{role:'user',content:'Synthetic teaching exercise'}]});
 assert.equal(first.statusCode,200,first.body);
 const count=row(f.db,'SELECT COUNT(*) n FROM usage_records').n,balance=row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.a]).balance_points;
 const routes=['/api/org/ai/chat','/api/org/ai/hermes/v1/chat/completions','/api/org/ai/hermes/meetings/1/v1/chat/completions','/api/org/ai/hermes/models/kaka-code/v1/chat/completions','/api/org/ai/hermes/models/kaka-code/meetings/1/v1/chat/completions','/api/org/ai/vision-analyze','/api/org/ai/vision-analyze/meetings/1','/api/org/ai/asr-transcribe','/api/org/ai/asr-transcribe/meetings/1','/api/org/ai/image-generate','/api/org/ai/video-generate','/api/org/ai/audio-generate','/api/org/knowledge/answer','/api/org/knowledge/answer/meetings/1'];
 for(const url of routes)limited(await f.call(f.teacher,'POST',url,{}));
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,count);assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.a]).balance_points,balance);assert.equal(calls,0);
 assert.equal((await f.call(f.teacher,'GET','/api/org/ai/runtime-config')).statusCode,200);
 assert.equal((await f.call(f.teacher,'GET','/api/org/ai/video-generate/999999')).statusCode,404);
});
test('publication quota covers community publish, share request and issue; unpublish/revoke/history do not consume',async t=>{
 const f=await fixture(t);f.rule(f.a,'works_publish',1);
 const work=insertRow(f.db,'works',{org_id:f.a,user_id:f.teacher,title:'Synthetic draft',status:'draft'});
 const rev=insertRow(f.db,'work_revisions',{work_id:work,number:1,manifest_json:'[]'});
 run(f.db,'UPDATE works SET current_revision_id=? WHERE id=?',[rev,work]);
 assert.equal((await f.call(f.teacher,'POST','/api/org/cloud/works/'+work+'/publish',{})).statusCode,200);
 limited(await f.call(f.teacher,'POST','/api/org/public-shares',{}));
 limited(await f.call(f.teacher,'POST','/api/org/public-shares/12345/issue',{}));
 assert.equal((await f.call(f.teacher,'POST','/api/org/cloud/works/'+work+'/unpublish',{})).statusCode,200);
 assert.equal(row(f.db,'SELECT status FROM works WHERE id=?',[work]).status,'draft');
 limited(await f.call(f.teacher,'POST','/api/org/cloud/works/'+work+'/publish',{}));
 assert.equal(row(f.db,'SELECT status FROM works WHERE id=?',[work]).status,'draft');
 assert.equal((await f.call(f.teacher,'GET','/api/org/public-shares')).statusCode,200);
 assert.equal((await f.call(f.manager,'POST','/api/org/public-shares/12345/revoke',{})).statusCode,404);
});
test('live classroom context and prompt/resource requests count once; history list/attendance and empty current do not',async t=>{
 const f=await fixture(t);f.rule(f.a,'course_access',1);
 assert.equal((await f.call(f.student,'GET','/api/org/meetings/current')).statusCode,200);
 const c=insertRow(f.db,'classes',{org_id:f.a,name:'Rate class',teacher_id:f.teacher,status:'active'});
 insertRow(f.db,'class_members',{class_id:c,user_id:f.student});
 const m=insertRow(f.db,'meetings',{org_id:f.a,class_id:c,lesson_id:f.lesson,opened_by:f.teacher,state:'live',join_code:'112233'});
 const join=await f.call(f.student,'POST','/api/org/meetings/join',{join_code:'112233'});assert.equal(join.statusCode,200,join.body);
 limited(await f.call(f.student,'GET','/api/org/meetings/current'));
 limited(await f.call(f.student,'GET','/api/org/meetings/'+m));
 limited(await f.call(f.student,'GET','/api/org/meetings/'+m+'/prompts'));
 assert.equal((await f.call(f.teacher,'GET','/api/org/meetings/'+m+'/attendance')).statusCode,200);
 assert.equal((await f.call(f.teacher,'GET','/api/org/meetings')).statusCode,200);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM org_rate_events WHERE org_id=? AND scope=?',[f.a,'course_access']).n,1);
});
test('exact sliding-window boundaries persist across isolated connections and never count blocked hits',async t=>{
 const file=path.join(directory(t),'rate.sqlite');const f=await fixture(t,{file});f.rule(f.a,'course_access',2);
 const {admitOrgRate}=await import('../src/org-rate-limits.js');
 const now=Date.now();assert.equal(admitOrgRate(f.db,f.a,'course_access',now).allowed,true);
 assert.equal(admitOrgRate(f.db,f.a,'course_access',now+1000).allowed,true);
 const blocked=admitOrgRate(f.db,f.a,'course_access',now+59999);assert.equal(blocked.allowed,false);assert.equal(blocked.retryAfter,1);
 await f.close();const db=openDb(file);t.after(()=>db.close());
 assert.equal(admitOrgRate(db,f.a,'course_access',now+59999).allowed,false);
 assert.equal(admitOrgRate(db,f.a,'course_access',now+60000).allowed,true);
 assert.equal(admitOrgRate(db,f.a,'course_access',now+60000).allowed,false);
 assert.equal(admitOrgRate(db,f.a,'ai_request',now+60000).allowed,true);
 assert.equal(admitOrgRate(db,f.b,'course_access',now+60000).allowed,true);
 assert.equal(row(db,'SELECT COUNT(*) n FROM org_rate_events WHERE org_id=? AND scope=?',[f.a,'course_access']).n,2);
});
test('v18 migration preserves legacy rules and defaults and adds empty persistent admission ledger',t=>{
 const file=path.join(directory(t),'rate-migrate.sqlite');let db=openDb(file);const org=insertRow(db,'orgs',{name:'Legacy org'});
 const id=insertRow(db,'rate_limits',{org_id:org,scope:'org',max_per_minute:17,enabled:1});
 const entry=row(db,'SELECT * FROM rate_limits WHERE id=?',[id]);
 db.exec('DROP TABLE IF EXISTS org_rate_events; DROP TABLE IF EXISTS org_rate_reports; PRAGMA user_version=18');db.close();
 db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.deepEqual(row(db,'SELECT * FROM rate_limits WHERE id=?',[id]),entry);
 assert.equal(row(db,'SELECT COUNT(*) n FROM org_rate_events').n,0);db.close();
});

test('MCP actual course tool shares course quota while handshake/list metadata are exempt',async t=>{
 const f=await fixture(t);f.rule(f.a,'course_access',1);
 const pbase='/api/admin/teaching-features',obase='/api/org/teaching-features',key='course_lesson_outline';
 const p=data(await f.call(f.platform,'GET',pbase)).find(x=>x.key===key);
 data(await f.call(f.platform,'PUT',pbase+'/'+key,{enabled:true,revision:p.revision}));
 const o=data(await f.call(f.manager,'GET',obase)).find(x=>x.key===key);
 data(await f.call(f.manager,'PUT',obase+'/'+key,{enabled:true,student_enabled:true,revision:o.revision,confirm_student_use:true}));
 const hdr={accept:'application/json, text/event-stream','mcp-protocol-version':'2025-06-18'};
 const rpc=(method,params)=>f.call(f.student,'POST','/api/org/mcp',{jsonrpc:'2.0',id:1,method,params},hdr);
 assert.equal((await rpc('tools/list',{})).statusCode,200);
 assert.equal((await rpc('tools/call',{name:key,arguments:{lesson_id:f.lesson}})).statusCode,200);
 limited(await rpc('tools/call',{name:key,arguments:{lesson_id:f.lesson}}));
 limited(await f.call(f.student,'GET','/api/org/courses/'+f.course));
 assert.equal((await rpc('tools/list',{})).statusCode,200);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM org_rate_events WHERE org_id=? AND scope=?',[f.a,'course_access']).n,1);
});
test('limit reduction returns retry based on enough exiting admissions; real concurrent API connections respect the same slot',async t=>{
 const file=path.join(directory(t),'concurrent.sqlite'),f=await fixture(t,{file});
 const {admitOrgRate}=await import('../src/org-rate-limits.js');
 const id=f.rule(f.a,'course_access',3),start=Date.now();
 for(const n of [0,1000,2000])assert.equal(admitOrgRate(f.db,f.a,'course_access',start+n).allowed,true);
 run(f.db,'UPDATE rate_limits SET max_per_minute=1 WHERE id=?',[id]);
 assert.equal(admitOrgRate(f.db,f.a,'course_access',start+3000).retryAfter,59);
 // Another scope with a single remaining slot, with two app instances using
 // independent SQLite connections against the same file.
 f.rule(f.a,'ai_request',1);
 const secondDb=openDb(file),second=await buildApp({db:secondDb});
 t.after(async()=>{await second.close();secondDb.close();});
 const payload={model:'kaka-local',messages:[{role:'user',content:'Synthetic fixture'}]};
 const pair=await Promise.all([f.call(f.teacher,'POST','/api/org/ai/chat',payload),second.inject({method:'POST',url:'/api/org/ai/chat',payload,headers:{authorization:f.token(f.student)}})]);
 assert.deepEqual(pair.map(r=>r.statusCode).sort(),[200,429]);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM org_rate_events WHERE org_id=? AND scope=?',[f.a,'ai_request']).n,1);
});
test('new institution inherits live default in every scope without silently creating an override',async t=>{
 const f=await fixture(t);
 data(await f.call(f.platform,'PUT','/api/admin/settings',{'access.rate_limit_default':19}));
 const org=data(await f.call(f.platform,'POST','/api/admin/orgs',{name:'New synthetic org'}),201);
 const d=data(await f.call(f.platform,'GET',pathRate+'/effective?org_id='+org.id));
 assert.ok(d.scopes.every(x=>x.max_per_minute===19&&x.source==='default'&&!x.active_rule_ids.length));
});
