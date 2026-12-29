import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, insertRow, row, rows, run, CURRENT_SCHEMA_VERSION } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth.js';

const code=(r,status,error)=>{assert.equal(r.statusCode,status,r.body);assert.equal(r.json().error.code,error,r.body);};
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data;};
async function fixture(t) {
 const db=openDb(':memory:');let seq=0;
 const org=(n)=>insertRow(db,'orgs',{name:n,code:n,balance_points:100,seats_teacher:5,seats_student:5});
 const a=org('Package A'),b=org('Package B');
 const user=(role,org_id,status='active',extra={})=>insertRow(db,'users',{phone:'1399020'+String(++seq).padStart(4,'0'),name:'Package fixture '+seq,role,org_id,status,password_hash:'synthetic fixture',...extra});
 const admin=user('platform_admin',null),manager=user('org_admin',a),otherManager=user('org_admin',a),foreignManager=user('org_admin',b);
 const pkg=(id,name='Fixture package',opts={})=>insertRow(db,'billing_packages',{org_id:id,name,monthly_points:10,monthly_price:2.5,active:1,...opts});
 const p=pkg(a),q=pkg(a,'Second package',{monthly_points:15,monthly_price:3}),foreignPkg=pkg(b,'Foreign package');
 const student=user('student',a,'active',{package_id:p,package_expire_at:'2099-01-31',valid_until:'2001-01-01',account_expires_at:'2099-10-01T00:00:00.000Z'});
 const otherStudent=user('student',a),foreignStudent=user('student',b);
 const app=await buildApp({db});t.after(async()=>{await app.close();db.close()});
 const get=id=>row(db,'SELECT * FROM users WHERE id=?',[id]);
 const req=(actor,method,url,payload)=>app.inject({method,url,...(payload===undefined?{}:{payload}),headers:{authorization:'Bearer '+signToken(get(actor))}});
 const activate=(actor,uid,b)=>req(actor,'POST','/api/org/accounts/'+uid+'/activate',b);
 const balance=id=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[id]).balance_points;
 const grants=(id)=>rows(db,"SELECT * FROM point_ledger WHERE ref_type='student_order' AND ref_id=?",[id]);
 return {db,a,b,admin,manager,otherManager,foreignManager,p,q,foreignPkg,student,otherStudent,foreignStudent,user,pkg,get,req,activate,balance,grants};
}

test('renewal preserves unexpired date plus calendar month clamp, independent account/legacy dates, and one exact grant receipt',async t=>{
 const f=await fixture(t);
 const first=data(await f.activate(f.manager,f.student,{package_id:f.p,months:1,kind:'package',request_id:'renewal-fixture-0001'}));
 assert.equal(first.account.package_expire_at,'2099-02-28');assert.equal(first.account.valid_until,'2001-01-01');assert.equal(first.account.account_expires_at,'2099-10-01T00:00:00.000Z');
 assert.equal(first.order.package_expire_before,'2099-01-31');assert.equal(first.order.package_expire_after,'2099-02-28');assert.equal(first.order.granted_points,10);assert.equal(first.granted_points,10);
 assert.equal(f.balance(f.a),110);assert.equal(f.grants(first.order.id).length,1);
 const second=data(await f.activate(f.manager,f.student,{package_id:f.p,months:1,kind:'package',request_id:'renewal-fixture-0001'}));
 assert.equal(second.idempotent,true);assert.equal(second.order.id,first.order.id);assert.equal(second.granted_points,10);assert.equal(f.balance(f.a),110);
 code(await f.activate(f.manager,f.student,{package_id:f.p,months:2,kind:'package',request_id:'renewal-fixture-0001'}),409,'student_order_request_conflict');
 assert.equal(f.get(f.student).package_expire_at,'2099-02-28');
 const activated=data(await f.req(f.manager,'POST','/api/org/student-orders/'+first.order.id+'/activate',{}));
 assert.equal(activated.idempotent,true);assert.equal(activated.granted_points,10);assert.equal(f.grants(first.order.id).length,1);
});

