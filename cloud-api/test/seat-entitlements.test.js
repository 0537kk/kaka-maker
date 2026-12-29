import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { openDb, insertRow, row, run } from '../src/db.js';
import { signToken } from '../src/auth.js';

async function fixture(t) {
  const db=openDb(':memory:');
  let seq=0;
  const org=(name,teacher,student,extra={})=>insertRow(db,'orgs',{name,code:name,seats_teacher:teacher,seats_student:student,...extra});
  const a=org('Fixture A',1,1),b=org('Fixture B',1,0),c=org('Fixture C',3,3);
  const candidate=(role,org_id,status='active')=>({phone:'1399000'+String(++seq).padStart(4,'0'),name:'Seat fixture '+seq,role,org_id,status,password:'Synthetic-Temp-Pw!2026'});
  const user=(role,org_id,status='active')=>insertRow(db,'users',{...(({password,...fields})=>fields)(candidate(role,org_id,status)),password_hash:'synthetic fixture'});
  const platform=user('platform_admin',null),manager=user('org_admin',a),otherManager=user('org_admin',b),teacher=user('teacher',a),student=user('student',a),foreignTeacher=user('teacher',b),freeTeacher=user('teacher',c);
  const app=await buildApp({db});
  t.after(async()=>{await app.close();db.close();});
  const getUser=id=>row(db,'SELECT * FROM users WHERE id=?',[id]);
  const orgRow=id=>row(db,'SELECT * FROM orgs WHERE id=?',[id]);
  const token=id=>signToken(getUser(id));
  const req=(actor,method,url,payload,authorization='Bearer '+token(actor))=>app.inject({method,url,...(payload===undefined?{}:{payload}),headers:{authorization}});
  const count=(orgId,role)=>Number(row(db,"SELECT COUNT(*) n FROM users WHERE org_id=? AND status='active' AND role=?",[orgId,role]).n);
  const platformCreate=(role,orgId,status='active')=>req(platform,'POST','/api/admin/users',candidate(role,orgId,status));
  const orgCreate=(role,status='active')=>req(manager,'POST','/api/org/accounts',candidate(role,a,status));
  return {app,db,a,b,c,platform,manager,otherManager,teacher,student,foreignTeacher,freeTeacher,user,candidate,getUser,orgRow,token,req,count,platformCreate,orgCreate};
}
const expectCode=(r,status,code)=>{assert.equal(r.statusCode,status,r.body); assert.equal(r.json().error.code,code,r.body);};
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data;};

test('full or zero capacity blocks increasing active headcount on BOTH creation routes; inactive and managers do not consume',async t=>{
  const f=await fixture(t);
  expectCode(await f.orgCreate('teacher'),409,'seat_limit_reached');
  expectCode(await f.platformCreate('student',f.a),409,'seat_limit_reached');
  expectCode(await f.platformCreate('student',f.b),409,'seat_limit_reached');
  const inactive=data(await f.orgCreate('teacher','disabled'),201);
  assert.equal(inactive.status,'disabled');
  assert.equal(data(await f.platformCreate('org_admin',f.a),201).role,'org_admin');
  assert.equal(data(await f.platformCreate('platform_admin',null),201).role,'platform_admin');
  assert.equal(f.count(f.a,'teacher'),1);assert.equal(f.count(f.a,'student'),1);assert.equal(f.count(f.b,'student'),0);
});

