import test from 'node:test';
import assert from 'node:assert/strict';
import { studentClassroomAccess, studentClassroomSessionKey, normalizeCurrentClassroom, createStudentClassroomFlow } from '../src/pages/student-classroom.mjs';

const session={epoch:10,user:{id:12,org_id:3,role:'student',status:'active'},org:{id:3,status:'active'},capabilities:['class.read','meeting.read','work.manage']};
const initialFixture=(meetingId=7)=>({data:{
 meeting:{id:meetingId,class_id:5,lesson_id:6,org_id:3,opened_by:2,title:'课堂创作',state:'live',join_code:'123456',cap_per_student:3},
 class:{id:5,name:'创意班',org_id:3,teacher_id:2,members:[{phone:'secret-other-student'}]},
 lesson:{id:6,series_id:8,title:'小小动画师',summary:'创意课时',minutes:45,status:'published',private_notes:'secret-private'},
 course:{id:8,title:'AI 动画',org_id:3,source:'school',status:'published'},
 teacher_name:'陈老师',note:'secret-teacher-note',assets:[{id:1,title:'课堂素材',kind:'html',group_name:'资料',content:'<script>never-execute</script>',url:'javascript:alert(1)'}],
 prompts:[{id:'personal',source:'personal',title:'老师共享',body:'画一个星星'},{id:13,source:'builtin',title:'公共模板',body:'你的动画角色是什么？'},{id:14,source:'private',title:'secret-private',body:'secret-private-note'}],
 my_usage:{used:2,cap:3,remaining:1},members:[{name:'secret-member'}]
}});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
const invalid=(code='invalid_join_code',status=404)=>Object.assign(new Error('raw internal detail'),{code,status});

test('only verified student, matching active org, and explicit meeting.read may see classroom',()=>{
 assert.deepEqual(studentClassroomAccess(session),{read:true,join:true,create:true});
 const scoped={...session,capabilities:['meeting.read','work.manage','work.read','ai.use']};
 assert.deepEqual(studentClassroomAccess(scoped),{read:true,join:false,create:true});
 assert.equal(studentClassroomAccess({...session,capabilities:['meeting.read']}).create,false);
 assert.equal(studentClassroomAccess({...session,user:{...session.user,capabilities:['work.manage']}}).read,false);
 for(const role of ['teacher','org_admin','platform_admin'])assert.equal(studentClassroomAccess({...session,user:{...session.user,role}}).read,false);
 assert.equal(studentClassroomAccess({...session,org:{id:4,status:'active'}}).read,false);
 assert.notEqual(studentClassroomSessionKey(session),studentClassroomSessionKey({...session,epoch:11}));
});

test('current response is scoped and public fields alone are normalized; unsafe URLs and private data never retained',()=>{
 const value=normalizeCurrentClassroom(initialFixture(),session);
 assert.equal(value.meetingId,7);assert.equal(value.className,'创意班');assert.equal(value.teacherName,'陈老师');assert.equal(value.lessonTitle,'小小动画师');
 assert.deepEqual(value.usage,{used:2,cap:3,remaining:1});
 assert.equal(value.assets[0].content,'<script>never-execute</script>');assert.equal(value.prompts.length,2);
 assert.doesNotMatch(JSON.stringify(value),/secret-|javascript:|123456|join_code/);
 assert.equal(normalizeCurrentClassroom({data:null},session),null);
 const ended=initialFixture();ended.data.meeting.state='ended';assert.equal(normalizeCurrentClassroom(ended,session),null);
 const cross=initialFixture();cross.data.class.org_id=99;assert.throws(()=>normalizeCurrentClassroom(cross,session));
 const wrongLesson=initialFixture();wrongLesson.data.lesson.id=99;assert.throws(()=>normalizeCurrentClassroom(wrongLesson,session));
 const wrongCourse=initialFixture();wrongCourse.data.course.status='draft';assert.throws(()=>normalizeCurrentClassroom(wrongCourse,session));
});

test('join accepts exactly six digits and ignores POST context until authoritative GET current; duplicates locked',async()=>{
 const post=deferred(),calls=[];let snapshot;
 const flow=createStudentClassroomFlow({session,onChange:s=>snapshot=s,request:async(path,opts)=>{
  calls.push([path,opts]);if(path.endsWith('/join'))return post.promise;return initialFixture(9);
 }});
 assert.equal(await flow.join('12a456'),false);assert.equal(calls.length,0);assert.match(snapshot.actionError,/6 位/);
 const joining=flow.join(' 123456 ');assert.equal(snapshot.busy,'join');
 assert.equal(await flow.join('123456'),false);assert.equal(await flow.refresh(),false);
 assert.deepEqual(calls,[['/api/org/meetings/join',{method:'POST',body:{join_code:'123456'}}]]);
 post.resolve(initialFixture(8));assert.equal(await joining,true);
 assert.equal(calls[1][0],'/api/org/meetings/current');assert.equal(snapshot.current.meetingId,9);assert.equal(snapshot.busy,'');
});

