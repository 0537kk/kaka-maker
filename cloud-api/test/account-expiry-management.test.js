import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildApp } from '../src/app.js';
import { openDb, insertRow, row, run, CURRENT_SCHEMA_VERSION } from '../src/db.js';
import { signToken } from '../src/auth.js';

const FUTURE='2099-04-05T06:07:08.123Z', LATER='2099-05-06T00:00:00.000Z', PAST='2001-04-05T06:07:08.123Z';
const code=(r,status,error)=>{assert.equal(r.statusCode,status,r.body);assert.equal(r.json().error.code,error,r.body);};
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data;};
function temp(t) {const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-account-expiry-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'fixture.sqlite');}
async function fixture(t) {
 const db=openDb(':memory:');let seq=0;
 const org=(name)=>insertRow(db,'orgs',{name,code:name,seats_teacher:2,seats_student:1});
 const a=org('Fixture A'),b=org('Fixture B');
 const candidate=(role,org_id,status='active')=>({phone:'1399010'+String(++seq).padStart(4,'0'),name:'Expiry fixture '+seq,role,org_id,status,password:'Synthetic-Temp-Pw!2026'});
 const user=(role,org_id,status='active')=>insertRow(db,'users',{...(({password,...fields})=>fields)(candidate(role,org_id,status)),password_hash:'synthetic fixture'});
 const platform=user('platform_admin',null),otherPlatform=user('platform_admin',null),manager=user('org_admin',a),foreignManager=user('org_admin',b),teacher=user('teacher',a),student=user('student',a),foreignStudent=user('student',b);
 const app=await buildApp({db});t.after(async()=>{await app.close();db.close()});
 const get=id=>row(db,'SELECT * FROM users WHERE id=?',[id]);
 const token=id=>'Bearer '+signToken(get(id));
 const req=(actor,method,url,payload,authorization=token(actor))=>app.inject({method,url,...(payload===undefined?{}:{payload}),headers:{authorization}});
 return {db,app,a,b,platform,otherPlatform,manager,foreignManager,teacher,student,foreignStudent,candidate,user,get,token,req};
}

test('v16 migration adds nullable expiry only; no valid_until/package reinterpretation; repeated opens preserve all bytes/values',t=>{
 const file=temp(t);let db=openDb(file);
 const org=insertRow(db,'orgs',{name:'Legacy org'});
 const uid=insertRow(db,'users',{phone:'13990199991',name:'Legacy student',role:'student',org_id:org,status:'active',password_hash:'legacy synthetic',valid_until:'2000-01-01',package_expire_at:'2050-01-02'});
 const prior=row(db,'SELECT valid_until,package_expire_at,password_hash,status,token_version FROM users WHERE id=?',[uid]);
 db.exec('DROP TRIGGER IF EXISTS student_media_account_retire');
 if(db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='account_expires_at'))db.exec('ALTER TABLE users DROP COLUMN account_expires_at');
 db.exec('PRAGMA user_version=16');db.close();
 db=new DatabaseSync(file);assert.ok(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='account_expires_at'));db.close();
 db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
 assert.equal(row(db,'SELECT account_expires_at FROM users WHERE id=?',[uid]).account_expires_at,null);
 assert.deepEqual(row(db,'SELECT valid_until,package_expire_at,password_hash,status,token_version FROM users WHERE id=?',[uid]),prior);
 run(db,'UPDATE users SET account_expires_at=? WHERE id=?',[FUTURE,uid]);db.close();
 db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT account_expires_at FROM users WHERE id=?',[uid]).account_expires_at,FUTURE);
 assert.deepEqual(row(db,'SELECT valid_until,package_expire_at,password_hash,status,token_version FROM users WHERE id=?',[uid]),prior);db.close();
});

