import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-batch-'));
for(const k of Object.keys(process.env))if(k.startsWith('KAKA_'))delete process.env[k];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'local.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex')});
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {openDb,insertRow,row,run,CURRENT_SCHEMA_VERSION}=await import('../src/db.js');
const {signToken,verifyPassword}=await import('../src/auth.js');
const {buildApp}=await import('../src/app.js');
const BASE='/api/org/account-batches',ADMIN='/api/admin/account-batches',pw='Fixture-Only-Pw!2',pw2='Fixture-Only-Pw!3',future='2099-12-31T00:00:00.000Z';
async function fixture(t){
 const db=openDb(':memory:');const orgId=insertRow(db,'orgs',{name:'Synthetic institution',seats_teacher:2,seats_student:2,status:'active'}),other=insertRow(db,'orgs',{name:'Other synthetic',seats_teacher:10,seats_student:10,status:'active'});
 let n=0;const user=(role,org_id,status='active')=>{const id=insertRow(db,'users',{phone:'1398800'+String(++n).padStart(4,'0'),name:'Fixture '+n,role,org_id,status,password_hash:'fixture'});return row(db,'SELECT * FROM users WHERE id=?',[id]);};
 const manager=user('org_admin',orgId),platform=user('platform_admin',null),teacher=user('teacher',orgId),student=user('student',orgId),foreign=user('student',other);
 const cls=insertRow(db,'classes',{org_id:orgId,name:'Fixture class',teacher_id:teacher.id,status:'active',revision:1}),crossClass=insertRow(db,'classes',{org_id:other,name:'Foreign class',status:'active',revision:1});
 const app=await buildApp({db,cloudDir:path.join(tmp,'cloud')});t.after(async()=>{await app.close();db.close()});
 const call=(who,method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+(typeof who==='string'?who:signToken(who))}});
 const preview=(who,body,base=BASE)=>call(who,'POST',base+'/preview',body);
 const commit=(who,body,token,extra={},base=BASE)=>call(who,'POST',base+'/commit',{...body,preview_token:token,request_id:'fixture_batch_123456',confirm:true,...extra});
 return {db,orgId,other,manager,platform,teacher,student,foreign,cls,crossClass,call,preview,commit};
}
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data;};
const err=(r,status,code)=>{assert.equal(r.statusCode,status,r.body);assert.equal(r.json().error.code,code,r.body);};
const create=(entries)=>({operation:'create',rows:entries});
const cand=(phone,role='student')=>({phone,name:'New synthetic student',role,account_expires_at:future});