test('booster grants to org once and never modifies any user field, even with malformed historical expiry; combo grants once',async t=>{
 const f=await fixture(t);
 run(f.db,'UPDATE users SET package_expire_at=? WHERE id=?',['old malformed date',f.student]);
 const before=f.get(f.student);
 const out=data(await f.activate(f.manager,f.student,{package_id:f.q,months:2,kind:'booster',request_id:'booster-fixture-0001'}));
 assert.deepEqual(f.get(f.student),before);assert.equal(out.granted_points,30);assert.equal(f.grants(out.order.id)[0].kind,'booster_grant');
 assert.equal(out.order.package_expire_before,'old malformed date');assert.equal(out.order.package_expire_after,'old malformed date');assert.equal(f.balance(f.a),130);
 code(await f.activate(f.manager,f.student,{package_id:f.q,months:1,kind:'package'}),409,'package_expiry_invalid');
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{package_expire_at:'2096-01-31'}));
 const combo=data(await f.activate(f.manager,f.student,{package_id:f.q,months:1,kind:'combo'}));
 assert.equal(combo.account.package_expire_at,'2096-02-29');assert.equal(combo.granted_points,15);assert.equal(f.grants(combo.order.id).length,1);assert.equal(f.balance(f.a),145);
});

test('explicit package required for grant; omitted package retains historical date and zero points; inactive package cannot be renewed',async t=>{
 const f=await fixture(t),before=f.get(f.student);
 const noPkg=data(await f.activate(f.manager,f.student,{months:1}));
 assert.equal(noPkg.granted_points,0);assert.equal(noPkg.account.package_id,before.package_id);assert.equal(noPkg.account.package_expire_at,before.package_expire_at);
 assert.equal(noPkg.account.valid_until,before.valid_until);assert.equal(f.balance(f.a),100);
 run(f.db,'UPDATE billing_packages SET active=0 WHERE id=?',[f.p]);
 code(await f.activate(f.manager,f.student,{package_id:f.p,months:1}),409,'package_unavailable');
 code(await f.activate(f.manager,f.student,{package_id:f.foreignPkg,months:1}),400,'invalid_package');
});

test('package native DTO enforces known logical model IDs, explicit empty/null, scoped immutable ownership and referenced-delete guard',async t=>{
 const f=await fixture(t);
 const pathA='/api/org/billing-packages',pathP='/api/admin/billing-packages';
 const options=data(await f.req(f.manager,'GET',pathA+'/model-options'));
 assert.ok(options.some(x=>x.id==='kaka-code'));assert.ok(options.some(x=>x.id==='kaka-asr'));assert.ok(!options.some(x=>x.id==='kaka-local'));
 assert.equal((await f.req(f.student,'GET',pathA+'/model-options')).statusCode,403);
 const p=data(await f.req(f.manager,'POST',pathA,{name:'Restricted',monthly_points:2,monthly_price:1.2,allowed_models:['kaka-code','kaka-asr']}),201);
 assert.deepEqual(p.allowed_models,['kaka-code','kaka-asr']);assert.equal(p.allowed_models_valid,true);
 assert.deepEqual(data(await f.req(f.manager,'GET',pathA+'/'+p.id)).allowed_models,p.allowed_models);
 assert.deepEqual(data(await f.req(f.admin,'GET',pathP+'/'+p.id)).allowed_models,p.allowed_models);
 assert.equal(data(await f.req(f.manager,'PUT',pathA+'/'+p.id,{allowed_models:null})).allowed_models,null);
 assert.deepEqual(data(await f.req(f.admin,'PUT',pathP+'/'+p.id,{allowed_models:[]})).allowed_models,[]);
 for(const invalid of [['kaka-local'],['not-a-known-model'],['kaka-code','kaka-code'],'[]',[1],{},[null]]) {
   code(await f.req(f.manager,'PUT',pathA+'/'+p.id,{allowed_models:invalid}),400,'invalid_allowed_models');
 }
 run(f.db,'UPDATE billing_packages SET allowed_models=? WHERE id=?',['unsafe malformed',p.id]);
 const legacy=data(await f.req(f.admin,'GET',pathP+'/'+p.id));assert.deepEqual(legacy.allowed_models,[]);assert.equal(legacy.allowed_models_valid,false);
 data(await f.req(f.admin,'PUT',pathP+'/'+p.id,{allowed_models:null}));assert.equal(row(f.db,'SELECT allowed_models FROM billing_packages WHERE id=?',[p.id]).allowed_models,null);
 code(await f.req(f.admin,'PUT',pathP+'/'+p.id,{org_id:f.b}),409,'package_org_immutable');
 code(await f.req(f.admin,'DELETE',pathP+'/'+f.p),409,'package_in_use');
 assert.equal((await f.req(f.foreignManager,'GET',pathA+'/'+p.id)).statusCode,404);
 const ordinary=data(await f.req(f.manager,'GET','/api/org/accounts/'+f.student));assert.equal(ordinary.allowed_models_valid,undefined);
});

