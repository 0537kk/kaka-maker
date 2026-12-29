import test,{after} from 'node:test';
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
const tmp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-privacy-'));
for(const k of Object.keys(process.env))if(k.startsWith('KAKA_'))delete process.env[k];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'fixture.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex')});
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {openDb,insertRow,row,run,CURRENT_SCHEMA_VERSION}=await import('../src/db.js');
const {signToken}=await import('../src/auth.js');const {buildApp}=await import('../src/app.js');
const ROOT='/api/org/privacy-requests';
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data};
const err=(r,status,code)=>{assert.equal(r.statusCode,status,r.body);assert.equal(r.json().error.code,code,r.body)};
async function fixture(t){
 const cloud=fs.mkdtempSync(path.join(tmp,'cloud-')),db=openDb(':memory:');
 const a=insertRow(db,'orgs',{name:'Synthetic Org A',status:'active',balance_points:923487}),b=insertRow(db,'orgs',{name:'Synthetic Org B',status:'active'});
 let n=0;const user=(role,org_id)=>{const id=insertRow(db,'users',{name:'Fixture '+(++n),phone:'1398840'+String(n).padStart(4,'0'),role,org_id,status:'active',password_hash:'secret-placeholder-synthetic'});return row(db,'SELECT * FROM users WHERE id=?',[id]);};
 const admin=user('org_admin',a),student=user('student',a),peer=user('student',a),teacher=user('teacher',a),foreignAdmin=user('org_admin',b),foreign=user('student',b),platform=user('platform_admin',null);
 const work=(owner,extra={})=>{
  const id=insertRow(db,'works',{org_id:owner.org_id,user_id:owner.id,title:'Synthetic private draft',status:'draft',privacy_draft_proof:1,...extra}),dir=path.join(cloud,'works',String(id),'r1');fs.mkdirSync(dir,{recursive:true});
  const bytes=Buffer.from('Synthetic draft data '+id);fs.writeFileSync(path.join(dir,'index.txt'),bytes);
  const rev=insertRow(db,'work_revisions',{work_id:id,number:1,storage_dir:'works/'+id+'/r1',manifest_json:JSON.stringify([{path:'index.txt',size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),encoding:'base64'}]),size_bytes:bytes.length});
  run(db,'UPDATE works SET current_revision_id=? WHERE id=?',[rev,id]);return {id,rev,dir};
 };
 const app=await buildApp({db,cloudDir:cloud});t.after(async()=>{await app.close();db.close();});
 const call=(who,method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+(typeof who==='string'?who:signToken(who))}});
 const create=(who,kind,targets,request_id='privacy_fixture_'+String(++n).padStart(5,'0'))=>call(who,'POST',ROOT,{kind,request_id,confirm:true,...(targets?{targets}:{})});
 const process=(who,d,decision='approve',request_id='privacy_process_'+String(++n).padStart(5,'0'))=>call(who,'POST',ROOT+'/'+d.id+'/process',{revision:d.revision,request_id,decision,confirm:true});
 return {db,cloud,a,b,admin,student,peer,teacher,foreignAdmin,foreign,platform,work,call,create,process};
}
test('normal student must explicitly apply, exact scope and idempotency, admin review never gains export bytes',async t=>{
 const f=await fixture(t),rid='privacy_export_fixture';
 const r=data(await f.create(f.student,'export',null,rid),201);assert.equal(r.status,'pending');
 assert.equal(data(await f.create(f.student,'export',null,rid)).id,r.id);
 err(await f.call(f.student,'GET',ROOT+'/'+r.id+'/export?format=json'),409,'privacy_export_not_ready');
 assert.equal((await f.call(f.peer,'GET',ROOT+'/'+r.id)).statusCode,404);
 assert.equal((await f.call(f.foreignAdmin,'GET',ROOT+'/'+r.id)).statusCode,404);
 assert.equal((await f.call(f.teacher,'GET',ROOT)).statusCode,403);
 assert.equal((await f.call(f.platform,'GET',ROOT)).statusCode,403);
 const p=data(await f.process(f.admin,r));assert.equal(p.status,'completed');assert.equal(p.can_download,false);
 assert.equal((await f.call(f.admin,'GET',ROOT+'/'+r.id+'/export?format=json')).statusCode,403);
 const exportReply=await f.call(f.student,'GET',ROOT+'/'+r.id+'/export?format=json');assert.equal(exportReply.statusCode,200);assert.match(exportReply.headers['content-disposition'],/attachment/);assert.match(exportReply.headers['cache-control'],/no-store/);
 const doc=JSON.parse(exportReply.body);assert.equal(doc.account.id,f.student.id);assert.equal(doc.account.name,f.student.name);
 assert.equal(exportReply.body.includes(f.student.phone),false);assert.equal(exportReply.body.includes('secret-placeholder-synthetic'),false);assert.equal(exportReply.body.includes('923487'),false);
});
test('fixed own export is minimal: attendance joins, assignment status, consent status, usage counts/points and request status without any raw prompts, addresses or peers',async t=>{
 const f=await fixture(t),cl=insertRow(f.db,'classes',{org_id:f.a,name:'Teacher private body',teacher_id:f.teacher.id}),m=insertRow(f.db,'meetings',{org_id:f.a,class_id:cl,opened_by:f.teacher.id,title:'Sensitive URL https://example.invalid/private',state:'ended'});
 insertRow(f.db,'meeting_members',{meeting_id:m,user_id:f.student.id,joined_at:'2026-12-01 12:00:00'});insertRow(f.db,'meeting_members',{meeting_id:m,user_id:f.peer.id});
 const a=insertRow(f.db,'assignments',{org_id:f.a,class_id:cl,created_by:f.teacher.id,title:'Secret assignment',instructions:'raw teacher private feedback',status:'published'});
 const rec=insertRow(f.db,'assignment_recipients',{assignment_id:a,org_id:f.a,student_id:f.student.id});insertRow(f.db,'assignment_recipients',{assignment_id:a,org_id:f.a,student_id:f.peer.id});
 const w=f.work(f.student);insertRow(f.db,'assignment_submissions',{recipient_id:rec,org_id:f.a,assignment_id:a,student_id:f.student.id,attempt_no:1,request_id:'synthetic_submission',work_id:w.id,work_revision_id:w.rev,work_title:'private title',note:'raw student submission',status:'reviewed',feedback:'private teacher feedback'});
 insertRow(f.db,'usage_records',{org_id:f.a,user_id:f.student.id,points:7,detail:'private prompt token https://example.invalid'});
 insertRow(f.db,'usage_records',{org_id:f.a,user_id:f.peer.id,points:999});
 const r=data(await f.create(f.student,'export'),201);data(await f.process(f.admin,r));
 const out=await f.call(f.student,'GET',ROOT+'/'+r.id+'/export?format=json');assert.equal(out.statusCode,200,out.body);
 const d=JSON.parse(out.body);assert.equal(d.usage.calls,1);assert.equal(d.usage.points,7);assert.equal(d.attendance.classroom_joins.length,1);assert.equal(d.assignments.length,1);assert.equal(d.assignments[0].status,'reviewed');
 assert.doesNotMatch(out.body,/example\.invalid|private teacher feedback|raw student submission|private prompt|Sensitive URL|999|Secret assignment|Teacher private body/);
 const csv=await f.call(f.student,'GET',ROOT+'/'+r.id+'/export?format=csv');assert.equal(csv.statusCode,200);assert.match(csv.headers['content-type'],/text\/csv/);assert.doesNotMatch(csv.body,/example\.invalid|private prompt|private teacher feedback/);
});
test('explicit deletion only clears proved owner private draft; references and storage links remain, exact request retry has no second deletion',async t=>{
 const f=await fixture(t),good=f.work(f.student),lesson=f.work(f.student),hack=f.work(f.student),shared=f.work(f.student),changed=f.work(f.student),unsafe=f.work(f.student),peer=f.work(f.peer);
 insertRow(f.db,'lesson_examples',{lesson_id:99,work_id:lesson.id,title:'Protected teaching history'});
 insertRow(f.db,'hackathon_submissions',{org_id:f.a,user_id:f.student.id,work_id:hack.id,title:'Protected activity'});
 insertRow(f.db,'public_work_shares',{org_id:f.a,owner_id:f.student.id,owner_role:'student',work_id:shared.id,revision_id:shared.rev,revision_number:1,snapshot_hash:'a'.repeat(64),card_hash:'b'.repeat(64),title:'Protected',public_content:1,guardian_permission:1,image_rights:1,copyright:1,status:'revoked'});
 const outside=path.join(f.cloud,'outside-fixture');fs.writeFileSync(outside,'must stay');fs.unlinkSync(path.join(unsafe.dir,'index.txt'));fs.symlinkSync(outside,path.join(unsafe.dir,'index.txt'));
 err(await f.create(f.student,'delete',{expired_media:false,work_ids:[peer.id]}),404,'not_found');
 const r=data(await f.create(f.student,'delete',{expired_media:true,work_ids:[good.id,lesson.id,hack.id,shared.id,changed.id,unsafe.id]}),201);
 run(f.db,'UPDATE works SET title=? WHERE id=?',['Changed after request',changed.id]);
 const key='privacy_del_process_1',processed=data(await f.process(f.admin,r,'approve',key));assert.equal(processed.status,'partial');
 assert.equal(row(f.db,'SELECT id FROM works WHERE id=?',[good.id]),undefined);assert.equal(fs.existsSync(good.dir),false);
 for(const w of [lesson,hack,shared,changed,unsafe,peer])assert.ok(row(f.db,'SELECT id FROM works WHERE id=?',[w.id]));
 assert.equal(fs.readFileSync(outside,'utf8'),'must stay');
 assert.equal(processed.results.works.find(w=>w.work_id===good.id).status,'deleted');
 assert.equal(processed.results.works.find(w=>w.work_id===unsafe.id).status,'retained');
 assert.equal(JSON.stringify(processed).includes(outside),false);
 assert.deepEqual(data(await f.process(f.admin,r,'approve',key)),processed);
});
test('pending request withdraw, stale revision and malformed targets refuse; foreign org or classroom ticket cannot act',async t=>{
 const f=await fixture(t),r=data(await f.create(f.student,'export'),201);
 assert.equal((await f.process(f.foreignAdmin,r)).statusCode,404);
 const stopped=data(await f.call(f.student,'POST',ROOT+'/'+r.id+'/withdraw',{revision:r.revision,confirm:true}));assert.equal(stopped.status,'withdrawn');
 err(await f.process(f.admin,r),409,'stale_revision');
 assert.equal((await f.call(f.student,'POST',ROOT,{kind:'delete',request_id:'malformed_fixture_01',confirm:true,targets:{expired_media:false,work_ids:[]}})).statusCode,400);
 assert.equal((await f.call(f.student,'POST',ROOT,{kind:'export',request_id:'malformed_fixture_02',confirm:true,student_id:f.peer.id})).statusCode,400);
});