test('disable/delete release capacity; update and recovery cannot restore at capacity or alter the denied account',async t=>{
  const f=await fixture(t);
  const waiting=data(await f.orgCreate('teacher','disabled'),201).id;
  const waitingBefore=f.getUser(waiting);
  expectCode(await f.req(f.manager,'PUT','/api/org/accounts/'+waiting,{status:'active'}),409,'seat_limit_reached');
  assert.deepEqual(f.getUser(waiting),waitingBefore);
  data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{status:'disabled'}));
  data(await f.req(f.manager,'PUT','/api/org/accounts/'+waiting,{status:'active'}));
  expectCode(await f.req(f.platform,'PATCH','/api/admin/users/'+f.teacher,{status:'active'}),409,'seat_limit_reached');
  assert.equal((await f.req(f.manager,'DELETE','/api/org/accounts/'+waiting)).statusCode,200);
  data(await f.req(f.platform,'PUT','/api/admin/users/'+f.teacher,{status:'active'}));
  const before=f.getUser(waiting);
  expectCode(await f.req(f.manager,'POST','/api/org/accounts/'+waiting+'/restore',{}),409,'seat_limit_reached');
  assert.deepEqual(f.getUser(waiting),before);
  data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{status:'disabled'}));
  data(await f.req(f.manager,'POST','/api/org/accounts/'+waiting+'/restore',{}));
  assert.equal(f.count(f.a,'teacher'),1);assert.equal(f.getUser(waiting).deleted_at,null);
});

test('role change and cross-tenant transfer cannot increase destination active usage; existing occupant can edit',async t=>{
  const f=await fixture(t);
  expectCode(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{role:'student'}),409,'seat_limit_reached');
  expectCode(await f.req(f.platform,'PUT','/api/admin/users/'+f.student,{role:'teacher'}),409,'seat_limit_reached');
  expectCode(await f.req(f.platform,'PUT','/api/admin/users/'+f.freeTeacher,{org_id:f.a}),409,'seat_limit_reached');
  assert.equal(f.getUser(f.freeTeacher).org_id,f.c);
  assert.equal(data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{name:'Existing occupant'})).name,'Existing occupant');
  data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.student,{status:'disabled'}));
  data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{role:'student'}));
  data(await f.req(f.platform,'PUT','/api/admin/users/'+f.freeTeacher,{org_id:f.a}));
  assert.equal(f.count(f.a,'teacher'),1);assert.equal(f.count(f.a,'student'),1);assert.equal(f.count(f.c,'teacher'),0);
  expectCode(await f.req(f.platform,'PUT','/api/admin/users/'+f.teacher,{org_id:f.b}),409,'seat_limit_reached');
  assert.equal(f.getUser(f.teacher).org_id,f.a);
});

test('strict raw JSON seat capacities, preserve existing overage but never lower below occupied seats',async t=>{
  const f=await fixture(t);
  for(const invalid of [-1,0.5,'1',true,null,{},[],Number.MAX_SAFE_INTEGER+1]) {
    expectCode(await f.req(f.platform,'POST','/api/admin/orgs',{name:'Invalid',seats_teacher:invalid}),400,'invalid_seat_capacity');
    expectCode(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_student:invalid}),400,'invalid_seat_capacity');
  }
  expectCode(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_teacher:0}),409,'seat_capacity_below_usage');
  assert.equal(f.orgRow(f.a).seats_teacher,1);
  // Directly construct a legacy over-capacity fixture: migration does not suspend or delete users.
  f.user('teacher',f.a);f.user('teacher',f.a);
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{name:'Legacy renamed',seats_teacher:1}));
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_teacher:2}));
  expectCode(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_teacher:1}),409,'seat_capacity_below_usage');
  expectCode(await f.orgCreate('teacher'),409,'seat_limit_reached');
  data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{name:'Still active'}));
  assert.equal(f.count(f.a,'teacher'),3);
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_teacher:4}));
  data(await f.orgCreate('teacher'),201);assert.equal(f.count(f.a,'teacher'),4);
});

test('legacy invalid capacity fails closed for new active occupants and can be repaired to a valid capacity',async t=>{
  const f=await fixture(t);
  run(f.db,'UPDATE orgs SET seats_teacher=NULL WHERE id=?',[f.a]);
  expectCode(await f.orgCreate('teacher'),409,'seat_limit_reached');
  data(await f.req(f.manager,'PUT','/api/org/accounts/'+f.teacher,{name:'Unchanged occupation'}));
  expectCode(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_teacher:0}),409,'seat_capacity_below_usage');
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_teacher:2}));
  data(await f.orgCreate('teacher'),201);
});

