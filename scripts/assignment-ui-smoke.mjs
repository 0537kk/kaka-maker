#!/usr/bin/env node
// End-to-end assignment workflow: real temporary Fastify/SQLite with built admin and
// desktop renderer; native desktop bridge mocked. Student works use real immutable revisions.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');const require=createRequire(import.meta.url);
const {chromium}=require(path.join(root,'admin-web/node_modules/playwright-core'));
const dist=path.join(root,'desktop/dist'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-assignment-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'assignments.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
const {openDb,insertRow,row,rows}=await import('../cloud-api/src/db.js');const {buildApp}=await import('../cloud-api/src/app.js');const {signToken,hashPassword}=await import('../cloud-api/src/auth.js');
let db,app,browser;const passed=[];
const check=async(name,fn)=>{await fn();passed.push(name);console.log('PASS '+name);};
const see=loc=>loc.waitFor({state:'visible',timeout:10000});
const click=async(loc)=>{await see(loc);await loc.click();};
const fill=async(loc,val)=>{await see(loc);await loc.fill(val);};
const label=(scope,name)=>scope.getByLabel(name,{exact:true});const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
try{
 db=openDb(process.env.KAKA_DB);const org=insertRow(db,'orgs',{code:'ASS-A',name:'TEST 作业机构A',balance_points:1000}),foreignOrg=insertRow(db,'orgs',{code:'ASS-B',name:'TEST 作业机构B',balance_points:1000});
 let n=0;const add=(role,org_id,name)=>{const id=insertRow(db,'users',{phone:'1398977'+String(++n).padStart(4,'0'),name,role,org_id,status:'active',password_hash:hashPassword('synthetic-only')});const user=row(db,'SELECT * FROM users WHERE id=?',[id]);return {id,user,token:signToken(user)};};
 const teacher=add('teacher',org,'TEST 作业教师'),student=add('student',org,'TEST 作业学生'),absent=add('student',org,'TEST 待交学生'),otherTeacher=add('teacher',org,'TEST 他班教师'),otherStudent=add('student',org,'TEST 他班学员'),foreign=add('student',foreignOrg,'TEST 他机构学生'),admin=add('org_admin',org,'TEST 机构管理员'),platform=add('platform_admin',null,'TEST 总管理员');
 const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher.id,name:'TEST 下发班 A',status:'active'}),otherClass=insertRow(db,'classes',{org_id:org,teacher_id:otherTeacher.id,name:'TEST 他班 B',status:'active'});
 for(const [class_id,user_id] of [[cls,student.id],[cls,absent.id],[otherClass,otherStudent.id]])insertRow(db,'class_members',{class_id,user_id});
 const course=insertRow(db,'course_series',{source:'official',title:'TEST 学习记录课程',status:'published'});const lesson=insertRow(db,'lessons',{series_id:course,title:'TEST 学习记录课时',status:'published'});
 app=await buildApp({db,cloudDir:path.join(tmp,'cloud')});
 app.get('/__assignment_desktop/*',async(req,reply)=>{const f=path.resolve(dist,req.params['*']||'index.html');if(!f.startsWith(dist+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile())return reply.code(404).send('');const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'}[path.extname(f)];return reply.type(type||'application/octet-stream').send(fs.createReadStream(f));});
 const api=(actor,method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+actor.token}});
 const opened=await api(teacher,'POST','/api/org/meetings',{class_id:cls,lesson_id:lesson,title:'TEST 学习签到课堂',cap_per_student:3});assert.equal(opened.statusCode,201,opened.body);const meeting=opened.json().data;
 assert.equal((await api(student,'POST','/api/org/meetings/join',{join_code:meeting.join_code})).statusCode,200);
 async function createWork(actor,project,title){const r=await api(actor,'POST','/api/org/cloud/works',{project_id:project,title,kind:'web'});assert.equal(r.statusCode,201,r.body);return r.json().data.id;}
 const ownWork=await createWork(student,'private-personal-assignment','TEST 私人作品（明确交指定版本）');
 const foreignWork=await createWork(otherStudent,'other-assignment','TEST 不属于本人的作品');
 const addVersion=async(actor,work,marker)=>{const r=await api(actor,'POST',`/api/org/cloud/works/${work}/revisions`,{files:[{path:'index.html',content:`<h1>${marker}</h1>`,encoding:'utf8'}],note:marker});assert.equal(r.statusCode,201,r.body);return row(db,'SELECT * FROM work_revisions WHERE work_id=? ORDER BY number DESC LIMIT 1',[work]).id;};
 const r1=await addVersion(student,ownWork,'TEST SNAPSHOT FIRST'),r2=await addVersion(student,ownWork,'TEST SNAPSHOT SECOND');await addVersion(otherStudent,foreignWork,'TEST OTHER PRIVATE FILE');
 const base=await app.listen({host:'127.0.0.1',port:0});browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 async function pageFor(actor,{web=false,token=actor.token}={}){const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});await context.route('**/*',route=>{const u=route.request().url();return u.startsWith(base+'/')||u.startsWith('data:')||u.startsWith('blob:')?route.continue():route.abort('blockedbyclient');});const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  if(web){await page.addInitScript(({token})=>localStorage.setItem('kaka_admin_token',token),{token});await page.goto(base+'/org/assignments',{waitUntil:'domcontentloaded'});return {context,page,errors};}
  await page.addInitScript(({token,base})=>{const request=async(method,uri,body)=>{const res=await fetch(base+uri,{method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await res.json();return {ok:res.ok,status:res.status,data,error:data.error};};const me=async()=>{const r=await request('GET','/api/auth/me');return r.ok?{ok:true,user:r.data.user,org:r.data.org,capabilities:r.data.capabilities,session_epoch:1}:{ok:false,status:r.status,error:r.error};};const engine={state:'ready',ready:true,version:'fixture',mode:'demo',demo:true,model:'kaka-local',models:[]},meta={id:'p-existing-local',title:'TEST Local fixture',cloudStatus:'local'},off=()=>()=>{};window.kaka={app:{info:async()=>({version:'fixture',engine,engineOnline:true,apiBase:base,paths:{projects:'fixture'}}),openProjectsDir:async()=>{},updateInfo:async()=>({has_update:false})},auth:{me,logout:async()=>({ok:true}),onInvalidated:off},cloud:{request:({method='GET',path,body})=>request(method,path,body)},engine:{status:async()=>engine,onEvent:off,cancel:async()=>({ok:true})},projects:{list:async()=>[meta],create:async()=>({meta,messages:[],files:[]}),get:async()=>({meta,messages:[],files:[]}),files:async()=>[],read:async()=>({content:''}),onRunEvent:off}};},{token,base});await page.goto(base+'/__assignment_desktop/index.html',{waitUntil:'domcontentloaded'});return {context,page,errors};}
 const nav=(page,name)=>page.locator('.km-sidenav').getByRole('button',{name,exact:true});
 const teacherPage=await pageFor(teacher),studentPage=await pageFor(student);const tp=teacherPage.page,sp=studentPage.page;
 const troot=tp.getByTestId('teacher-assignments'),sroot=sp.getByTestId('student-assignments');
 let assignmentId;
 const assignmentTitle='TEST 教师发布星星作业',instructions='TEST 只向本人学员下发的作业说明';
 try{
  await click(nav(tp,'作业管理'));await see(troot);await click(nav(sp,'我的作业'));await see(sroot);
  await check('教师实际创建作业草稿并发布冻结名单，其他角色无教师入口',async()=>{
    assert.equal(await nav(sp,'作业管理').count(),0);assert.equal(await nav(tp,'我的作业').count(),0);
    await click(button(troot,'新建作业'));await label(troot,'作业班级').selectOption(String(cls));await fill(label(troot,'作业标题'),assignmentTitle);await fill(label(troot,'任务说明'),instructions);await click(button(troot,'保存草稿'));
    await see(troot.getByTestId('teacher-assignment-detail'));const a=row(db,'SELECT * FROM assignments WHERE title=?',[assignmentTitle]);assert.ok(a);assignmentId=a.id;assert.equal(a.status,'draft');
    await click(button(troot,'发布作业'));await click(button(troot,'确认发布'));await tp.waitForTimeout(350);
    assert.equal(row(db,'SELECT status FROM assignments WHERE id=?',[assignmentId]).status,'published');assert.deepEqual(rows(db,'SELECT student_id FROM assignment_recipients WHERE assignment_id=? ORDER BY student_id',[assignmentId]).map(x=>x.student_id),[student.id,absent.id]);
  });
  async function showStudent(){await click(nav(sp,'我的作业'));const refresh=sroot.getByRole('button',{name:/刷新/}).first();if(await refresh.isVisible().catch(()=>false))await refresh.click();await click(sroot.getByRole('button',{name:'查看作业 '+assignmentTitle}));await see(sroot.getByTestId('student-assignment-detail'));}
  async function submitVersion(version,attempt){const detail=sroot.getByTestId('student-assignment-detail');await label(detail,'选择云端作品').selectOption(String(ownWork));await label(detail,'选择提交版本').selectOption(String(version));await label(detail,'确认仅共享此选定版本').check();await click(button(detail,attempt===1?'提交作业':'重新提交作业'));await sp.waitForTimeout(350);const record=row(db,'SELECT * FROM assignment_submissions WHERE assignment_id=? AND student_id=? AND attempt_no=?',[assignmentId,student.id,attempt]);assert.ok(record);assert.equal(record.work_revision_id,version);return record;}
  await check('学生本人选择精确私人作品版本明确提交，不改变原归属',async()=>{
    await showStudent();await see(sroot.getByText(instructions,{exact:true}));const rec=await submitVersion(r1,1);assert.equal(rec.status,'submitted');const w=row(db,'SELECT class_id,meeting_id FROM works WHERE id=?',[ownWork]);assert.equal(w.class_id,null);assert.equal(w.meeting_id,null);assert.equal((await api(teacher,'GET',`/api/org/cloud/works/${ownWork}`)).statusCode,403);
  });
  async function refreshTeacher(){await click(nav(tp,'作业管理'));const refresh=troot.getByRole('button',{name:/刷新/}).first();if(await refresh.isVisible().catch(()=>false))await refresh.click();await see(troot.getByTestId('teacher-assignment-detail'));}
  await check('教师只读查看指定提交快照，退回作业并保留版本',async()=>{
    await refreshTeacher();await click(troot.getByRole('button',{name:'查看提交 '+student.user.name}));const detail=troot.getByTestId('teacher-submission-detail');await see(detail);await click(detail.getByRole('button',{name:'查看第 1 次提交'}));await see(troot.getByTestId('teacher-submission-files'));await see(troot.getByText(/TEST SNAPSHOT FIRST/).first());assert.ok(!(await troot.innerText()).includes('TEST SNAPSHOT SECOND'));
    await fill(label(detail,'点评内容'),'TEST 请完善颜色后重交');await click(button(detail,'退回重交'));await tp.waitForTimeout(350);assert.equal(row(db,'SELECT status FROM assignment_submissions WHERE assignment_id=? AND attempt_no=1',[assignmentId]).status,'returned');
  });
  await check('学生看到真实退回反馈并重交新版本，旧尝试保留',async()=>{
    await showStudent();await see(sroot.getByText('TEST 请完善颜色后重交',{exact:true}).first());const rec=await submitVersion(r2,2);assert.equal(rec.status,'submitted');assert.equal(row(db,'SELECT status FROM assignment_submissions WHERE assignment_id=? AND attempt_no=1',[assignmentId]).status,'returned');
  });
  await check('教师点评第二次提交，学生学习记录显示真实签到及作业',async()=>{
    await refreshTeacher();await click(troot.getByRole('button',{name:'查看提交 '+student.user.name}));const detail=troot.getByTestId('teacher-submission-detail');await click(detail.getByRole('button',{name:'查看第 2 次提交'}));await see(troot.getByText(/TEST SNAPSHOT SECOND/).first());await fill(label(detail,'点评内容'),'TEST 修改完成，做得好');await click(button(detail,'提交点评'));await tp.waitForTimeout(350);assert.equal(row(db,'SELECT status FROM assignment_submissions WHERE assignment_id=? AND attempt_no=2',[assignmentId]).status,'reviewed');
    await showStudent();await see(sroot.getByText('TEST 修改完成，做得好',{exact:true}).first());await click(sroot.getByRole('button',{name:'学习记录',exact:true}));await see(sroot.getByTestId('student-learning-records'));await see(sroot.getByText('TEST 学习签到课堂',{exact:true}).first());await see(sroot.getByText(assignmentTitle,{exact:true}).first());
  });
  await check('机构管理员Web仅监督汇总，不读私人作品和作业说明',async()=>{const w=await pageFor(admin,{web:true});try{await see(w.page.getByTestId('org-assignment-overview'));const tr=w.page.locator('tr').filter({hasText:assignmentTitle});await see(tr);assert.ok((await tr.innerText()).includes('TEST 下发班 A'));assert.equal(await w.page.getByText(instructions,{exact:true}).count(),0);assert.equal(await w.page.getByText('TEST 修改完成，做得好',{exact:true}).count(),0);assert.equal((await api(admin,'GET',`/api/org/assignments/${assignmentId}/submissions`)).statusCode,403);assert.deepEqual(w.errors,[]);}finally{await w.context.close();}});
  await check('他班学生不获派发；短时课堂交接不开放作业',async()=>{const u=await pageFor(otherStudent);try{await click(nav(u.page,'我的作业'));await see(u.page.getByTestId('student-assignments'));assert.equal(await u.page.getByText(assignmentTitle,{exact:true}).count(),0);}finally{await u.context.close();}assert.equal((await api(otherStudent,'GET',`/api/org/assignments/${assignmentId}`)).statusCode,403);const scoped=await pageFor(student,{token:signToken(student.user,{meeting_id:meeting.id,class_id:cls})});try{await see(scoped.page.getByTestId('student-classroom'));assert.equal(await nav(scoped.page,'我的作业').count(),0);}finally{await scoped.context.close();}});
  assert.deepEqual(teacherPage.errors,[]);assert.deepEqual(studentPage.errors,[]);
 }catch(e){console.error('Assignment UI diagnostic',JSON.stringify({teacherErrors:teacherPage.errors,studentErrors:studentPage.errors,teacher:await tp.locator('body').innerText().catch(()=>''),student:await sp.locator('body').innerText().catch(()=>'' )}).slice(0,2400));throw e;}finally{await teacherPage.context.close();await studentPage.context.close();}
 console.log(JSON.stringify({passed:passed.length,verification:'true temporary database/API, real desktop/admin renderers with native IPC fixture'},null,2));
}finally{try{await browser?.close();}finally{try{await app?.close();}finally{try{db?.close();}finally{fs.rmSync(tmp,{recursive:true,force:true});}}}}
