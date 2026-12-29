import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openDb,row,rows,run,insertRow,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
const A='/api/admin/contracts',O='/api/org/contracts';
const pdf=tag=>Buffer.from('%PDF-1.7\n% Synthetic external record '+tag+'\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const day=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const key=()=>crypto.randomUUID();
const info={title:'Synthetic contract',party_a:'Example Platform',party_b:'Example Institution',start_date:'2027-01-01',end_date:'2027-12-31',amount_fen:12345,terms:'Internal synthetic terms\nNo actual sign or dispatch'};
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'contracts-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const org=insertRow(db,'orgs',{name:'Synthetic Org',code:'CT',balance_points:432,contract_start:'2025-01-01',contract_end:'2029-01-01',seats_student:77}),other=insertRow(db,'orgs',{name:'Other Org',code:'CT2'});
 let n=0;const user=(role,org_id)=>insertRow(db,'users',{name:'Synthetic',phone:'1398484'+String(++n).padStart(4,'0'),role,org_id,status:'active',password_hash:'synthetic'});
 const admin=user('platform_admin',null),orgAdmin=user('org_admin',org),orgAdmin2=user('org_admin',org),otherAdmin=user('org_admin',other),teacher=user('teacher',org),student=user('student',org);
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 const call=async(user,method,url,payload,status=200,binary=false)=>{
  const token=user?signToken(row(db,'SELECT * FROM users WHERE id=?',[user])):null;
  const r=await app.inject({method,url,headers:token?{authorization:'Bearer '+token}:{},...(payload===undefined?{}:{payload})});
  if(Array.isArray(status))assert.ok(status.includes(r.statusCode),r.body);else assert.equal(r.statusCode,status,r.body);return binary?r:r.json();
 };
 const create=async(extra={},expected=201)=>(await call(admin,'POST',A,{org_id:org,request_id:key(),...info,...extra},expected)).data;
 const version=async(c,extra={},expected=200)=>(await call(admin,'POST',A+'/'+c.id+'/versions',{revision:c.revision,...info,...extra},expected)).data;
 const pin=c=>({revision:c.revision,version_id:c.current_version.id,content_hash:c.current_version.content_hash});
 const share=async(c,extra={},expected=200)=>(await call(admin,'POST',A+'/'+c.id+'/share-review',{...pin(c),confirm:true,...extra},expected)).data;
 const review=async(c,extra={},expected=200,who=orgAdmin)=>(await call(who,'POST',O+'/'+c.id+'/review',{...pin(c),decision:'confirm_for_offline_review',confirmed_read:true,...extra},expected)).data;
 const offline=async(c,extra={},expected=200)=>(await call(admin,'POST',A+'/'+c.id+'/offline-record',{...pin(c),actual_contract_no:'FIXTURE-C-'+c.id,signed_at:day(),evidence_base64:pdf(c.id).toString('base64'),confirmed_already_signed_offline:true,...extra},expected)).data;
 const getOrg=async(id,who=orgAdmin,expected=200)=>(await call(who,'GET',O+'/'+id,undefined,expected)).data;
 const getAdmin=async(id)=>(await call(admin,'GET',A+'/'+id)).data;
 const archive=async(c,extra={},expected=200)=>(await call(admin,'POST',A+'/'+c.id+'/archive',{revision:c.revision,reason:'Archive synthetic record',confirm:true,...extra},expected)).data;
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
 return {db,org,other,admin,orgAdmin,orgAdmin2,otherAdmin,teacher,student,call,create,version,pin,share,review,offline,getOrg,getAdmin,archive};
}
test('draft only visible to platform, stable same-tenant create and target validation',async t=>{
 const f=await fixture(t),request_id=key(),c=await f.create({request_id});assert.equal(c.status,'draft');assert.equal(c.revision,1);assert.equal(c.current_version.number,1);assert.equal(c.current_version.terms,info.terms);assert.match(c.current_version.content_hash,/^[a-f0-9]{64}$/);
 assert.equal((await f.create({request_id},200)).id,c.id);await f.create({request_id,title:'Different'},409);
 await f.create({org_id:999999},404);await f.create({org_id:String(f.org)},400);await f.create({org_id:f.other,request_id},201);
 await f.call(f.orgAdmin,'POST',A,{org_id:f.org,request_id:key(),...info},403);
 assert.equal((await f.call(f.orgAdmin,'GET',O)).total,0);
 await f.getOrg(c.id,f.orgAdmin,404);await f.call(f.orgAdmin,'GET',O+'/'+c.id+'/versions/'+c.current_version.id,undefined,404);
 for(const who of [f.teacher,f.student])await f.call(who,'GET',O,undefined,403);
 await f.call(null,'GET',O,undefined,401);
 assert.equal((await f.call(f.admin,'GET',A+'?org_id='+f.org)).total,1);
});
test('strict bounded input, revision/hash pin and explicit intentional in-app share',async t=>{
 const f=await fixture(t);
 for(const bad of [{start_date:'2027-02-30'},{end_date:'2026-12-31'},{amount_fen:1.5},{amount_fen:-1},{terms:' '},{title:'\u202eabc'},{content_hash:'forged'},{party_b:'x'.repeat(1000)},{org_id:1.5}])await f.create(bad,400);
 const c=await f.create({amount_fen:null});assert.equal(c.current_version.amount_fen,null);
 await f.share(c,{confirm:false},400);await f.share(c,{content_hash:'f'.repeat(64)},409);await f.share(c,{revision:999},409);
 const s=await f.share(c);assert.equal(s.status,'awaiting_org_review');assert.equal(s.shared_version_id,s.current_version.id);assert.equal(s.can_share,false);
 await f.share(s,{},409);const o=await f.getOrg(s.id);assert.equal(o.current_version.content_hash,c.current_version.content_hash);assert.equal(o.can_review,true);
 assert.equal((await f.call(f.orgAdmin,'GET',O)).total,1);
 await f.getOrg(s.id,f.otherAdmin,404);await f.call(f.otherAdmin,'GET',O+'/'+s.id+'/versions/'+s.current_version.id,undefined,404);
 await f.call(f.orgAdmin,'GET',O+'/'+s.id+'/versions/'+s.current_version.id,undefined,200);
});
test('new draft invalidates confirmation but never exposes hidden title/hash/version/revision/date to institution',async t=>{
 const f=await fixture(t),c=await f.create(),s=await f.share(c),v=await f.review(await f.getOrg(c.id));
 assert.equal(v.status,'review_confirmed');assert.equal(v.confirmed_version_id,c.current_version.id);
 const secretTitle='HIDDEN_PLATFORM_TITLE',secretTerms='HIDDEN_PLATFORM_TERMS';
 const a=await f.getAdmin(c.id),newDraft=await f.version(a,{title:secretTitle,terms:secretTerms});
 assert.equal(newDraft.status,'draft');assert.equal(newDraft.confirmed_version_id,null);assert.equal(newDraft.current_version.number,2);
 const o=await f.getOrg(c.id);assert.equal(o.status,'shared_history');assert.equal(o.revision,v.revision);assert.equal(o.current_version.id,v.current_version.id);assert.equal(o.title,info.title);assert.equal(o.can_review,false);
 for(const value of [secretTitle,secretTerms,newDraft.current_version.content_hash])assert.ok(!JSON.stringify(o).includes(value));
 assert.equal(o.versions.length,1);assert.equal(o.reviews.length,1);
 const list=await f.call(f.orgAdmin,'GET',O);assert.equal(list.data[0].revision,v.revision);assert.equal(list.data[0].current_version.id,v.current_version.id);
 assert.equal((await f.call(f.orgAdmin,'GET',O+'?status=draft')).total,0);
 await f.call(f.orgAdmin,'GET',O+'/'+c.id+'/versions/'+newDraft.current_version.id,undefined,404);
 await f.review(o,{},409);await f.offline(newDraft,{},409);
 const shared=await f.share(newDraft);const next=await f.getOrg(c.id);assert.equal(next.current_version.id,shared.current_version.id);assert.equal(next.versions.length,2);
 await f.review(next,{version_id:v.current_version.id,content_hash:v.current_version.content_hash},409);
 assert.equal((await f.call(f.orgAdmin,'GET',O+'/'+c.id+'/versions/'+v.current_version.id)).data.terms,info.terms);
});
test('org review exact current shared hash, actor and revision; request changes requires reason and only one review wins',async t=>{
 const f=await fixture(t),s=await f.share(await f.create()),o=await f.getOrg(s.id);
 await f.review(o,{confirmed_read:false},400);await f.review(o,{decision:'request_changes'},400);await f.review(o,{content_hash:'f'.repeat(64)},409);await f.review(o,{},404,f.otherAdmin);
 const result=await Promise.all([f.review(o,{decision:'request_changes',reason:'Please revise term'},[200,409]),f.review(o,{},[200,409],f.orgAdmin2)]);
 assert.equal(result.filter(Boolean).length,1);
 const current=await f.getOrg(o.id);assert.equal(current.reviews.length,1);assert.ok(['review_confirmed','changes_requested'].includes(current.status));
 if(current.status==='changes_requested'){assert.equal(current.confirmed_version_id,null);assert.equal(current.reviews[0].reason,'Please revise term');await f.offline(await f.getAdmin(o.id),{},409);}
 await f.call(f.orgAdmin,'POST',A+'/'+o.id+'/archive',{revision:current.revision,confirm:true,reason:'Forged'},403);
});
test('offline recorded only exact shared confirmed version, real external reference/PDF, scoped attachment and no automatic org changes',async t=>{
 const f=await fixture(t),before=row(f.db,'SELECT * FROM orgs WHERE id=?',[f.org]),c=await f.create(),s=await f.share(c);
 await f.offline(s,{},409);await f.review(await f.getOrg(c.id));const a=await f.getAdmin(c.id);
 for(const extra of [{confirmed_already_signed_offline:false},{signed_at:'9999-01-01'},{signed_at:'2026-02-30'},{actual_contract_no:' '},{evidence_base64:'not-pdf'}])await f.offline(a,extra,400);
 await f.offline(a,{content_hash:'a'.repeat(64)},409);
 const rec=await f.offline(a);assert.equal(rec.status,'offline_recorded');assert.equal(rec.offline_record.version_id,rec.current_version.id);assert.equal(rec.offline_record.actual_contract_no,'FIXTURE-C-'+c.id);assert.equal(rec.can_create_version,false);
 assert.equal(rec.offline_record.sha256,crypto.createHash('sha256').update(pdf(c.id)).digest('hex'));
 assert.deepEqual(row(f.db,'SELECT * FROM orgs WHERE id=?',[f.org]),before);
 const download=await f.call(f.orgAdmin,'GET',O+'/'+c.id+'/evidence',undefined,200,true);
 assert.deepEqual(download.rawPayload,pdf(c.id));assert.match(download.headers['content-disposition'],/filename="contract-record.pdf"/);assert.match(download.headers['cache-control'],/no-store/);assert.equal(download.headers['x-content-type-options'],'nosniff');
 await f.call(f.otherAdmin,'GET',O+'/'+c.id+'/evidence',undefined,404);await f.call(f.student,'GET',O+'/'+c.id+'/evidence',undefined,403);
 assert.ok(!JSON.stringify(rec).includes(pdf(c.id).toString('base64')));await f.version(rec,{},409);await f.offline(rec,{},409);
 const second=await f.share(await f.create());await f.review(await f.getOrg(second.id));const b=await f.getAdmin(second.id);
 await f.offline(b,{actual_contract_no:rec.offline_record.actual_contract_no},409);
 await f.offline(b,{evidence_base64:pdf(c.id).toString('base64')},409);
 const archived=await f.archive(rec);assert.equal(archived.status,'archived');assert.equal(archived.versions.length,1);assert.equal((await f.getOrg(c.id)).status,'archived');
 await f.version(archived,{},409);await f.offline(archived,{},409);await f.call(f.orgAdmin,'GET',O+'/'+c.id+'/evidence',undefined,200,true);
});
test('immutable contract rows and references reject direct rewrite/delete, read verifies content integrity and tenant links',async t=>{
 const f=await fixture(t),s=await f.share(await f.create());await f.review(await f.getOrg(s.id));const rec=await f.offline(await f.getAdmin(s.id));
 assert.throws(()=>run(f.db,'UPDATE org_contract_versions SET terms=? WHERE id=?',['changed',rec.current_version.id]));
 assert.throws(()=>run(f.db,'DELETE FROM org_contract_versions WHERE id=?',[rec.current_version.id]));
 assert.throws(()=>run(f.db,'UPDATE org_contract_reviews SET decision=? WHERE contract_id=?',['request_changes',rec.id]));
 assert.throws(()=>run(f.db,'UPDATE org_contract_offline_records SET pdf_blob=? WHERE contract_id=?',[pdf('tamper'),rec.id]));
 assert.throws(()=>run(f.db,'UPDATE org_contracts SET org_id=? WHERE id=?',[f.other,rec.id]));
 const c2=await f.create({org_id:f.other});
 // Even an administrative SQLite pointer corruption cannot disclose other tenant's version.
 run(f.db,'UPDATE org_contracts SET shared_version_id=? WHERE id=?',[c2.current_version.id,rec.id]);
 await f.call(f.orgAdmin,'GET',O+'/'+rec.id,undefined,[404,409]);await f.call(f.orgAdmin,'GET',O+'/'+rec.id+'/evidence',undefined,[404,409]);
 await f.call(f.orgAdmin,'GET',O+'/'+rec.id+'/versions/'+c2.current_version.id,undefined,[404,409]);
});
test('archiving a hidden draft never exposes it; shared history preserves prior exact version',async t=>{
 const f=await fixture(t),hidden=await f.create({title:'Never shared'}),archive=await f.archive(hidden);
 assert.equal(archive.status,'archived');await f.getOrg(hidden.id,f.orgAdmin,404);
 const s=await f.share(await f.create());const d=await f.version(s,{title:'Unshared hidden archive'});const a=await f.archive(d,{reason:'Private admin archive note'});assert.equal(a.status,'archived');
 const o=await f.getOrg(s.id);assert.equal(o.status,'archived');assert.equal(o.title,info.title);assert.equal(o.revision,s.revision);
 assert.equal(o.versions.length,1);assert.ok(!JSON.stringify(o).includes('Unshared hidden archive'));assert.ok(!JSON.stringify(o).includes('Private admin archive note'));
 await f.call(f.orgAdmin,'GET',O+'/'+s.id+'/versions/'+d.current_version.id,undefined,404);
});
test('v11 upgrade additive retains operational dates and refuses imported unverified contract rows',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'contract-migration-')),file=path.join(dir,'x.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file);const org=insertRow(db,'orgs',{name:'Existing Unit',code:'MIGCT',contract_start:'2024-01-01',contract_end:'2029-01-01',balance_points:42});
 db.exec('PRAGMA user_version=11');db.close();db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
 assert.deepEqual({...row(db,'SELECT contract_start,contract_end,balance_points FROM orgs WHERE id=?',[org])},{contract_start:'2024-01-01',contract_end:'2029-01-01',balance_points:42});
 assert.equal(row(db,'SELECT COUNT(*) n FROM org_contracts').n,0);
 insertRow(db,'org_contracts',{org_id:org,request_digest:'f'.repeat(64),created_by:1,status:'draft',revision:1,created_at:'2026-01-01',updated_at:'2026-01-01'});
 db.exec('PRAGMA user_version=11');db.close();assert.throws(()=>openDb(file),/合同迁移/);
 db=new DatabaseSync(file);assert.equal(row(db,'PRAGMA user_version').user_version,11);assert.equal(row(db,'SELECT COUNT(*) n FROM org_contracts').n,1);db.close();
});