test('media cleanup only expired temporary payloads, no live payload or accepted job/receipts; student direct remote delete cannot bypass',async t=>{
 const f=await fixture(t);await f.call(f.student,'GET',ROOT);
 // The existing startup sweep ran before synthetic payloads appeared; these
 // model a temporary payload that expired later during a real service lifetime.
 const at=Date.now(),blob=Buffer.from('synthetic-only');
 const media=(u,s,expires,payload=blob)=>Number(f.db.prepare(`INSERT INTO student_media_reviews(org_id,student_id,operation,request_digest,intent_digest,external_rev,media_rev,format,sha256,size_bytes,payload,status,created_ms,expires_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(u.org_id,u.id,'vision_input','d-'+crypto.randomBytes(16).toString('hex'),'test',1,1,'png',crypto.createHash('sha256').update(blob).digest('hex'),blob.length,payload,s,at-10000,expires,at-1000).lastInsertRowid);
 const expired=media(f.student,'pending',at-1000),live=media(f.student,'pending',at+100000),other=media(f.peer,'pending',at-1000),retired=media(f.student,'retired',at-1000,null);
 const accepted=insertRow(f.db,'ai_media_jobs',{org_id:f.a,user_id:f.student.id,upstream_task_id:'synthetic accepted task',status:'submitted',settled:0,student_review_required:1});
 const w=f.work(f.student);
 err(await f.call(f.student,'DELETE','/api/org/cloud/works/'+w.id),409,'privacy_request_required');
 assert.ok(row(f.db,'SELECT id FROM works WHERE id=?',[w.id]));
 const r=data(await f.create(f.student,'delete',{expired_media:true,work_ids:[]}),201);
 const done=data(await f.process(f.admin,r));assert.equal(done.status,'completed');assert.deepEqual(done.results.media,{cleared:1,already_absent:1});
 assert.deepEqual({...row(f.db,'SELECT status,payload FROM student_media_reviews WHERE id=?',[expired])},{status:'expired',payload:null});
 for(const id of [live,other])assert.ok(row(f.db,'SELECT payload FROM student_media_reviews WHERE id=?',[id]).payload);
 assert.equal(row(f.db,'SELECT status FROM student_media_reviews WHERE id=?',[retired]).status,'retired');
 assert.equal(row(f.db,'SELECT status FROM ai_media_jobs WHERE id=?',[accepted]).status,'submitted');
});
test('filesystem failure after isolation is reported cleanup_pending and explicitly retryable; hardlink and unknown history never deleted',async t=>{
 const f=await fixture(t),good=f.work(f.student),hard=f.work(f.student),legacy=f.work(f.student,{privacy_draft_proof:0});
 const external=path.join(f.cloud,'outside-hardlink');fs.linkSync(path.join(hard.dir,'index.txt'),external);
 const real=fs.rmdirSync;let injected=false;
 const stub=t.mock.method(fs,'rmdirSync',(p,...rest)=>{
  if(!injected&&String(p).includes('.privacy-quarantine')&&String(p).endsWith('/r1')){injected=true;const e=new Error('synthetic disk failure');e.code='EIO';throw e;}
  return real(p,...rest);
 });
 const r=data(await f.create(f.student,'delete',{expired_media:false,work_ids:[good.id,hard.id,legacy.id]}),201);
 const first=data(await f.process(f.admin,r));assert.equal(first.status,'partial');assert.equal(first.can_process,true);
 assert.equal(first.results.works.find(w=>w.work_id===good.id).status,'cleanup_pending');
 assert.equal(first.results.works.find(w=>w.work_id===hard.id).retained_reason,'storage_unverified');
 assert.equal(first.results.works.find(w=>w.work_id===legacy.id).retained_reason,'legacy_unverified');
 assert.ok(row(f.db,'SELECT id FROM works WHERE id=?',[hard.id]));assert.ok(row(f.db,'SELECT id FROM works WHERE id=?',[legacy.id]));
 assert.equal(row(f.db,'SELECT state FROM privacy_work_cleanups WHERE work_id=?',[good.id]).state,'quarantined');
 stub.mock.restore();
 const final=data(await f.process(f.admin,first,'retry'));assert.equal(final.can_process,false);
 assert.equal(final.results.works.find(w=>w.work_id===good.id).status,'deleted');assert.equal(final.status,'partial');
 assert.equal(fs.readFileSync(external,'utf8'),fs.readFileSync(path.join(hard.dir,'index.txt'),'utf8'));
 assert.equal(row(f.db,'SELECT state FROM privacy_work_cleanups WHERE work_id=?',[good.id]).state,'done');
 assert.throws(()=>run(f.db,'DELETE FROM privacy_work_cleanups WHERE work_id=?',[good.id]),/history retained/);
});
test('new official private work proof permanently retires on publish/unpublish; v22 migration never guesses legacy private history',async t=>{
 const f=await fixture(t),created=await f.call(f.student,'POST','/api/org/cloud/works',{project_id:'synthetic-project',title:'Fresh private draft',kind:'web'});
 assert.equal(created.statusCode,201,created.body);const w=created.json().data;
 assert.equal(row(f.db,'SELECT privacy_draft_proof FROM works WHERE id=?',[w.id]).privacy_draft_proof,1);
 const sync=await f.call(f.student,'POST','/api/org/cloud/works/'+w.id+'/revisions',{files:[{path:'index.html',content:'<p>fixture</p>'}]});
 assert.equal(sync.statusCode,201,sync.body);
 assert.equal((await f.call(f.student,'POST','/api/org/cloud/works/'+w.id+'/publish',{})).statusCode,200);
 assert.equal((await f.call(f.student,'POST','/api/org/cloud/works/'+w.id+'/unpublish',{})).statusCode,200);
 assert.equal(row(f.db,'SELECT privacy_draft_proof FROM works WHERE id=?',[w.id]).privacy_draft_proof,0);
 const r=data(await f.create(f.student,'delete',{expired_media:false,work_ids:[w.id]}),201);
 assert.equal(data(await f.process(f.admin,r)).results.works[0].retained_reason,'published_history');
 const previouslyReferenced=f.work(f.student),example=insertRow(f.db,'lesson_examples',{lesson_id:99,work_id:previouslyReferenced.id,title:'Historical example'});
 run(f.db,'DELETE FROM lesson_examples WHERE id=?',[example]);
 assert.equal(row(f.db,'SELECT privacy_draft_proof FROM works WHERE id=?',[previouslyReferenced.id]).privacy_draft_proof,0);
 const ref=data(await f.create(f.student,'delete',{expired_media:false,work_ids:[previouslyReferenced.id]}),201);
 assert.equal(data(await f.process(f.admin,ref)).results.works[0].retained_reason,'legacy_unverified');
 const file=path.join(tmp,'old-v22.sqlite');let db=openDb(file);
 const a=insertRow(db,'orgs',{name:'Legacy'}),u=insertRow(db,'users',{org_id:a,role:'student',name:'Legacy',phone:'13970001234',password_hash:'fixture'});
 const old=insertRow(db,'works',{org_id:a,user_id:u,title:'Unknown history',status:'draft'});
 for(const trigger of ['privacy_draft_proof_no_restore','privacy_draft_proof_retire','privacy_draft_proof_insert',...['lesson_examples','hackathon_submissions','assignment_submissions','public_work_shares'].flatMap(table=>['privacy_reference_'+table+'_insert','privacy_reference_'+table+'_update'])])db.exec('DROP TRIGGER '+trigger);
 db.exec('ALTER TABLE works DROP COLUMN privacy_draft_proof; PRAGMA user_version=26');db.close();db=openDb(file);
 try{assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT privacy_draft_proof FROM works WHERE id=?',[old]).privacy_draft_proof,0);}finally{db.close();}
});