test('CSV preview is read-only with row-level duplicate, role, expiry and whole-batch seat checks',async t=>{
 const f=await fixture(t),before=row(f.db,'SELECT COUNT(*) n FROM users').n;
 const csv='phone,name,role,account_expires_at\r\n13988009901,"Test, Name",student,2099-12-31T08:00:00+08:00\r\n13988009901,Duplicate,student,\r\n13988009902,Forbidden,org_admin,\r\n13988009903,Bad Date,student,2027-02-29T00:00:00Z\r\n';
 const p=data(await f.preview(f.manager,{operation:'create',format:'csv',file_base64:Buffer.from(csv).toString('base64')}));
 assert.equal(p.valid,false);assert.equal(p.preview_token,null);assert.equal(p.total,4);assert.ok(p.rows.every(r=>r.status==='error'));assert.ok(p.rows.some(r=>r.errors.some(e=>e.code==='duplicate_phone')));
 const cap=data(await f.preview(f.manager,create([cand('13988009910'),cand('13988009911')])));
 assert.equal(cap.valid,false);assert.ok(cap.rows.some(r=>r.errors.some(e=>e.code==='seat_limit_reached')));
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM users').n,before);
 const cross=data(await f.preview(f.manager,create([cand(f.foreign.phone)])));
 assert.equal(cross.valid,false);assert.equal(cross.rows[0].errors[0].code,'phone_taken');
 assert.equal(JSON.stringify(cross).includes(f.foreign.name),false);
 assert.equal((await f.preview(f.teacher,create([cand('13988009912')]))).statusCode,403);
});
test('explicit per-row strong temporary passwords, canonical expiry, all-or-none and durable request idempotency',async t=>{
 const f=await fixture(t),body=create([cand('13988009920','student'),cand('13988009921','teacher')]);
 const p=data(await f.preview(f.manager,body));assert.equal(p.valid,true);assert.ok(p.preview_token&&p.counts.ready===2);
 const same=[{row:2,password:pw},{row:3,password:pw}];
 err(await f.commit(f.manager,body,p.preview_token,{temporary_passwords:same}),400,'invalid_temporary_passwords');
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM users WHERE phone IN ('13988009920','13988009921')").n,0);
 const passwords=[{row:2,password:pw},{row:3,password:pw2}];
 const result=data(await f.commit(f.manager,body,p.preview_token,{temporary_passwords:passwords}),201);
 assert.equal(result.counts.created,2);assert.equal(result.rows.length,2);
 for(const [phone,password] of [['13988009920',pw],['13988009921',pw2]]){
   const r=row(f.db,'SELECT * FROM users WHERE phone=?',[phone]);assert.equal(r.must_change_password,1);assert.equal(r.account_expires_at,future);assert.ok(verifyPassword(password,r.password_hash));
 }
 const replay=data(await f.commit(f.manager,body,p.preview_token,{temporary_passwords:passwords}),200);assert.deepEqual(replay,result);
 err(await f.commit(f.manager,body,p.preview_token,{temporary_passwords:[{row:2,password:pw2},{row:3,password:pw}]}),409,'idempotency_conflict');
 assert.equal(JSON.stringify(result).includes(pw),false);
 assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM account_batch_receipts').all()).includes(pw),false);
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM permission_audit_logs WHERE action='account.batch.create'").n,1);
});
test('stale preview and invalid rows abort all; scope cannot be changed; platform only explicit one existing institution',async t=>{
 const f=await fixture(t),body=create([cand('13988009930','teacher')]);const token=data(await f.preview(f.manager,body)).preview_token;
 run(f.db,'UPDATE orgs SET seats_teacher=1 WHERE id=?',[f.orgId]);
 err(await f.commit(f.manager,body,token,{temporary_passwords:[{row:2,password:pw}]}),409,'preview_stale');
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM users WHERE phone='13988009930'").n,0);
 assert.equal((await f.preview(f.manager,{...body,org_id:f.other})).statusCode,400);
 assert.equal((await f.preview(f.platform,body,ADMIN)).statusCode,400);
 const admin=data(await f.preview(f.platform,{...body,org_id:f.other},ADMIN));assert.equal(admin.valid,true);
 err(await f.commit(f.platform,{...body,org_id:f.orgId},admin.preview_token,{temporary_passwords:[{row:2,password:pw}]},ADMIN),409,'preview_stale');
});
test('batch class add never moves old membership; renew and disable preserve records and retire sessions; no cross-role or cross-tenant rows',async t=>{
 const f=await fixture(t);
 const bad={operation:'assign_class',rows:[{user_id:f.student.id,class_id:f.cls},{user_id:f.foreign.id,class_id:f.cls}]};
 const invalid=data(await f.preview(f.manager,bad));assert.equal(invalid.valid,false);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM class_members').n,0);
 const assign={operation:'assign_class',rows:[{user_id:f.student.id,class_id:f.cls}]};
 const a=data(await f.preview(f.manager,assign));assert.equal(a.valid,true);assert.equal(data(await f.commit(f.manager,assign,a.preview_token,{request_id:'batch_class_fixture_1'}),201).counts.updated,1);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM class_members').n,1);
 const repeat=data(await f.preview(f.manager,assign));assert.equal(repeat.rows[0].status,'unchanged');
 const renew={operation:'renew_account_expiry',rows:[{user_id:f.student.id,account_expires_at:future}]};
 const r=data(await f.preview(f.manager,renew)),old=signToken(f.student);assert.equal(data(await f.commit(f.manager,renew,r.preview_token,{request_id:'batch_expiry_fixture_1'}),201).counts.updated,1);
 err(await f.call(old,'GET','/api/auth/me'),401,'session_revoked');
 const after=row(f.db,'SELECT * FROM users WHERE id=?',[f.student.id]);assert.equal(after.account_expires_at,future);assert.equal(after.package_id,f.student.package_id);
 const disable={operation:'disable',rows:[{user_id:f.student.id}]},d=data(await f.preview(f.manager,disable));assert.equal(data(await f.commit(f.manager,disable,d.preview_token,{request_id:'batch_disable_fixture'}),201).counts.updated,1);
 assert.equal(row(f.db,'SELECT status FROM users WHERE id=?',[f.student.id]).status,'disabled');assert.equal(row(f.db,'SELECT COUNT(*) n FROM class_members').n,1);
 assert.equal((await f.preview(f.platform,{...assign,org_id:f.orgId},ADMIN)).statusCode,403);
 assert.equal((await f.call(f.platform,'GET',ADMIN+'/template?operation=assign_class&format=xlsx')).statusCode,403);
 const notOwner=data(await f.preview(f.manager,{operation:'disable',rows:[{user_id:f.foreign.id},{user_id:f.manager.id}]}));assert.equal(notOwner.valid,false);
});