test('malformed prices/points/months or huge grants fail before any order or balance mutation',async t=>{
 const f=await fixture(t);
 for(const bad of [-1,0.5,'1',true,null,Number.MAX_SAFE_INTEGER+1]) {
   code(await f.req(f.manager,'POST','/api/org/billing-packages',{name:'Invalid',monthly_points:bad}),400,'invalid_points');
 }
 for(const bad of [-1,0.001,'1',true,null]) {
   code(await f.req(f.admin,'POST','/api/admin/billing-packages',{org_id:f.a,name:'Invalid',monthly_price:bad}),400,'invalid_price');
 }
 for(const bad of [0,-1,1.5,'1',true,null,37]) {
   code(await f.activate(f.manager,f.student,{package_id:f.p,months:bad}),400,'invalid_months');
 }
 code(await f.activate(f.manager,f.student,{package_id:f.p,months:1,amount:1.001}),400,'invalid_amount');
 run(f.db,'UPDATE billing_packages SET monthly_points=? WHERE id=?',[Number.MAX_SAFE_INTEGER,f.p]);
 code(await f.activate(f.manager,f.student,{package_id:f.p,months:2}),409,'package_points_overflow');
 assert.equal(f.balance(f.a),100);assert.equal(row(f.db,'SELECT COUNT(*) n FROM student_orders').n,0);
});

test('batch creation stable request is actor/org/type-scoped and survives delete without creating a second batch',async t=>{
 const f=await fixture(t);
 const path='/api/org/student-orders',intent={student_ids:[f.student,f.otherStudent],package_id:f.p,months:1,kind:'package',request_id:'batch-fixture-0001'};
 const first=await f.req(f.manager,'POST',path,intent);assert.equal(first.statusCode,201,first.body);
 const a=first.json();assert.equal(a.orders.length,2);assert.equal(a.unified_activation,false);
 const replay=await f.req(f.manager,'POST',path,{...intent,student_ids:[f.otherStudent,f.student]});assert.equal(replay.statusCode,201,replay.body);
 assert.deepEqual(replay.json().orders.map(x=>x.id),a.orders.map(x=>x.id));assert.equal(replay.json().idempotent,true);
 code(await f.req(f.manager,'POST',path,{...intent,months:2}),409,'student_order_request_conflict');
 const other=await f.req(f.otherManager,'POST',path,intent);assert.equal(other.statusCode,201,other.body);assert.notDeepEqual(other.json().orders.map(x=>x.id),a.orders.map(x=>x.id));
 assert.equal((await f.req(f.manager,'DELETE',path+'/'+a.orders[0].id)).statusCode,200);
 code(await f.req(f.manager,'POST',path,intent),409,'student_order_receipt_unavailable');
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM student_orders').n,3);
});