test('preexisting malformed v16 partial expiry is preserved, not silently reset to unlimited during upgrade',t=>{
 const file=temp(t);let db=openDb(file);
 const uid=insertRow(db,'users',{phone:'13990199992',name:'Legacy fixture admin',role:'platform_admin',status:'active',password_hash:'legacy synthetic'});
 if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='account_expires_at'))db.exec('ALTER TABLE users ADD COLUMN account_expires_at TEXT DEFAULT NULL');
 run(db,'UPDATE users SET account_expires_at=? WHERE id=?',['not-an-instant',uid]);db.exec('PRAGMA user_version=16');db.close();
 db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT account_expires_at FROM users WHERE id=?',[uid]).account_expires_at,'not-an-instant');db.close();
});

test('all normal CRUD and dedicated platform admin creation paths store independent UTC expiry and do not change package or seat semantics',async t=>{
 const f=await fixture(t);
 const created=data(await f.req(f.platform,'POST','/api/admin/users',{...f.candidate('teacher',f.a),account_expires_at:'2099-04-05T14:07:08.123+08:00',valid_until:'2000-01-01',package_expire_at:'2050-01-01'}),201);
 assert.equal(created.account_expires_at,FUTURE);assert.equal(created.valid_until,'2000-01-01');assert.equal(created.package_expire_at,'2050-01-01');
 const orgCreated=data(await f.req(f.manager,'POST','/api/org/accounts',{...f.candidate('teacher',f.a,'disabled'),account_expires_at:FUTURE}),201);assert.equal(orgCreated.account_expires_at,FUTURE);
 const pa=data(await f.req(f.platform,'POST','/api/admin/users',{...f.candidate('platform_admin',null),account_expires_at:FUTURE}),201);assert.equal(pa.account_expires_at,FUTURE);
 const oa=data(await f.req(f.platform,'POST','/api/admin/orgs/'+f.a+'/admins',{...f.candidate('org_admin',f.a),account_expires_at:FUTURE}),201);assert.equal(oa.account_expires_at,FUTURE);
 const quick=f.candidate('org_admin',null),newOrg=data(await f.req(f.platform,'POST','/api/admin/orgs',{name:'New org fixture',admin_phone:quick.phone,admin_name:quick.name,admin_password:'Synthetic-Temp-Pw!2026',admin_account_expires_at:FUTURE}),201);
 assert.equal(row(f.db,'SELECT account_expires_at FROM users WHERE org_id=? AND role=?',[newOrg.id,'org_admin']).account_expires_at,FUTURE);
 const unlimited=data(await f.req(f.platform,'POST','/api/admin/users',f.candidate('org_admin',f.a)),201);assert.equal(unlimited.account_expires_at,null);
 assert.equal(data(await f.req(f.platform,'GET','/api/admin/users/'+created.id)).account_expires_at,FUTURE);
 assert.equal(data(await f.req(f.manager,'GET','/api/org/accounts/'+orgCreated.id)).account_expires_at,FUTURE);
 const me=(await f.req(f.teacher,'GET','/api/auth/me')).json().user;assert.equal(me.account_expires_at,null);
});

test('malformed expiry fails BEFORE writes on each creation/update path; missing admin_phone cannot create implicit expiry',async t=>{
 const f=await fixture(t);const invalid=['','2027-02-29T00:00:00.000Z','2027-04-31T00:00:00Z','2027-01-01','2027-01-01T00:00:00','2027-01-01T24:00:00Z','2027-01-01T00:00:00+14:01','2027-01-01T00:00:00+24:00',' 2027-01-01T00:00:00Z',true,1,{},[]];
 for(const value of invalid) {
   code(await f.req(f.platform,'POST','/api/admin/users',{...f.candidate('org_admin',f.a),account_expires_at:value}),400,'account_expiry_invalid');
   code(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{account_expires_at:value}),400,'account_expiry_invalid');
 }
 assert.equal(f.get(f.student).account_expires_at,null);
 const quick=f.candidate('org_admin',null);
 code(await f.req(f.platform,'POST','/api/admin/orgs',{name:'Must not insert',admin_phone:quick.phone,admin_account_expires_at:''}),400,'account_expiry_invalid');
 assert.equal(row(f.db,'SELECT id FROM orgs WHERE name=?',['Must not insert']),undefined);
 code(await f.req(f.platform,'POST','/api/admin/orgs',{name:'No admin',admin_account_expires_at:FUTURE}),400,'account_expiry_invalid');
 code(await f.req(f.platform,'POST','/api/admin/orgs/'+f.a+'/admins',{...f.candidate('org_admin',f.a),account_expires_at:''}),400,'account_expiry_invalid');
 assert.equal(row(f.db,'SELECT id FROM users WHERE phone=?',[quick.phone]),undefined);
});

