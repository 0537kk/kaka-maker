import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'retired-guardian-fixture-'));
for(const k of Object.keys(process.env))if(k.startsWith('KAKA_'))delete process.env[k];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:root,KAKA_DB:path.join(root,'fixture.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(36).toString('hex'),KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:crypto.randomBytes(36).toString('hex'),KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'disabled'});
after(()=>fs.rmSync(root,{recursive:true,force:true}));
const {openDb,row,rows,insertRow,run,CURRENT_SCHEMA_VERSION}=await import('../src/db.js');
const {buildApp}=await import('../src/app.js');const {signToken}=await import('../src/auth.js');const {capabilitiesFor}=await import('../src/permissions.js');
const {maintenanceStatus,runMaintenance}=await import('../src/maintenance.js');
const at=Date.now()-60000,sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const historicalTables=['guardian_links','guardian_accounts','guardian_sessions','guardian_rate_events','guardian_notice_org_settings','guardian_notice_preferences','guardian_notices','guardian_academic_permissions','guardian_academic_events','org_notify_settings','mp_visitors'];
const all=(db,table)=>rows(db,'SELECT * FROM '+table+' ORDER BY rowid');
function roles(db){
 const org=insertRow(db,'orgs',{name:'Synthetic org',balance_points:85}),other=insertRow(db,'orgs',{name:'Other org'});
 let n=0;const user=(role,org_id)=>insertRow(db,'users',{role,org_id,status:'active',name:'Synthetic '+role,phone:'1381200'+String(++n).padStart(4,'0'),password_hash:'fixture'});
 return {org,other,platform:user('platform_admin',null),manager:user('org_admin',org),teacher:user('teacher',org),student:user('student',org),foreign:user('org_admin',other)};
}
function legacyV31(file){
 // A v31 fixture has the same physical tables as v32 but no retirement
 // triggers. Only this disposable test restores the exact pre-upgrade state.
 let db=openDb(file);const actors=roles(db);
 for(const t of rows(db,"SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'retired_guardian_%'")){
  assert.match(t.name,/^retired_guardian_[a-z_]+$/);db.exec('DROP TRIGGER "'+t.name+'"');
 }
 const {org,student,manager}=actors;
 const link=(status,suffix)=>insertRow(db,'guardian_links',{org_id:org,student_id:student,issued_by:manager,relationship:'parent',scope:'learning_summary',consent_verified:1,status,created_ms:at,invite_expires_ms:at+86400000,invite_digest:status==='pending'?sha('invite-'+suffix):null,claimed_ms:status==='active'||status==='revoked'?at+1000:null,revoked_ms:status==='revoked'?at+3000:null,revoked_by:status==='revoked'?manager:null});
 const live=link('active','live'),pending=link('pending','pending'),old=link('revoked','old');
 const account=id=>insertRow(db,'guardian_accounts',{link_id:id,login_digest:sha('login-'+id),password_hash:'synthetic legacy hash fixture',created_ms:at+1000,consent_scope:'learning_summary'});
 const liveA=account(live),oldA=account(old),token=crypto.randomBytes(32).toString('base64url');
 const session=insertRow(db,'guardian_sessions',{account_id:liveA,link_id:live,token_digest:crypto.createHash('sha256').update('kaka-guardian-token-v1\0session\0').update(Buffer.from(token,'base64url')).digest('hex'),issued_ms:at+1500,expires_ms:at+28800000});
 const priorSession=insertRow(db,'guardian_sessions',{account_id:oldA,link_id:old,token_digest:sha('prior session'),issued_ms:at+1500,expires_ms:at+28800000,revoked_ms:at+3000});
 insertRow(db,'guardian_rate_events',{action:'login',identity_digest:sha('identity'),ip_digest:sha('ip'),created_ms:at-5*86400000});
 insertRow(db,'guardian_notice_org_settings',{org_id:org,internal_enabled:1,updated_by:manager,updated_ms:at+2000});
 insertRow(db,'guardian_notice_preferences',{account_id:liveA,link_id:live,org_id:org,internal_enabled:1,opted_in_ms:at+2000,updated_ms:at+2000});
 insertRow(db,'guardian_notice_preferences',{account_id:oldA,link_id:old,org_id:org,internal_enabled:0,opted_in_ms:at,opted_out_ms:at+3000,updated_ms:at+3000});
 const notice=(status,suffix)=>insertRow(db,'guardian_notices',{org_id:org,link_id:live,account_id:liveA,student_id:student,relationship:'parent',request_digest:sha(suffix),sender_id:manager,template:'learning_summary_available',status,created_ms:at+2000,read_ms:status==='read'?at+2500:null,cancelled_ms:status==='cancelled'?at+2500:null});
 const unread=notice('unread','unread'),read=notice('read','read'),cancelled=notice('cancelled','cancelled');
 insertRow(db,'guardian_academic_permissions',{link_id:live,org_id:org,student_id:student,account_id:liveA,org_authorized:1,guardian_authorized:1,revision:2,updated_ms:at+2000});
 for(const [revision,role,actor,action] of [[1,'org_admin',manager,'org_enable'],[2,'guardian',liveA,'guardian_enable']])insertRow(db,'guardian_academic_events',{link_id:live,org_id:org,revision,actor_role:role,actor_id:actor,action,created_ms:at+2000});
 insertRow(db,'mp_visitors',{openid:'synthetic-legacy-visitor',nickname:'Historical fixture',city:'Synthetic city',visited_at:'2026-01-01'});
 insertRow(db,'org_notify_settings',{org_id:org,master_enabled:1,bound:1,schedule_time:'12:00',updated_at:'2026-01-01'});
 insertRow(db,'inbox_messages',{org_id:org,user_id:manager,title:'Institution message',body:'Fixture'});
 insertRow(db,'student_safety_consents',{org_id:org,student_id:student,scope:'external_ai',status:'granted',revision:1,verified_by:manager,verified_ms:at,expires_ms:at+31536000000,updated_ms:at});
 insertRow(db,'student_safety_consent_events',{org_id:org,student_id:student,scope:'external_ai',action:'grant',status:'granted',actor_id:manager,occurred_ms:at,revision:1});
 const before=Object.fromEntries([...historicalTables,'users','orgs','student_safety_consents','student_safety_consent_events','inbox_messages'].map(table=>[table,all(db,table)]));
 db.exec('DROP TRIGGER IF EXISTS safety_public_share_retire_update; DROP TRIGGER IF EXISTS safety_public_share_retire_insert');
 db.exec(fs.readFileSync(new URL('./support/guardian-v31-operational-triggers.sql',import.meta.url),'utf8'));
 db.exec('PRAGMA user_version=31');db.close();return {actors,before,live,pending,old,session,priorSession,liveA,oldA,unread,read,cancelled,token,file};
}
test('actual v31 legacy active/pending credentials, notices, independent academic approvals retire atomically; all history and student safeguards preserved',async t=>{
 const fixture=legacyV31(path.join(root,'old31.sqlite')),db=openDb(fixture.file);t.after(()=>db.close());
 assert.equal(CURRENT_SCHEMA_VERSION,33);assert.equal(row(db,'PRAGMA user_version').user_version,33);
 const {before,live,pending,old,liveA,oldA,session,priorSession,unread,read,cancelled}=fixture;
 for(const table of historicalTables)assert.equal(all(db,table).length,before[table].length+(table==='guardian_academic_events'?1:0),table);
 for(const id of [live,pending]){const l=row(db,'SELECT * FROM guardian_links WHERE id=?',[id]);assert.equal(l.status,'revoked');assert.equal(l.invite_digest,null);assert.ok(l.revoked_ms>=at);}
 assert.deepEqual(row(db,'SELECT * FROM guardian_links WHERE id=?',[old]),before.guardian_links.find(x=>x.id===old));
 assert.ok(row(db,'SELECT revoked_ms FROM guardian_sessions WHERE id=?',[session]).revoked_ms>=at);
 assert.deepEqual(row(db,'SELECT * FROM guardian_sessions WHERE id=?',[priorSession]),before.guardian_sessions.find(x=>x.id===priorSession));
 assert.equal(row(db,'SELECT internal_enabled FROM guardian_notice_org_settings').internal_enabled,0);
 assert.equal(row(db,'SELECT internal_enabled FROM guardian_notice_preferences WHERE account_id=?',[liveA]).internal_enabled,0);
 assert.deepEqual(row(db,'SELECT * FROM guardian_notice_preferences WHERE account_id=?',[oldA]),before.guardian_notice_preferences.find(x=>x.account_id===oldA));
 assert.equal(row(db,'SELECT status FROM guardian_notices WHERE id=?',[unread]).status,'cancelled');
 for(const id of [read,cancelled])assert.deepEqual(row(db,'SELECT * FROM guardian_notices WHERE id=?',[id]),before.guardian_notices.find(x=>x.id===id));
 const p=row(db,'SELECT * FROM guardian_academic_permissions WHERE link_id=?',[live]);assert.deepEqual([p.org_authorized,p.guardian_authorized,p.revision],[0,0,3]);
 assert.equal(row(db,'SELECT action FROM guardian_academic_events WHERE revision=3').action,'link_revoked');
 assert.deepEqual(Object.values(row(db,'SELECT master_enabled,bound FROM org_notify_settings')),[0,0]);
 for(const table of ['guardian_accounts','guardian_rate_events','mp_visitors','users','orgs','student_safety_consents','student_safety_consent_events','inbox_messages'])assert.deepEqual(all(db,table),before[table],table);
 assert.throws(()=>run(db,"UPDATE guardian_links SET status='active',revoked_ms=NULL WHERE id=?",[live]));
 assert.throws(()=>run(db,'UPDATE guardian_sessions SET revoked_ms=NULL WHERE id=?',[session]));
 assert.throws(()=>run(db,'DELETE FROM guardian_notices WHERE id=?',[read]));
 assert.throws(()=>run(db,'UPDATE mp_visitors SET nickname=?',['attempted change']));
 assert.throws(()=>insertRow(db,'mp_visitors',{openid:'attempted-new-visitor'}));
 assert.throws(()=>run(db,'DELETE FROM mp_visitors'));
 assert.throws(()=>insertRow(db,'guardian_rate_events',{action:'login',identity_digest:sha('new'),ip_digest:sha('newip'),created_ms:Date.now()}));
 const app=await buildApp({db,cloudDir:root});try{for(const [url,code] of [['/api/guardian/me',404],['/api/guardian/summary',404],['/api/auth/me',401]])assert.equal((await app.inject({url,headers:{authorization:'Guardian '+fixture.token}})).statusCode,code);}finally{await app.close();}
 const snapshot=Object.fromEntries(historicalTables.map(t=>[t,all(db,t)]));const opened=openDb(fixture.file);
 try{assert.deepEqual(Object.fromEntries(historicalTables.map(t=>[t,all(opened,t)])),snapshot);assert.equal(runMaintenance(opened).state,'succeeded');assert.deepEqual(all(opened,'guardian_rate_events'),before.guardian_rate_events);assert.equal(Object.hasOwn(maintenanceStatus(opened).cleanup,'guardian_rate_events'),false);}finally{opened.close();}
});
test('fresh DB four roles only; old provider and HTML/API routes absent even with obsolete env/old auth; retained institutional inbox and safeguards',async t=>{
 const db=openDb(':memory:'),ids=roles(db),app=await buildApp({db,cloudDir:root});t.after(async()=>{await app.close();db.close()});
 const call=(actor,method,url,payload)=>app.inject({method,url,headers:actor?{authorization:typeof actor==='string'?actor:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[actor]))}:{},...(payload===undefined?{}:{payload})});
 const retired=[['GET','/api/guardian/status'],['POST','/api/guardian/claim'],['POST','/api/guardian/login'],['GET','/api/guardian/me'],['GET','/api/guardian/summary'],['POST','/api/guardian/logout'],['GET','/api/guardian/notices/preferences'],['PUT','/api/guardian/notices/preferences'],['GET','/api/guardian/notices'],['POST','/api/guardian/notices/1/read'],['GET','/api/guardian/wechat/status'],['GET','/api/guardian/academic-permission'],['PUT','/api/guardian/academic-permission'],['GET','/api/guardian/academic-summary'],['GET','/api/guardian/student-protection'],['GET','/api/org/guardian/status'],['GET','/api/org/guardian-links'],['POST','/api/org/guardian-links'],['POST','/api/org/guardian-links/1/revoke'],['GET','/api/org/guardian-notices'],['GET','/api/org/guardian-notices/settings'],['PUT','/api/org/guardian-notices/settings'],['GET','/api/org/guardian-notices/recipients'],['POST','/api/org/guardian-notices'],['GET','/api/org/guardian-academic-permissions'],['PUT','/api/org/guardian-academic-permissions/1'],['GET','/api/org/guardian-academic-summary'],['GET','/api/admin/guardian-links/summary'],['GET','/api/admin/wechat-notify/status'],['GET','/api/org/notify-settings'],['PUT','/api/org/notify-settings'],['GET','/api/admin/mp-visitors'],['GET','/api/admin/mp-visitors/1'],['GET','/api/org/mp-notify'],['GET','/api/admin/wechat-mini']];
 for(const [method,url] of retired)for(const actor of [null,ids.platform,ids.manager,'Guardian '+crypto.randomBytes(32).toString('base64url')])assert.equal((await call(actor,method,url,method==='GET'?undefined:{})).statusCode,404,method+' '+url);
 for(const url of ['/guardian','/guardian/','/guardian/summary','/org/guardian-links','/org/guardian-notices','/admin/guardian-links','/org/notify-settings','/admin/wechat-notify','/org/guard%69an-links','/org/mp-notify','/admin/mp-visitors','/admin/wechat-mini','/admin/mp-v%69sitors']){const r=await call(null,'GET',url);assert.equal(r.statusCode,404,url);assert.doesNotMatch(r.headers['content-type']||'',/text\/html/);}
 for(const name of ['platform','manager','teacher','student']){
  const actor=ids[name],caps=capabilitiesFor(row(db,'SELECT * FROM users WHERE id=?',[actor]));assert.ok(!caps.some(x=>x.startsWith('guardian.')));
 }
 for(const path of ['/api/auth/me','/api/org/classes','/api/org/student-protection/me'])assert.equal((await call('Guardian '+crypto.randomBytes(32).toString('base64url'),'GET',path)).statusCode,401,path);
 const inbox=insertRow(db,'inbox_messages',{org_id:ids.org,user_id:ids.manager,title:'Institution inbox',body:'Fixture'});
 assert.equal((await call(ids.manager,'GET','/api/org/inbox-messages')).statusCode,200);assert.equal((await call(ids.manager,'PATCH','/api/org/inbox-messages/'+inbox+'/read',{})).statusCode,200);
 assert.equal((await call(ids.platform,'GET','/api/admin/inbox-messages')).statusCode,200);assert.equal((await call(ids.foreign,'GET','/api/org/inbox-messages')).json().total,0);
 assert.equal((await call(ids.student,'GET','/api/org/student-protection/me')).statusCode,200);
 for(const table of historicalTables)assert.equal(all(db,table).length,0,table);
});

