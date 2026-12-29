import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildApp} from '../src/app.js';
import {openDb,insertRow,row,run,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {signToken} from '../src/auth.js';

const cloud='/api/org/cloud/works';
const columns=(db,table)=>db.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name);
function temp(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'academy-classroom-works-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); return dir;
}
function data(db) {
  const org=insertRow(db,'orgs',{name:'School A',code:'CWA'}), orgB=insertRow(db,'orgs',{name:'School B',code:'CWB'});
  let n=0;const u=(org_id,role)=>insertRow(db,'users',{org_id,role,status:'active',name:'Synthetic '+ ++n,phone:'1399777'+String(n).padStart(4,'0'),password_hash:'fixture'});
  const student=u(org,'student'), absent=u(org,'student'), former=u(org,'student'), otherStudent=u(org,'student'), teacher=u(org,'teacher'), peer=u(org,'teacher'), admin=u(org,'org_admin'), foreignTeacher=u(orgB,'teacher'), foreignStudent=u(orgB,'student'), platform=u(null,'platform_admin');
  const cls=insertRow(db,'classes',{org_id:org,name:'Own class',teacher_id:teacher}), other=insertRow(db,'classes',{org_id:org,name:'Other class',teacher_id:peer}), foreign=insertRow(db,'classes',{org_id:orgB,name:'Foreign class',teacher_id:foreignTeacher});
  for(const [class_id,user_id] of [[cls,student],[cls,absent],[other,otherStudent],[foreign,foreignStudent]])insertRow(db,'class_members',{class_id,user_id});
  const series=insertRow(db,'course_series',{source:'official',title:'Synthetic course'});
  const lesson=insertRow(db,'lessons',{series_id:series,title:'Synthetic lesson'});
  const createMeeting=(org_id,class_id,opened_by,state)=>insertRow(db,'meetings',{org_id,class_id,opened_by,lesson_id:lesson,state});
  const meeting=createMeeting(org,cls,teacher,'live'), historic=createMeeting(org,cls,teacher,'ended'), otherMeeting=createMeeting(org,other,peer,'live'), foreignMeeting=createMeeting(orgB,foreign,foreignTeacher,'live');
  for(const [meeting_id,user_id] of [[meeting,student],[meeting,former],[meeting,teacher],[historic,student],[otherMeeting,otherStudent],[foreignMeeting,foreignStudent]]) insertRow(db,'meeting_members',{meeting_id,user_id});
  return {org,orgB,student,absent,former,otherStudent,teacher,peer,admin,foreignTeacher,foreignStudent,platform,cls,other,foreign,meeting,historic,otherMeeting,foreignMeeting};
}
async function fixture(t) {
  const dir=temp(t), db=openDb(':memory:'), d=data(db), app=await buildApp({db,cloudDir:dir});
  t.after(async()=>{await app.close();db.close();});
  // Use real signed sessions against the isolated API; no provider is invoked.
  const call=(user,method,url,payload,scope)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[user]),scope)}});
  const create=(user,project_id,meeting_id,extra={},scope)=>call(user,'POST',cloud,{project_id,title:'Test project',meeting_id,...extra},scope);
  return {db,...d,call,create};
}