test('simultaneous requests fill exactly the available slot (including concurrent platform and org routes)',async t=>{
  const f=await fixture(t);
  data(await f.req(f.platform,'PATCH','/api/admin/orgs/'+f.a,{seats_student:2}));
  const results=await Promise.all([f.orgCreate('student'),f.platformCreate('student',f.a)]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[201,409]);
  expectCode(results.find(r=>r.statusCode===409),409,'seat_limit_reached');
  assert.equal(f.count(f.a,'student'),2);
});

test('service window CRUD validates real dates and merged boundaries; changed dates revoke previous org tokens',async t=>{
  const f=await fixture(t);
  for(const invalid of ['2026-02-29','2026-12-32','2026-1-02','2026-01-02T00:00:00Z',' 2026-01-02','0000-01-01',true,5,{}]) {
    expectCode(await f.req(f.platform,'POST','/api/admin/orgs',{name:'Bad date',contract_start:invalid}),400,'org_service_window_invalid');
  }
  expectCode(await f.req(f.platform,'POST','/api/admin/orgs',{name:'Reversed',contract_start:'2099-04-01',contract_end:'2099-03-31'}),400,'org_service_window_invalid');
  const oldToken='Bearer '+f.token(f.manager),before=f.getUser(f.manager).token_version;
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{contract_start:'2000-02-29',contract_end:'2099-12-31'}));
  assert.equal(f.getUser(f.manager).token_version,before+1);
  assert.equal((await f.req(f.manager,'GET','/api/org/home',undefined,oldToken)).statusCode,401);
  expectCode(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{contract_start:'2100-01-01'}),400,'org_service_window_invalid');
  assert.equal(f.orgRow(f.a).contract_start,'2000-02-29');
  const version=f.getUser(f.manager).token_version;
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{contract_start:'2000-02-29'}));
  assert.equal(f.getUser(f.manager).token_version,version);
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{contract_start:'',contract_end:null}));
  assert.equal(f.orgRow(f.a).contract_start,null);assert.equal(f.orgRow(f.a).contract_end,null);
  assert.equal(f.getUser(f.manager).token_version,version+1);
});

test('platform and own org admin summaries expose exact active utilization and quota; ordinary roles see no org entitlement metadata',async t=>{
  const f=await fixture(t);
  f.user('teacher',f.a,'disabled');f.user('student',f.a,'deleted');f.user('teacher',f.a);
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{contract_start:'2000-01-01',contract_end:'2099-12-31'}));
  const expected={teacher:{capacity:1,used:2,remaining:0,over_capacity:true},student:{capacity:1,used:1,remaining:0,over_capacity:false},contract_start:'2000-01-01',contract_end:'2099-12-31',contract_state:'active'};
  assert.deepEqual(data(await f.req(f.platform,'GET','/api/admin/orgs/'+f.a+'/summary')).entitlements,expected);
  assert.deepEqual(data(await f.req(f.manager,'GET','/api/org/home')).entitlements,expected);
  assert.equal(data(await f.req(f.teacher,'GET','/api/org/home')).entitlements,undefined);
  assert.equal(data(await f.req(f.student,'GET','/api/org/home')).entitlements,undefined);
  const b=data(await f.req(f.otherManager,'GET','/api/org/home')).entitlements;
  assert.deepEqual(b.student,{capacity:0,used:0,remaining:0,over_capacity:false});
  assert.equal((await f.req(f.otherManager,'GET','/api/admin/orgs/'+f.a+'/summary')).statusCode,403);
});

test('billing path does not silently activate legacy invalid-status account above capacity or issue points/order before denial',async t=>{
  const f=await fixture(t);
  const uid=f.user('student',f.a,null);
  const pkg=insertRow(f.db,'billing_packages',{org_id:f.a,name:'Seat test package',monthly_points:5});
  const order=insertRow(f.db,'student_orders',{org_id:f.a,student_id:uid,package_id:pkg,months:1,status:'draft'});
  const balance=f.orgRow(f.a).balance_points;
  expectCode(await f.req(f.manager,'POST','/api/org/accounts/'+uid+'/activate',{package_id:pkg,months:1}),409,'seat_limit_reached');
  expectCode(await f.req(f.manager,'POST','/api/org/student-orders/'+order+'/activate',{}),409,'seat_limit_reached');
  assert.equal(f.getUser(uid).status,null);
  assert.equal(row(f.db,'SELECT status FROM student_orders WHERE id=?',[order]).status,'draft');
  assert.equal(Number(row(f.db,'SELECT COUNT(*) n FROM student_orders WHERE student_id=?',[uid]).n),1);
  assert.equal(f.orgRow(f.a).balance_points,balance);
  const disabled=f.user('student',f.a,'disabled');
  data(await f.req(f.manager,'POST','/api/org/accounts/'+disabled+'/activate',{months:1}));
  assert.equal(f.getUser(disabled).status,'disabled');
  assert.equal(f.count(f.a,'student'),1);
});