test('unified batch activation is atomic and replay does not double grant or extend',async t=>{
 const f=await fixture(t);
 run(f.db,'INSERT INTO account_policies(org_id,unified_activation) VALUES (?,1)',[f.a]);
 const body={student_ids:[f.student,f.otherStudent],package_id:f.p,months:1,request_id:'unified-fixture-0001'};
 const r=await f.req(f.manager,'POST','/api/org/student-orders',body);assert.equal(r.statusCode,201,r.body);
 assert.equal(r.json().unified_activation,true);assert.equal(r.json().orders.length,2);assert.equal(f.balance(f.a),120);
 const expiry=f.get(f.student).package_expire_at,ids=r.json().orders.map(o=>o.id);
 const replay=await f.req(f.manager,'POST','/api/org/student-orders',body);assert.equal(replay.statusCode,201,replay.body);
 assert.equal(replay.json().idempotent,true);assert.deepEqual(replay.json().orders.map(o=>o.id),ids);assert.equal(f.balance(f.a),120);assert.equal(f.get(f.student).package_expire_at,expiry);
});

test('explicit direct account date/package correction validates real Beijing calendar day and tenant, without grants or touching independent dates',async t=>{
 const f=await fixture(t);
 code(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{package_expire_at:'2027-02-29'}),400,'package_expiry_invalid');
 code(await f.req(f.admin,'PUT','/api/admin/users/'+f.student,{package_expire_at:'2027-01-01T00:00:00Z'}),400,'package_expiry_invalid');
 code(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{package_id:f.foreignPkg}),400,'invalid_package');
 data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{package_expire_at:'2096-02-29',package_id:f.q}));
 assert.equal(f.get(f.student).package_id,f.q);assert.equal(f.get(f.student).package_expire_at,'2096-02-29');assert.equal(f.get(f.student).valid_until,'2001-01-01');assert.equal(f.get(f.student).account_expires_at,'2099-10-01T00:00:00.000Z');assert.equal(f.balance(f.a),100);
 data(await f.req(f.admin,'PATCH','/api/admin/users/'+f.student,{package_expire_at:null}));
 assert.equal(f.get(f.student).package_expire_at,null);assert.equal(f.get(f.student).package_id,f.q);
});

test('v17 migration adds null model list and actual grant receipt fields without guessing old history; repeat opens retain records',t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-package-migration-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const file=path.join(d,'fixture.sqlite');
 let db=openDb(file);
 const org=insertRow(db,'orgs',{name:'Legacy package org',balance_points:77});
 const pkg=insertRow(db,'billing_packages',{org_id:org,name:'Legacy package',features_json:'["kaka-chat"]',monthly_points:8});
 const uid=insertRow(db,'users',{name:'Legacy student',phone:'13990299999',password_hash:'fixture',role:'student',org_id:org,package_id:pkg,package_expire_at:'2099-02-28',valid_until:'2001-01-01'});
 const ord=insertRow(db,'student_orders',{org_id:org,student_id:uid,package_id:pkg,status:'activated',months:1});
 for(const [table,fields] of [['billing_packages',['allowed_models']],['student_orders',['granted_points','package_expire_before','package_expire_after']]])for(const field of fields)if(db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===field))db.exec('ALTER TABLE '+table+' DROP COLUMN '+field);
 db.exec('DROP TABLE IF EXISTS student_order_requests; PRAGMA user_version=17');db.close();db=openDb(file);
 assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
 assert.equal(row(db,'SELECT allowed_models FROM billing_packages WHERE id=?',[pkg]).allowed_models,null);
 assert.equal(row(db,'SELECT features_json FROM billing_packages WHERE id=?',[pkg]).features_json,'["kaka-chat"]');
 const old=row(db,'SELECT * FROM student_orders WHERE id=?',[ord]);assert.equal(old.status,'activated');assert.equal(old.granted_points,null);assert.equal(old.package_expire_before,null);assert.equal(old.package_expire_after,null);
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,77);assert.equal(row(db,'SELECT package_expire_at FROM users WHERE id=?',[uid]).package_expire_at,'2099-02-28');db.close();
 db=openDb(file);assert.deepEqual(row(db,'SELECT * FROM student_orders WHERE id=?',[ord]),old);db.close();
});