test('xlsx template/export are authorized private attachments; imported workbook accepted, export excludes credentials and other institutions',async t=>{
 const f=await fixture(t),{writeAccountSheet,ACCOUNT_SHEET_HEADERS}=await import('../src/account-sheet.js');
 const template=await f.call(f.manager,'GET',BASE+'/template?operation=create&format=xlsx');assert.equal(template.statusCode,200);assert.match(template.headers['content-disposition'],/attachment/);assert.equal(template.rawPayload.readUInt32LE(0),0x04034b50);
 const file=writeAccountSheet('xlsx',ACCOUNT_SHEET_HEADERS.create,[['13988009941','Synthetic student','student','']]);
 const body={operation:'create',format:'xlsx',file_base64:file.toString('base64')},p=data(await f.preview(f.manager,body));
 assert.equal(p.valid,true);assert.equal(p.rows[0].account_expires_at,null);
 const out=await f.commit(f.manager,body,p.preview_token,{request_id:'xlsx_create_fixture',temporary_passwords:[{row:2,password:pw}]});assert.equal(out.statusCode,201,out.body);
 const csv=await f.call(f.manager,'GET',BASE+'/export?format=csv&status=all');assert.equal(csv.statusCode,200);assert.match(csv.headers['cache-control'],/no-store/);
 assert.ok(csv.body.includes('13988009941'));assert.equal(csv.body.includes(f.foreign.phone),false);assert.doesNotMatch(csv.body,/password|hash|token_digest|secret/i);
 assert.equal(csv.body.includes(pw),false);
 const xlsx=await f.call(f.platform,'GET',ADMIN+'/export?org_id='+f.orgId+'&format=xlsx');assert.equal(xlsx.statusCode,200);assert.equal(xlsx.rawPayload.readUInt32LE(0),0x04034b50);
 assert.equal((await f.call(f.teacher,'GET',BASE+'/export?format=csv')).statusCode,403);
 assert.equal((await f.call(f.manager,'GET',BASE+'/export?org_id='+f.other+'&format=csv')).statusCode,400);
});
test('forged/expired previews, stale simultaneous capacity reservations and same-key retries have no partial writes',async t=>{
 const f=await fixture(t),start=Date.now();let clock=start;t.mock.method(Date,'now',()=>clock);
 const a=create([cand('13988009950')]),b=create([cand('13988009951')]);
 const pa=data(await f.preview(f.manager,a)),pb=data(await f.preview(f.manager,b));
 const paPwd={request_id:'batch_concurrent_a',temporary_passwords:[{row:2,password:pw}]};
 const pbPwd={request_id:'batch_concurrent_b',temporary_passwords:[{row:2,password:pw2}]};
 err(await f.commit(f.manager,a,pa.preview_token.slice(0,-1)+(pa.preview_token.endsWith('a')?'b':'a'),paPwd),409,'preview_stale');
 const results=await Promise.all([f.commit(f.manager,a,pa.preview_token,paPwd),f.commit(f.manager,b,pb.preview_token,pbPwd)]);
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[201,409]);assert.equal(row(f.db,"SELECT COUNT(*) n FROM users WHERE phone IN ('13988009950','13988009951')").n,1);
 const winner=results[0].statusCode===201?[a,pa,paPwd]:[b,pb,pbPwd];
 clock=start+600001;const replay=await f.commit(f.manager,winner[0],winner[1].preview_token,winner[2]);assert.equal(replay.statusCode,200);
 const c=create([cand('13988009952','teacher')]),p=data(await f.preview(f.manager,c));clock+=600001;
 err(await f.commit(f.manager,c,p.preview_token,{request_id:'expired_batch_fixture',temporary_passwords:[{row:2,password:pw}]}),409,'preview_stale');
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM users WHERE phone='13988009952'").n,0);
});
test('v20 migration adds receipt table without inferring jobs or altering existing account',()=>{
 const file=path.join(tmp,'migration-v20.sqlite');let db=openDb(file);
 const org=insertRow(db,'orgs',{name:'Legacy org'}),id=insertRow(db,'users',{name:'Legacy teacher',phone:'13976541215',role:'teacher',org_id:org,password_hash:'legacy fixture',must_change_password:0});
 const before=row(db,'SELECT * FROM users WHERE id=?',[id]);
 db.exec('DROP TABLE account_batch_receipts; PRAGMA user_version=21');db.close();
 db=openDb(file);try{assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.deepEqual(row(db,'SELECT * FROM users WHERE id=?',[id]),before);assert.equal(row(db,'SELECT COUNT(*) n FROM account_batch_receipts').n,0);}finally{db.close();}
});