test('changing contract dates revokes only affected guardian sessions; normal active extension preserves published link, but lapsed renewal cannot resurrect it',async t=>{
  const f=await fixture(t);
  const ts=Date.now()-1000;
  const guardianSession=(org,student,issuer,suffix)=>{
    const link_id=insertRow(f.db,'guardian_links',{org_id:org,student_id:student,issued_by:issuer,relationship:'parent',scope:'learning_summary',consent_verified:1,status:'active',created_ms:ts,invite_expires_ms:ts+1000,claimed_ms:ts});
    const account_id=insertRow(f.db,'guardian_accounts',{link_id,login_digest:'login-fixture-'+suffix,password_hash:'synthetic fixture',created_ms:ts,consent_scope:'learning_summary'});
    return insertRow(f.db,'guardian_sessions',{account_id,link_id,token_digest:'session-fixture-'+suffix,issued_ms:ts,expires_ms:ts+3600000});
  };
  const sharing=(org,owner,unique)=>insertRow(f.db,'public_work_shares',{org_id:org,owner_id:owner,owner_role:'teacher',work_id:unique,revision_id:unique,revision_number:1,snapshot_hash:'a'.repeat(64),card_hash:'b'.repeat(64),title:'Synthetic public card',public_content:1,guardian_permission:1,image_rights:1,copyright:1,status:'approved',reviewed_at:'2025-01-01',reviewed_by:f.manager,token_digest:'public-fixture-'+unique,issued_at:'2025-01-01',expires_at:'2099-01-01'});
  const own=guardianSession(f.a,f.student,f.manager,'own'),foreignStudent=f.user('student',f.b,'active'),foreign=guardianSession(f.b,foreignStudent,f.otherManager,'foreign');
  const share=sharing(f.a,f.teacher,987001),otherShare=sharing(f.b,f.foreignTeacher,987002);
  const session=id=>row(f.db,'SELECT * FROM guardian_sessions WHERE id=?',[id]);
  const card=id=>row(f.db,'SELECT * FROM public_work_shares WHERE id=?',[id]);
  const prev=f.getUser(f.manager).token_version;
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{seats_teacher:2}));
  assert.equal(f.getUser(f.manager).token_version,prev,'capacity edit alone does not revoke a login');
  assert.equal(session(own).revoked_ms,null);
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{contract_end:'2099-12-31'}));
  assert.ok(session(own).revoked_ms>=ts);
  assert.equal(session(foreign).revoked_ms,null);
  assert.equal(card(share).status,'approved');
  assert.equal(card(share).token_digest,'public-fixture-987001');
  // Simulate a service window that elapsed naturally before the platform renews,
  // without any previous admin status mutation or token cleanup.
  run(f.db,'UPDATE orgs SET contract_end=? WHERE id=?',['2001-01-01',f.a]);
  const stillPresent=card(share);
  data(await f.req(f.platform,'PUT','/api/admin/orgs/'+f.a,{contract_end:'2099-12-31'}));
  const retired=card(share);
  assert.equal(retired.status,'revoked');assert.equal(retired.token_digest,null);
  assert.equal(retired.reviewed_at,stillPresent.reviewed_at);assert.equal(retired.issued_at,stillPresent.issued_at);
  assert.equal(retired.revision,stillPresent.revision+1);assert.equal(retired.title,stillPresent.title);
  assert.equal(card(otherShare).status,'approved');assert.equal(session(foreign).revoked_ms,null);
});