test('only explicitly authorized account managers may edit expiry; expiry mutation revokes the previous JWT, unchanged canonical input does not',async t=>{
 const f=await fixture(t);
 assert.equal((await f.req(f.teacher,'PUT','/api/org/accounts/'+f.student,{account_expires_at:FUTURE})).statusCode,403);
 assert.equal((await f.req(f.manager,'PUT','/api/org/accounts/'+f.foreignStudent,{account_expires_at:FUTURE})).statusCode,404);
 assert.ok([403,404].includes((await f.req(f.manager,'PUT','/api/org/accounts/'+f.manager,{account_expires_at:FUTURE})).statusCode));
 const old=f.token(f.student),version=f.get(f.student).token_version;
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{account_expires_at:FUTURE,valid_until:'2002-01-01',package_expire_at:'2003-01-01'}));
 assert.equal(f.get(f.student).token_version,version+1);
 code(await f.req(f.student,'GET','/api/auth/me',undefined,old),401,'session_revoked');
 const now=f.token(f.student);data(await f.req(f.manager,'PATCH','/api/org/accounts/'+f.student,{account_expires_at:'2099-04-05T14:07:08.123+08:00'}));assert.equal(f.get(f.student).token_version,version+1);
 assert.equal((await f.req(f.student,'GET','/api/auth/me',undefined,now)).statusCode,200);
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{account_expires_at:null}));
 assert.equal(f.get(f.student).token_version,version+2);assert.equal(f.get(f.student).account_expires_at,null);assert.equal(f.get(f.student).valid_until,'2002-01-01');assert.equal(f.get(f.student).package_expire_at,'2003-01-01');
});

test('permanent platform admin invariant protects last nonexpiring account, not merely a currently valid temporary backup',async t=>{
 const f=await fixture(t);
 data(await f.req(f.platform,'PUT','/api/admin/users/'+f.otherPlatform,{account_expires_at:FUTURE}));
 const before=f.get(f.platform);
 code(await f.req(f.platform,'PUT','/api/admin/users/'+f.platform,{account_expires_at:LATER}),409,'last_permanent_admin');
 assert.deepEqual(f.get(f.platform),before);
 code(await f.req(f.platform,'PUT','/api/admin/users/'+f.platform,{account_expires_at:PAST}),400,'self_lock');
 code(await f.req(f.otherPlatform,'DELETE','/api/admin/users/'+f.platform),409,'last_permanent_admin');
 code(await f.req(f.otherPlatform,'PUT','/api/admin/users/'+f.platform,{status:'disabled'}),409,'last_permanent_admin');
 code(await f.req(f.otherPlatform,'PUT','/api/admin/users/'+f.platform,{role:'org_admin',org_id:f.a}),409,'last_permanent_admin');
 data(await f.req(f.platform,'PUT','/api/admin/users/'+f.otherPlatform,{account_expires_at:null}));
 data(await f.req(f.platform,'PUT','/api/admin/users/'+f.platform,{account_expires_at:LATER}));
 assert.equal(f.get(f.platform).account_expires_at,LATER);assert.equal(f.get(f.otherPlatform).account_expires_at,null);
});

test('expiry denial or renewal never silently changes seat usage, old status, valid_until or package expiry; billing activation does not clear it',async t=>{
 const f=await fixture(t),oldToken=f.token(f.student);
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{account_expires_at:PAST,valid_until:'2099-01-01',package_expire_at:'2000-01-01'}));
 code(await f.req(f.student,'GET','/api/auth/me',undefined,oldToken),401,'session_revoked');
 assert.throws(()=>f.token(f.student),error=>error.code==='account_expired');
 assert.equal(f.get(f.student).status,'active');
 code(await f.req(f.manager,'POST','/api/org/accounts',f.candidate('student',f.a)),409,'seat_limit_reached');
 const order=data(await f.req(f.manager,'POST','/api/org/accounts/'+f.student+'/activate',{months:1}));assert.equal(order.account.account_expires_at,PAST);
 assert.equal(f.get(f.student).account_expires_at,PAST);
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{status:'disabled'}));
 assert.equal(data(await f.req(f.manager,'POST','/api/org/accounts',f.candidate('student',f.a)),201).account_expires_at,null);
});