test('target identity changed after preview is rejected and disabled-account public/guardian credentials never revive on re-enable',async t=>{
 const f=await fixture(t),at=Date.now()-1000;
 const body={operation:'disable',rows:[{user_id:f.student.id}]};
 const old=data(await f.preview(f.manager,body));
 run(f.db,'UPDATE users SET name=? WHERE id=?',['Renamed fixture',f.student.id]);
 err(await f.commit(f.manager,body,old.preview_token,{request_id:'old_target_fixture'}),409,'preview_stale');
 const link_id=insertRow(f.db,'guardian_links',{org_id:f.orgId,student_id:f.student.id,issued_by:f.manager.id,relationship:'parent',scope:'learning_summary',consent_verified:1,status:'active',created_ms:at,invite_expires_ms:at+1000,claimed_ms:at});
 const account_id=insertRow(f.db,'guardian_accounts',{link_id,login_digest:'guardian-login-fixture',password_hash:'synthetic fixture',created_ms:at,consent_scope:'learning_summary'});
 const session=insertRow(f.db,'guardian_sessions',{account_id,link_id,token_digest:'guardian-session-fixture',issued_ms:at,expires_ms:at+3600000});
 const share=(user,id)=>insertRow(f.db,'public_work_shares',{org_id:f.orgId,owner_id:user.id,owner_role:user.role,work_id:id,revision_id:id,revision_number:1,snapshot_hash:'a'.repeat(64),card_hash:'b'.repeat(64),title:'Fixture public card',public_content:1,guardian_permission:1,image_rights:1,copyright:1,status:'approved',reviewed_at:'2026-01-01',reviewed_by:f.manager.id,token_digest:'fixture-share-'+id,issued_at:'2026-01-01',expires_at:future});
 const first=share(f.student,50123),second=share(f.teacher,50124);
 const latest=data(await f.preview(f.manager,body));assert.equal(data(await f.commit(f.manager,body,latest.preview_token,{request_id:'new_target_fixture'}),201).counts.updated,1);
 assert.ok(row(f.db,'SELECT revoked_ms FROM guardian_sessions WHERE id=?',[session]).revoked_ms>=at);
 // Existing trigger preserves the retired token digest for immutable history;
 // a revoked share cannot be re-issued or become public again.
 assert.equal(row(f.db,'SELECT status FROM public_work_shares WHERE id=?',[first]).status,'revoked');
 assert.equal((await f.call(f.manager,'PUT','/api/org/accounts/'+f.student.id,{status:'active'})).statusCode,200);
 assert.equal(row(f.db,'SELECT status FROM guardian_links WHERE id=?',[link_id]).status,'revoked');
 assert.equal(row(f.db,'SELECT status FROM public_work_shares WHERE id=?',[first]).status,'revoked');
 assert.equal((await f.call(f.manager,'PUT','/api/org/accounts/'+f.teacher.id,{status:'disabled'})).statusCode,200);
 assert.equal(row(f.db,'SELECT status FROM public_work_shares WHERE id=?',[second]).status,'revoked');
});