test('student classroom work receives immutable meeting and class from actual attendance, including repeated POST',async t=>{
  const f=await fixture(t);
  const r=await f.create(f.student,'class-project',f.meeting);
  assert.equal(r.statusCode,201,r.body); const w=r.json().data;
  assert.deepEqual([w.meeting_id,w.class_id,w.created],[f.meeting,f.cls,true]);
  const again=await f.create(f.student,'class-project',f.meeting,{class_id:f.cls,title:'Updated'});
  assert.equal(again.statusCode,200,again.body); assert.deepEqual([again.json().data.id,again.json().data.title,again.json().data.created],[w.id,'Updated',false]);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM works WHERE project_id=?',['class-project']).n,1);
  assert.equal(row(f.db,"SELECT COUNT(*) n FROM permission_audit_logs WHERE action='work.classroom.create' AND target_id=?",[w.id]).n,1);
  const updates=await Promise.all([f.create(f.student,'new-concurrent',f.meeting),f.create(f.student,'new-concurrent',f.meeting)]);
  assert.deepEqual(updates.map(x=>x.statusCode).sort(),[200,201]);
  assert.equal(updates[0].json().data.id,updates[1].json().data.id);
  for(const uri of [cloud+'?scope=mine&meeting_id='+f.meeting,'/api/org/works?class_id='+f.cls]){
    const r=await f.call(f.student,'GET',uri);assert.equal(r.statusCode,200,r.body);assert.ok(r.json().data.some(x=>x.id===w.id&&x.meeting_id===f.meeting));
  }
});
test('meeting association refuses absent or removed student, unrelated class or tenant, malformed id and staff roles',async t=>{
  const f=await fixture(t);
  for(const [user,meeting,extra,status] of [
    [f.absent,f.meeting,{},403],[f.former,f.meeting,{},403],[f.otherStudent,f.meeting,{},403],
    [f.student,f.otherMeeting,{},403],[f.student,f.foreignMeeting,{},404],[f.foreignStudent,f.meeting,{},404],
    [f.teacher,f.meeting,{},403],[f.admin,f.meeting,{},403],[f.platform,f.meeting,{},403],
    [f.student,f.meeting,{class_id:f.other},403],[f.student,f.meeting,{class_id:null},403],
    [f.student,0,{},400],[f.student,1.5,{},400],[f.student,'1',{},400],[f.student,false,{},400],
    [f.student,9999,{},404],
  ]) {
    const r=await f.create(user,'invalid',meeting,extra); assert.equal(r.statusCode,status,r.body);
  }
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM works').n,0);
});
test('existing personal and classroom works are never implicitly converted, moved or detached',async t=>{
  const f=await fixture(t);
  const personal=(await f.create(f.student,'personal',undefined,{class_id:f.cls})).json().data;
  assert.equal(personal.meeting_id,null);
  const p=await f.create(f.student,'personal',f.meeting);assert.equal(p.statusCode,409,p.body);assert.equal(p.json().error.code,'work_meeting_conflict');
  const classroom=(await f.create(f.student,'linked',f.meeting)).json().data;
  for(const id of [f.historic,undefined,null]){
    const r=await f.create(f.student,'linked',id,{title:'Should not change'});assert.equal(r.statusCode,409,r.body); assert.equal(r.json().error.code,'work_meeting_conflict');
  }
  for(const body of [{meeting_id:f.historic},{meeting_id:null},{class_id:null},{class_id:f.other}]){
    const r=await f.call(f.student,'PUT',cloud+'/'+classroom.id,body);assert.equal(r.statusCode,409,r.body);
  }
  const personalPut=await f.call(f.student,'PUT',cloud+'/'+personal.id,{meeting_id:f.meeting});
  assert.equal(personalPut.statusCode,409,personalPut.body);
  const ok=await f.call(f.student,'PUT',cloud+'/'+classroom.id,{title:'New title',meeting_id:f.meeting,class_id:f.cls});assert.equal(ok.statusCode,200,ok.body);
  assert.deepEqual(row(f.db,'SELECT meeting_id,class_id,title FROM works WHERE id=?',[classroom.id]),Object.assign(Object.create(null),{meeting_id:f.meeting,class_id:f.cls,title:'New title'}));
  assert.deepEqual([row(f.db,'SELECT meeting_id FROM works WHERE id=?',[personal.id]).meeting_id,row(f.db,'SELECT class_id FROM works WHERE id=?',[personal.id]).class_id],[null,f.cls]);
});
test('historical attendance in an active class permits continued revisions but removal and archive block synchronization',async t=>{
  const f=await fixture(t);
  const r=await f.create(f.student,'late-sync',f.historic);assert.equal(r.statusCode,201,r.body);
  const id=r.json().data.id, files={files:[{path:'index.html',content:'<p>synthetic</p>'}]};
  assert.equal((await f.call(f.student,'POST',cloud+'/'+id+'/revisions',files)).statusCode,201);
  assert.equal((await f.call(f.student,'POST',cloud+'/'+id+'/revisions',{...files,meeting_id:f.meeting})).statusCode,409);
  assert.equal((await f.call(f.student,'PUT',cloud+'/'+id+'/kv/progress',{value:'initial'})).statusCode,200);
  run(f.db,'DELETE FROM class_members WHERE class_id=? AND user_id=?',[f.cls,f.student]);
  assert.equal((await f.create(f.student,'late-sync',f.historic)).statusCode,403);
  assert.equal((await f.call(f.student,'POST',cloud+'/'+id+'/revisions',files)).statusCode,403);
  assert.equal((await f.call(f.student,'PUT',cloud+'/'+id+'/kv/progress',{value:'unauthorized'})).statusCode,403);
  assert.equal((await f.call(f.student,'GET',cloud+'/'+id+'/kv/progress')).json().data.value,'initial');
  assert.equal((await f.call(f.student,'GET',cloud+'/'+id)).statusCode,200);
  assert.equal((await f.call(f.teacher,'GET',cloud+'/'+id)).statusCode,403);
  insertRow(f.db,'class_members',{class_id:f.cls,user_id:f.student});
  run(f.db,"UPDATE classes SET status='archived' WHERE id=?",[f.cls]);
  assert.equal((await f.create(f.student,'late-sync',f.historic)).statusCode,403);
  assert.equal((await f.call(f.student,'POST',cloud+'/'+id+'/revisions',files)).statusCode,403);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM work_revisions WHERE work_id=?',[id]).n,1);
});
test('current classroom teacher can only read associated works; scoped handoff token cannot read another lesson in same class',async t=>{
  const f=await fixture(t), scope={meeting_id:f.meeting,class_id:f.cls};
  const live=(await f.create(f.student,'lesson-now',undefined,{},scope)).json().data;
  const past=(await f.create(f.student,'lesson-past',f.historic)).json().data;
  const legacy=(await f.create(f.student,'lesson-legacy',undefined,{class_id:f.cls})).json().data;
  assert.deepEqual([live.meeting_id,live.class_id],[f.meeting,f.cls]);
  const list=await f.call(f.student,'GET',cloud,undefined,scope);assert.deepEqual(list.json().data.map(x=>x.id),[live.id]);
  for(const id of [past.id,legacy.id]){
    assert.equal((await f.call(f.student,'GET',cloud+'/'+id,undefined,scope)).statusCode,403);
    assert.equal((await f.call(f.student,'PUT',cloud+'/'+id,{title:'bad'},scope)).statusCode,403);
  }
  const teacher=await f.call(f.teacher,'GET',cloud+'/'+live.id);assert.equal(teacher.statusCode,200,teacher.body);assert.equal(teacher.json().data.can_edit,false);
  assert.equal((await f.call(f.teacher,'PUT',cloud+'/'+live.id,{title:'bad'})).statusCode,403);
  assert.equal((await f.call(f.peer,'GET',cloud+'/'+live.id)).statusCode,403);
  assert.equal((await f.call(f.foreignTeacher,'GET',cloud+'/'+live.id)).statusCode,404);
  assert.equal((await f.call(f.absent,'GET',cloud+'/'+live.id)).statusCode,403);
  assert.equal((await f.call(f.student,'GET',cloud+'?meeting_id='+f.historic,undefined,scope)).statusCode,403);
  run(f.db,"UPDATE meetings SET state='ended' WHERE id=?",[f.meeting]);
  assert.equal((await f.call(f.student,'GET',cloud+'/'+live.id,undefined,scope)).statusCode,401);
});
test('v1 migration adds nullable meeting association atomically without changing existing works or guessing history',t=>{
  const dir=temp(t), file=path.join(dir,'v1.sqlite');let db=openDb(file), d=data(db);
  const id=insertRow(db,'works',{org_id:d.org,user_id:d.student,class_id:d.cls,project_id:'old-personal',title:'Old record'});
  const before=row(db,'SELECT id,class_id,title,project_id FROM works WHERE id=?',[id]);
  if(columns(db,'works').includes('meeting_id')){
    db.exec('DROP TRIGGER IF EXISTS privacy_draft_proof_insert; DROP TRIGGER IF EXISTS privacy_draft_proof_retire; DROP INDEX IF EXISTS idx_works_org_meeting; ALTER TABLE works DROP COLUMN meeting_id;');
  }
  db.exec('PRAGMA user_version=1');db.close();
  db=openDb(file);
  assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
  assert.ok(columns(db,'works').includes('meeting_id'));
  assert.deepEqual(row(db,'SELECT id,class_id,title,project_id FROM works WHERE id=?',[id]),before);
  assert.equal(row(db,'SELECT meeting_id FROM works WHERE id=?',[id]).meeting_id,null);
  db.close();db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT COUNT(*) n FROM works').n,1);db.close();
});
test('ambiguous legacy duplicate project IDs are not guessed, linked or overwritten',async t=>{
  const f=await fixture(t);
  const a=insertRow(f.db,'works',{org_id:f.org,user_id:f.student,class_id:f.cls,project_id:'duplicate',title:'Original A'});
  const b=insertRow(f.db,'works',{org_id:f.org,user_id:f.student,class_id:f.cls,project_id:'duplicate',title:'Original B'});
  assert.equal((await f.create(f.student,'duplicate',undefined)).statusCode,409);
  assert.equal((await f.create(f.student,'duplicate',f.meeting)).statusCode,409);
  assert.equal(row(f.db,'SELECT title FROM works WHERE id=?',[a]).title,'Original A');
  assert.equal(row(f.db,'SELECT title FROM works WHERE id=?',[b]).title,'Original B');
});
test('bad preexisting classroom association rejects migration without rewriting or advancing version',t=>{
  const dir=temp(t), file=path.join(dir,'bad-v1.sqlite');let db=openDb(file), d=data(db);
  if(!columns(db,'works').includes('meeting_id'))db.exec('ALTER TABLE works ADD COLUMN meeting_id INTEGER');
  insertRow(db,'works',{org_id:d.org,user_id:d.student,class_id:d.cls,meeting_id:d.foreignMeeting,project_id:'wrong',title:'Bad relation'});
  db.exec('PRAGMA user_version=1');db.close();
  assert.throws(()=>openDb(file),/works_meeting|integrity/i);
  db=new DatabaseSync(file);
  assert.equal(row(db,'PRAGMA user_version').user_version,1);
  assert.equal(row(db,'SELECT meeting_id FROM works').meeting_id,d.foreignMeeting);
  db.close();
});
test('preflight permits a valid historical association after leaving a class but rejects a missing attendance relation',t=>{
  const dir=temp(t), file=path.join(dir,'historic-v1.sqlite');let db=openDb(file), d=data(db);
  if(!columns(db,'works').includes('meeting_id'))db.exec('ALTER TABLE works ADD COLUMN meeting_id INTEGER');
  const w=insertRow(db,'works',{org_id:d.org,user_id:d.student,class_id:d.cls,meeting_id:d.historic,project_id:'historical',title:'Original work'});
  run(db,'DELETE FROM class_members WHERE class_id=? AND user_id=?',[d.cls,d.student]);
  run(db,"UPDATE classes SET status='archived' WHERE id=?",[d.cls]);
  db.exec('PRAGMA user_version=1');db.close();
  db=openDb(file);
  assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
  assert.equal(row(db,'SELECT meeting_id FROM works WHERE id=?',[w]).meeting_id,d.historic);
  run(db,'DELETE FROM meeting_members WHERE meeting_id=? AND user_id=?',[d.historic,d.student]);
  db.exec('PRAGMA user_version=1');db.close();
  assert.throws(()=>openDb(file),/works_meeting|integrity/i);
  db=new DatabaseSync(file);assert.equal(row(db,'PRAGMA user_version').user_version,1);db.close();
});