test('organization audit cannot reveal internal unshared draft existence, revision or hash',async t=>{
 const f=await fixture(t),c=await f.create({title:'Internal draft only'});
 const logs=()=>f.call(f.orgAdmin,'GET','/api/org/permission-audit-logs');
 const hiddenBeforeShare=await logs();
 assert.equal(hiddenBeforeShare.data.filter(x=>x.target_type==='org_contract').length,0);
 assert.equal((await f.call(f.orgAdmin,'GET','/api/org/permission-audit-logs?action=contract.create')).total,0);
 const s=await f.share(c);const shared=await logs();
 const sharedLogs=shared.data.filter(x=>x.target_type==='org_contract');assert.equal(sharedLogs.length,1);assert.equal(sharedLogs[0].action,'contract.share_review');
 const reviewed=await f.review(await f.getOrg(s.id));
 assert.equal(reviewed.status,'review_confirmed');
 const draft=await f.version(await f.getAdmin(s.id),{title:'Secret next version'});
 const hiddenAfterShare=await logs();
 assert.equal(hiddenAfterShare.data.filter(x=>x.target_type==='org_contract').length,2);
 assert.ok(hiddenAfterShare.data.some(x=>x.action==='contract.confirm_for_offline_review'));
 assert.ok(!hiddenAfterShare.data.some(x=>x.target_type==='org_contract'&&JSON.parse(x.detail_json).version_id===draft.current_version.id));
 assert.equal((await f.call(f.orgAdmin,'GET','/api/org/permission-audit-logs?action=contract.new_version')).total,0);
 assert.ok(!JSON.stringify(hiddenAfterShare).includes(draft.current_version.content_hash));
 await f.archive(draft);
 assert.equal((await logs()).data.filter(x=>x.target_type==='org_contract').length,2);
 assert.equal((await f.call(f.orgAdmin,'GET','/api/org/permission-audit-logs?action=contract.archive')).total,0);
 // The platform retains institution-tagged full audit metadata for its own review.
 const adminLogs=await f.call(f.admin,'GET','/api/admin/permission-audit-logs?target_type=org_contract&org_id='+f.org);
 assert.equal(adminLogs.total,5);assert.ok(adminLogs.data.some(x=>x.action==='contract.new_version'&&x.detail_json.includes(draft.current_version.content_hash)));
 assert.ok(!JSON.stringify(adminLogs).includes('Secret next version'));
});

