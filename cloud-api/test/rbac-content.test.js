
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, insertRow, row, run } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { signToken, hashPassword } from '../src/auth.js';

test('课程及作品权限：机构、班级、所有权、发布版本分别检查', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rbac-content-'));
  const db=openDb(path.join(dir,'test.sqlite'));
  const org=insertRow(db,'orgs',{name:'机构A',code:'A',status:'active'});
  const other=insertRow(db,'orgs',{name:'机构B',code:'B',status:'active'});
  let n=0; const hash=hashPassword('test-only-pass');
  function user(role,org_id=org) {
    const id=insertRow(db,'users',{phone:'19900000'+String(++n).padStart(3,'0'),password_hash:hash,name:role+n,role,org_id,status:'active'});
    return row(db,'SELECT * FROM users WHERE id=?',[id]);
  }
  const root=user('platform_admin',null), manager=user('org_admin'), teacher=user('teacher'), colleague=user('teacher'), student=user('student'), peer=user('student'), stranger=user('student',other), foreignTeacher=user('teacher',other);
  const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher.id,name:'教师A班'}), cls2=insertRow(db,'classes',{org_id:org,teacher_id:colleague.id,name:'教师B班'}), foreignCls=insertRow(db,'classes',{org_id:other,teacher_id:foreignTeacher.id,name:'机构B班'});
  run(db,'INSERT INTO class_members(class_id,user_id) VALUES (?,?),(?,?)',[cls,student.id,cls2,peer.id]);
  function course(org_id,source,status,plaza_status=null) {
    return insertRow(db,'course_series',{title:source+status,org_id,source,status,plaza_status});
  }
  const pub=course(org,'school','published'), draft=course(org,'school','draft'), official=course(null,'official','published'), plaza=course(other,'school','published','approved'), otherDraft=course(other,'school','draft');
  const publishedLesson=insertRow(db,'lessons',{series_id:pub,title:'学习课时',status:'published'});
  const archivedLesson=insertRow(db,'lessons',{series_id:pub,title:'归档课时',status:'archived'});
  const officialLesson=insertRow(db,'lessons',{series_id:official,title:'官方课时',status:'published'});
  const plazaLesson=insertRow(db,'lessons',{series_id:plaza,title:'广场课时',status:'published'});
  for(const u of [teacher,colleague,foreignTeacher]) {
    run(db,'INSERT INTO lesson_notes(lesson_id,teacher_id,body) VALUES(?,?,?)',[officialLesson,u.id,'private-'+u.id]);
    run(db,'INSERT INTO prompt_overrides(lesson_id,teacher_id,title,body) VALUES(?,?,?,?)',[officialLesson,u.id,'private','private-'+u.id]);
  }
  const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
  t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const request=async (user,method,url,payload,expected=200,scope)=>{
    const r=await app.inject({method,url,headers:{authorization:'Bearer '+signToken(user,scope)},...(payload===undefined?{}:{payload})});
    assert.equal(r.statusCode,expected,`${user.role} ${method} ${url}: ${r.body}`);
    return r.json();
  };
  const ids=(r)=>r.data.map(x=>x.id);
  await t.test('学生只读已发布课包/课时，教师备课不可仿冒，官方/广场内容只读',async()=>{
    assert.deepEqual(new Set(ids(await request(student,'GET','/api/org/courses'))),new Set([pub,official,plaza]));
    await request(student,'GET','/api/org/courses/'+draft,undefined,404);
    await request(teacher,'GET','/api/org/courses/'+otherDraft,undefined,404);
    assert.deepEqual((await request(student,'GET','/api/org/courses/'+pub)).data.lessons.map(x=>x.id),[publishedLesson]);
    await request(student,'GET','/api/org/courses/'+official+'?teacher_id='+foreignTeacher.id,undefined,403);
    await request(teacher,'GET','/api/org/courses/'+official+'?teacher_id='+colleague.id,undefined,403);
    assert.equal((await request(teacher,'GET','/api/org/courses/'+official)).data.lessons[0].note.body,'private-'+teacher.id);
    await request(manager,'GET','/api/org/lessons/'+officialLesson+'/prompt-board?teacher_id='+foreignTeacher.id,undefined,404);
    await request(teacher,'PUT','/api/org/lessons/'+publishedLesson+'/override',{body:'本教师个人提示词'});
    await request(student,'PUT','/api/org/lessons/'+publishedLesson+'/override',{body:'不能修改'},403);
    await request(manager,'PUT','/api/org/lessons/'+plazaLesson,{title:'不能修改'},403);
    await request(manager,'PUT','/api/org/courses/'+official,{title:'不能修改'},403);
    await request(root,'PUT','/api/admin/courses/'+official,{title:'平台标题'});
    await request(manager,'PUT','/api/org/lessons/'+archivedLesson,{title:'管理归档课时'});
  });
  await t.test('作品仅本人管理；教师只读关联教学作品；正式发布版本不泄露草稿与KV',async()=>{
    const make=async(u,payload)=> (await request(u,'POST','/api/org/cloud/works',payload,201)).data;
    await request(student,'POST','/api/org/cloud/works',{project_id:'bad',class_id:cls2,title:'无权班级'},400);
    await request(student,'POST','/api/org/cloud/works',{project_id:'bad2',class_id:foreignCls,title:'跨机构'},400);
    const personal=await make(student,{project_id:'private',title:'个人项目'});
    assert.equal(personal.class_id,null);
    const work=await make(student,{project_id:'lesson',class_id:cls,title:'教学项目'});
    assert.equal(work.class_id,cls);
    await request(student,'POST','/api/org/cloud/works',{project_id:'lesson',class_id:cls2,title:'错误关联'},400);
    const ordinary=await make(stranger,{project_id:'unrelated',title:'机构外私人作品'}); assert.equal(ordinary.class_id,null);
    const uri='/api/org/cloud/works/'+work.id;
    const file=(body)=>({files:[{path:'index.html',content:body}]});
    const rev1=(await request(student,'POST',uri+'/revisions',file('正式发布'),201)).revision.id;
    await request(student,'POST',uri+'/publish',{});
    const rev2=(await request(student,'POST',uri+'/revisions',file('尚未发布'),201)).revision.id;
    await request(student,'PUT',uri+'/kv/private',{value:'隐私KV'});
    assert.equal((await request(teacher,'GET',uri)).data.can_edit,false);
    assert.ok(ids(await request(teacher,'GET','/api/org/cloud/works')).includes(work.id));
    assert.ok(!ids(await request(teacher,'GET','/api/org/cloud/works')).includes(personal.id));
    await request(teacher,'GET','/api/org/cloud/works/'+personal.id,undefined,403);
    await request(colleague,'GET',uri,undefined,403);
    await request(teacher,'PUT',uri,{title:'篡改'},403);
    await request(manager,'POST',uri+'/unpublish',{},403);
    await request(manager,'GET',uri+'/revisions',undefined,403);
    await request(teacher,'GET',uri+'/kv',undefined,403);
    await request(peer,'GET',uri+'/revisions/'+rev2+'/files',undefined,403);
    const publicDetail=(await request(stranger,'GET','/api/org/works/community/'+work.id)).data;
    assert.equal(publicDetail.published_revision.id,rev1); assert.equal(publicDetail.current_revision_id,undefined);
    assert.equal(publicDetail.project_id,undefined); assert.deepEqual(publicDetail.kv,[]);
    assert.equal(Buffer.from(publicDetail.files[0].content,'base64').toString(),'正式发布');
    await request(manager,'POST','/api/org/lessons/'+officialLesson+'/examples',{work_id:work.id},403);
    await request(manager,'POST','/api/org/lessons/'+publishedLesson+'/examples',{work_id:work.id},201);
    const live=insertRow(db,'meetings',{org_id:org,class_id:cls,lesson_id:publishedLesson,opened_by:teacher.id,state:'live'});
    run(db,'INSERT INTO meeting_members(meeting_id,user_id) VALUES(?,?)',[live,student.id]);
    const scope={meeting_id:live,class_id:cls};
    await request(student,'GET','/api/org/cloud/works/'+personal.id,undefined,403,scope);
    assert.equal((await request(student,'POST','/api/org/cloud/works',{project_id:'classwork',title:'课堂项目'},201,scope)).data.class_id,cls);
    await request(student,'POST','/api/org/cloud/works',{project_id:'classwork',class_id:cls2,title:'换班'},403,scope);
    await request(student,'POST',uri+'/unpublish',{});
    await request(peer,'GET','/api/org/works/community/'+work.id,undefined,404);
    assert.deepEqual((await request(student,'GET','/api/org/courses/'+pub)).data.lessons[0].examples,[]);
  });
});