test('failed join never publishes rejected classroom; only trusted current may be restored',async()=>{
 let snapshot,calls=0;const flow=createStudentClassroomFlow({session,onChange:s=>snapshot=s,request:async path=>{
  calls++;if(path.endsWith('/join'))throw invalid('not_in_class',403);return initialFixture();
 }});
 assert.equal(await flow.join('123456'),false);assert.equal(calls,2);
 assert.match(snapshot.actionError,/班级/);assert.equal(snapshot.current.meetingId,7);
 assert.doesNotMatch(JSON.stringify(snapshot),/raw internal/);
});

test('handoff resumes current without a join endpoint; refresh failure or ended clears private context and selection',async()=>{
 const scoped={...session,capabilities:['meeting.read','work.manage']};let snapshot,reply=initialFixture(),calls=0;
 const flow=createStudentClassroomFlow({session:scoped,onChange:s=>snapshot=s,request:async path=>{assert.equal(path,'/api/org/meetings/current');calls++;if(reply instanceof Error)throw reply;return reply;}});
 assert.equal(await flow.join('123456'),false);assert.equal(calls,0);
 await flow.refresh();assert.equal(snapshot.phase,'live');flow.selectPrompt(snapshot.current.prompts[0]);assert.ok(snapshot.selected);
 reply=invalid('session_revoked',401);await flow.refresh();
 assert.equal(snapshot.phase,'error');assert.equal(snapshot.current,null);assert.equal(snapshot.selected,null);
 reply=initialFixture();await flow.refresh();reply={data:null};await flow.refresh();
 assert.equal(snapshot.phase,'empty');assert.equal(snapshot.current,null);assert.equal(snapshot.selected,null);assert.equal(snapshot.seenLive,true);
});

test('start creates only new work from a revalidated current and optional explicit prompt; no AI request and duplicate lock',async()=>{
 let snapshot,created=[],calls=[];const pending=deferred();
 const flow=createStudentClassroomFlow({session,onChange:s=>snapshot=s,request:async(path)=>{calls.push(path);return initialFixture();},createWork:async payload=>{created.push(payload);return pending.promise;}});
 await flow.refresh();flow.selectPrompt(snapshot.current.prompts[0]);
 assert.equal(created.length,0);
 const creation=flow.create();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(await flow.create(),false);assert.equal(created.length,1);
 assert.deepEqual(created[0],{meetingId:7,draft:'画一个星星',title:'小小动画师 · 课堂创作'});
 assert.deepEqual(calls,['/api/org/meetings/current','/api/org/meetings/current']);
 pending.resolve({ok:true});assert.equal(await creation,true);assert.equal(snapshot.busy,'');
});

test('meeting switches, changed prompt, no work capability, and late account response can never create',async()=>{
 let reply=initialFixture(),snapshot,created=0;
 const flow=createStudentClassroomFlow({session,onChange:s=>snapshot=s,request:async()=>reply,createWork:async()=>{created++;}});
 await flow.refresh();flow.selectPrompt(snapshot.current.prompts[0]);
 reply=initialFixture();reply.data.prompts[0].body='新提示词';
 assert.equal(await flow.create(),false);assert.equal(created,0);assert.match(snapshot.actionError,/提示词/);assert.equal(snapshot.selected,null);
 reply=initialFixture(10);assert.equal(await flow.create(),false);assert.equal(created,0);assert.equal(snapshot.current.meetingId,10);
 const noWrite=createStudentClassroomFlow({session:{...session,capabilities:['meeting.read','class.read']},request:async()=>initialFixture(),createWork:async()=>{created++;}});
 await noWrite.refresh();assert.equal(await noWrite.create(),false);
 const pending=deferred();const late=createStudentClassroomFlow({session,request:()=>pending.promise,onChange:s=>snapshot=s,createWork:async()=>{created++;}});
 const refresh=late.refresh();late.dispose();const before=snapshot;pending.resolve(initialFixture(100));await refresh;assert.equal(snapshot,before);assert.equal(created,0);
});