test('expiry change retires exactly the affected actor handoffs and child guardian sessions; lapsed author links cannot revive',async t=>{
 const f=await fixture(t),at=Date.now()-1000;
 const handoff=(issuer,user,unique)=>insertRow(f.db,'handoffs',{token:'handoff-fixture-'+unique,user_id:user,issued_by:issuer,user_token_version:0,meeting_id:123,used:0,expires_at:FUTURE});
 const incoming=handoff(f.teacher,f.student,1),outgoing=handoff(f.teacher,f.foreignStudent,2),unrelated=handoff(f.foreignManager,f.foreignStudent,3);
 const session=(org,student,issuer,suffix)=>{
   const link_id=insertRow(f.db,'guardian_links',{org_id:org,student_id:student,issued_by:issuer,relationship:'parent',scope:'learning_summary',consent_verified:1,status:'active',created_ms:at,invite_expires_ms:at+1000,claimed_ms:at});
   const account_id=insertRow(f.db,'guardian_accounts',{link_id,login_digest:'login-expiry-'+suffix,password_hash:'synthetic fixture',created_ms:at,consent_scope:'learning_summary'});
   return insertRow(f.db,'guardian_sessions',{account_id,link_id,token_digest:'guardian-expiry-'+suffix,issued_ms:at,expires_ms:at+3600000});
 };
 const ownSession=session(f.a,f.student,f.manager,'own'),otherSession=session(f.b,f.foreignStudent,f.foreignManager,'foreign');
 const share=(org,owner,unique)=>insertRow(f.db,'public_work_shares',{org_id:org,owner_id:owner,owner_role:'student',work_id:unique,revision_id:unique,revision_number:1,snapshot_hash:'a'.repeat(64),card_hash:'b'.repeat(64),title:'Synthetic public card',public_content:1,guardian_permission:1,image_rights:1,copyright:1,status:'approved',reviewed_at:'2025-01-01',reviewed_by:f.manager,token_digest:'public-expiry-'+unique,issued_at:'2025-01-01',expires_at:FUTURE});
 const ownShare=share(f.a,f.student,123401),foreignShare=share(f.b,f.foreignStudent,123402);
 const used=id=>row(f.db,'SELECT used FROM handoffs WHERE id=?',[id]).used;
 const guardian=id=>row(f.db,'SELECT * FROM guardian_sessions WHERE id=?',[id]);
 const card=id=>row(f.db,'SELECT * FROM public_work_shares WHERE id=?',[id]);
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{account_expires_at:FUTURE}));
 assert.equal(used(incoming),1);assert.equal(used(outgoing),0);assert.equal(used(unrelated),0);
 assert.ok(guardian(ownSession).revoked_ms>=at);assert.equal(guardian(otherSession).revoked_ms,null);
 assert.equal(card(ownShare).status,'approved');assert.equal(card(foreignShare).status,'approved');
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{account_expires_at:FUTURE}));
 assert.equal(used(outgoing),1);assert.equal(used(unrelated),0);
 // Natural expiry has no background write; renewal must invalidate old bearer.
 run(f.db,'UPDATE users SET account_expires_at=? WHERE id=?',[PAST,f.student]);
 const before=card(ownShare);
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{account_expires_at:LATER}));
 const after=card(ownShare);
 assert.equal(after.status,'revoked');assert.equal(after.token_digest,null);assert.equal(after.revision,before.revision+1);
 assert.equal(after.reviewed_at,before.reviewed_at);assert.equal(after.issued_at,before.issued_at);
 assert.equal(card(foreignShare).status,'approved');assert.equal(guardian(otherSession).revoked_ms,null);
});