test('v31 public-card protection trigger migration preserves old reason and isolates new institution-authorized revocation',async t=>{
 const fixture=legacyV31(path.join(root,'old31-public-trigger.sqlite')),{DatabaseSync}=await import('node:sqlite');
 const ids=fixture.actors,legacy=new DatabaseSync(fixture.file);
 const make=(db,owner,role,org,n,extra={})=>insertRow(db,'public_work_shares',{org_id:org,owner_id:owner,owner_role:role,work_id:n,revision_id:n,revision_number:1,snapshot_hash:sha('snapshot-'+n),card_hash:sha('card-'+n),title:'Synthetic card',public_content:1,guardian_permission:1,image_rights:1,copyright:1,status:'pending',...extra});
 const old=make(legacy,ids.student,'student',ids.org,7654321,{status:'revoked',revoked_at:'2026-01-01',revocation_reason:'学生公开分享监护许可已变更，须重新申请',revision:4});
 const untouched=row(legacy,'SELECT * FROM public_work_shares WHERE id=?',[old]);
 for(const name of ['safety_public_share_retire_insert','safety_public_share_retire_update'])assert.match(row(legacy,"SELECT sql FROM sqlite_master WHERE name=?",[name]).sql,/监护许可/);
 legacy.close();
 const db=openDb(fixture.file);t.after(()=>db.close());
 for(const name of ['safety_public_share_retire_insert','safety_public_share_retire_update']){
  const sql=row(db,"SELECT sql FROM sqlite_master WHERE name=?",[name]).sql;
  assert.match(sql,/机构授权/);assert.doesNotMatch(sql,/监护许可/);
 }
 assert.deepEqual(row(db,'SELECT * FROM public_work_shares WHERE id=?',[old]),untouched);
 const a=make(db,ids.student,'student',ids.org,7654322),teacher=make(db,ids.teacher,'teacher',ids.org,7654323),foreign=make(db,ids.student,'student',ids.other,7654324);
 insertRow(db,'student_safety_consents',{org_id:ids.org,student_id:ids.student,scope:'public_share',status:'granted',revision:1,verified_by:ids.manager,verified_ms:at,expires_ms:at+31536000000,updated_ms:at});
 const card=id=>row(db,'SELECT status,revocation_reason,revision FROM public_work_shares WHERE id=?',[id]);
 assert.equal(card(a).status,'revoked');assert.equal(card(a).revocation_reason,'学生公开分享机构授权需独立审核');assert.equal(card(a).revision,2);
 const b=make(db,ids.student,'student',ids.org,7654325,{status:'approved',reviewed_by:ids.manager,reviewed_at:'2026-01-01',token_digest:sha('issued'),issued_at:'2026-01-01',expires_at:'2099-01-01'});
 db.prepare("UPDATE student_safety_consents SET status='revoked',revoked_by=?,revoked_ms=?,updated_ms=?,revision=2 WHERE org_id=? AND student_id=? AND scope='public_share'").run(ids.manager,at+1000,at+1000,ids.org,ids.student);
 assert.equal(card(b).status,'revoked');assert.equal(card(b).revocation_reason,'学生公开分享机构授权已变更，须重新申请');assert.equal(card(b).revision,2);
 assert.equal(row(db,'SELECT token_digest FROM public_work_shares WHERE id=?',[b]).token_digest,null);
 assert.equal(card(teacher).status,'pending');assert.equal(card(foreign).status,'pending');
 assert.deepEqual(row(db,'SELECT * FROM public_work_shares WHERE id=?',[old]),untouched);
 const fresh=openDb(':memory:');try{for(const name of ['safety_public_share_retire_insert','safety_public_share_retire_update'])assert.match(row(fresh,"SELECT sql FROM sqlite_master WHERE name=?",[name]).sql,/机构授权/);}finally{fresh.close();}
});