test('SQLite INSERT OR REPLACE cannot replace any immutable contract row through primary or unique keys',async t=>{
 const f=await fixture(t),s=await f.share(await f.create());await f.review(await f.getOrg(s.id));const rec=await f.offline(await f.getAdmin(s.id));
 const orig={
  org_contracts:row(f.db,'SELECT * FROM org_contracts WHERE id=?',[rec.id]),
  org_contract_versions:row(f.db,'SELECT * FROM org_contract_versions WHERE id=?',[rec.current_version.id]),
  org_contract_reviews:row(f.db,'SELECT * FROM org_contract_reviews WHERE contract_id=?',[rec.id]),
  org_contract_offline_records:row(f.db,'SELECT * FROM org_contract_offline_records WHERE contract_id=?',[rec.id]),
 };
 // SQLite's default recursive triggers are OFF, so REPLACE's implicit
 // deletes otherwise bypass BEFORE DELETE. Exercise actual SQL, not API mocks.
 assert.equal(row(f.db,'PRAGMA recursive_triggers').recursive_triggers,0);
 function attempt(table,changes){
  const v={...orig[table],...changes},keys=Object.keys(v);
  assert.throws(()=>run(f.db,'INSERT OR REPLACE INTO '+table+'('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')',keys.map(k=>v[k])),/contract history conflict/);
  assert.deepEqual(rows(f.db,'SELECT * FROM '+table),[orig[table]]);
 }
 const fresh=900001;
 attempt('org_contracts',{request_digest:'b'.repeat(64),status:'draft'}); // PK
 attempt('org_contracts',{id:fresh,status:'draft'}); // org+request
 attempt('org_contract_versions',{contract_id:fresh,number:77,terms:'overwritten'}); // PK
 attempt('org_contract_versions',{id:fresh,terms:'overwritten'}); // contract+number
 attempt('org_contract_reviews',{version_id:fresh,decision:'request_changes'}); // PK
 attempt('org_contract_reviews',{id:fresh,decision:'request_changes'}); // version ID
 const noConflict={id:fresh,contract_id:fresh,version_id:fresh,review_id:fresh,actual_contract_no:'OTHER-NUMBER',sha256:'b'.repeat(64)};
 for(const field of ['id','contract_id','version_id','review_id','actual_contract_no','sha256']){
  const v={...noConflict,[field]:orig.org_contract_offline_records[field]};
  // NOCASE uniqueness also cannot be evaded by alternate letter casing.
  if(field==='actual_contract_no')v[field]=v[field].toLowerCase();
  attempt('org_contract_offline_records',v);
 }
 const d=await f.call(f.orgAdmin,'GET',O+'/'+rec.id+'/evidence',undefined,200,true);assert.deepEqual(d.rawPayload,pdf(rec.id));
 assert.equal((await f.getOrg(rec.id)).current_version.terms,info.terms);
});