test('Beijing day and exact elapsed/renewal boundaries are host-TZ independent and clamp leap/short months',async()=>{
 const {packageDateToday,renewPackageDate}=await import('../src/package-rules.js');
 assert.equal(packageDateToday(Date.parse('2026-12-31T15:59:59.999Z')),'2026-12-31');
 assert.equal(packageDateToday(Date.parse('2026-12-31T16:00:00.000Z')),'2027-01-01');
 assert.equal(renewPackageDate('2026-12-30',1,Date.parse('2026-12-31T16:00:00Z')),'2027-02-01');
 assert.equal(renewPackageDate('2027-01-31',1,Date.parse('2027-01-31T15:59:59Z')),'2027-02-28');
 assert.equal(renewPackageDate('2028-01-31',1,Date.parse('2027-01-31T15:59:59Z')),'2028-02-29');
 assert.equal(renewPackageDate(null,2,Date.parse('2028-11-30T16:00:00Z')),'2029-02-01');
 assert.throws(()=>renewPackageDate('2026-02-29',1),error=>error.code==='package_expiry_invalid');
});
test('malformed stored model list blocks a new purchase before grants and request receipts cannot be replaced or deleted',async t=>{
 const f=await fixture(t);
 run(f.db,'UPDATE billing_packages SET allowed_models=? WHERE id=?',['["nonexistent-legacy-slot"]',f.p]);
 code(await f.activate(f.manager,f.student,{package_id:f.p,months:1}),409,'package_models_invalid');
 assert.equal(f.balance(f.a),100);
 run(f.db,'UPDATE billing_packages SET allowed_models=NULL WHERE id=?',[f.p]);
 const body={package_id:f.p,months:1,request_id:'immutable-receipt-001'};
 const out=data(await f.activate(f.manager,f.student,body));
 const receipt=row(f.db,'SELECT * FROM student_order_requests');
 assert.ok(receipt);
 assert.throws(()=>run(f.db,'DELETE FROM student_order_requests WHERE org_id=?',[f.a]));
 assert.throws(()=>run(f.db,'UPDATE student_order_requests SET order_ids_json=?',['[]']));
 assert.throws(()=>run(f.db,'INSERT OR REPLACE INTO student_order_requests(org_id,actor_id,operation,request_digest,intent_hash,order_ids_json,unified_activation,created_at) VALUES(?,?,?,?,?,?,?,?)',[receipt.org_id,receipt.actor_id,receipt.operation,receipt.request_digest,receipt.intent_hash,'[]',receipt.unified_activation,receipt.created_at]));
 assert.equal(data(await f.activate(f.manager,f.student,body)).order.id,out.order.id);assert.equal(f.balance(f.a),110);
});
test('failed unified order batch rolls back earlier grants, expiry changes and request receipt',async t=>{
 const f=await fixture(t);const before=f.get(f.student);
 run(f.db,'INSERT INTO account_policies(org_id,unified_activation) VALUES (?,1)',[f.a]);
 run(f.db,'UPDATE users SET package_expire_at=? WHERE id=?',['invalid legacy date',f.otherStudent]);
 code(await f.req(f.manager,'POST','/api/org/student-orders',{student_ids:[f.student,f.otherStudent],package_id:f.p,months:1,request_id:'atomic-batch-rollback-01'}),409,'package_expiry_invalid');
 assert.equal(f.balance(f.a),100);assert.deepEqual(f.get(f.student),before);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM student_orders').n,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM student_order_requests').n,0);
});
