#!/usr/bin/env node
// Teacher workspace integrated smoke. Build desktop renderer first:
// npm run build:desktop && node scripts/teacher-ui-smoke.mjs
// Real Fastify API + isolated SQLite and bundled desktop renderer. Only native project
// IPC is mocked. The student joins and uses the offline demo model through actual API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(root,'admin-web/node_modules/playwright-core'));
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dist=path.join(root,'desktop/dist');
assert.ok(fs.existsSync(path.join(dist,'index.html')),'Build desktop renderer first');
const temp=fs.mkdtempSync('/tmp/kaka-teacher-ui-');
process.env.NODE_ENV='test';process.env.KAKA_DATA_DIR=temp;process.env.KAKA_DB=path.join(temp,'teacher.sqlite');
process.env.KAKA_RUNTIME_DIR=path.join(temp,'no-runtime');process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');process.env.KAKA_TOKEN_TTL='3600';
const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');
const {buildApp}=await import('../cloud-api/src/app.js');
let db,app,browser;
const passed=[];
const check=async(name,fn)=>{await fn();passed.push(name);console.log('PASS '+name);};
const mustSee=async locator=>locator.waitFor({state:'visible',timeout:10000});
const mustNot=async locator=>assert.equal(await locator.count(),0);
const expectValue=async(locator,value)=>{await mustSee(locator);assert.equal(await locator.inputValue(),String(value));};
try {
  db=openDb(process.env.KAKA_DB);
  const org=insertRow(db,'orgs',{name:'Synthetic Teaching Org A',code:'TEACH-A',balance_points:1000});
  const orgB=insertRow(db,'orgs',{name:'Synthetic Teaching Org B',code:'TEACH-B',balance_points:1000});
  const pw=crypto.randomBytes(18).toString('base64url');let n=0;
  const add=(role,org_id,name)=>{
    const id=insertRow(db,'users',{phone:'1398866'+String(++n).padStart(4,'0'),name,role,org_id,status:'active',password_hash:hashPassword(pw)});
    return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id])),role,name};
  };
  const teacher=add('teacher',org,'TEST 任课教师'),peer=add('teacher',org,'TEST 其他教师');
  const student=add('student',org,'TEST 学员小枫'),absent=add('student',org,'TEST 学员小南');
  const peerStudent=add('student',org,'TEST 他班学员'),foreignTeacher=add('teacher',orgB,'TEST 外校教师'),foreignStudent=add('student',orgB,'TEST 外校学员');
  const admin=add('org_admin',org,'TEST 机构管理员'),platform=add('platform_admin',null,'TEST 总管理员');
  const classA=insertRow(db,'classes',{org_id:org,name:'TEST 任教班 A',teacher_id:teacher.id,status:'active',schedule_json:JSON.stringify([{weekday:1,time:'14:00',title:'测试课程表'}])});
  const classB=insertRow(db,'classes',{org_id:org,name:'TEST 同机构他班 B',teacher_id:peer.id,status:'active'});
  const classC=insertRow(db,'classes',{org_id:orgB,name:'TEST 外机构班 C',teacher_id:foreignTeacher.id,status:'active'});
  for(const [class_id,user_id] of [[classA,student.id],[classA,absent.id],[classB,peerStudent.id],[classC,foreignStudent.id]])insertRow(db,'class_members',{class_id,user_id});
  const official=insertRow(db,'course_series',{source:'official',title:'TEST 首个官方课包',status:'published'});
  insertRow(db,'lessons',{series_id:official,title:'TEST 官方课时',status:'published',position:1});
  const course=insertRow(db,'course_series',{org_id:org,source:'school',title:'TEST 创作校本课包',description:'合成备课课包',status:'published'});
  const lesson=insertRow(db,'lessons',{series_id:course,title:'TEST 课堂课时一',summary:'测试课堂内容',status:'published',position:1});
  const draftLesson=insertRow(db,'lessons',{series_id:course,title:'TEST 未发布课时',status:'draft',position:2});
  const foreignCourse=insertRow(db,'course_series',{org_id:orgB,source:'school',title:'TEST 外校私有课包',status:'draft'});
  insertRow(db,'prompt_templates',{lesson_id:lesson,title:'TEST 内置提示词',body:'教师和学生均可使用的合成提示词'});
  insertRow(db,'lesson_notes',{lesson_id:lesson,teacher_id:peer.id,body:'TEST OTHER TEACHER NOTE'});
  insertRow(db,'prompt_overrides',{lesson_id:lesson,teacher_id:peer.id,title:'OTHER TEACHER',body:'TEST OTHER TEACHER PRIVATE PROMPT'});
  app=await buildApp({db,cloudDir:path.join(temp,'cloud')});
  const api=(actor,method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+actor.token}});
  app.get('/__teacher_desktop/*',async(req,reply)=>{
    const rel=req.params['*']||'index.html',f=path.resolve(dist,rel);
    if(!f.startsWith(dist+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile())return reply.code(404).send('');
    const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'}[path.extname(f)];
    return reply.type(type||'application/octet-stream').send(fs.createReadStream(f));
  });
  const makeWork=async(actor,class_id,title,withRevision=false)=>{
    const response=await api(actor,'POST','/api/org/cloud/works',{project_id:'ui-test-'+title,kind:'web',title,class_id});
    assert.equal(response.statusCode,201,response.body);const id=response.json().data.id;
    if(!withRevision)return id;
    const rev=await api(actor,'POST','/api/org/cloud/works/'+id+'/revisions',{files:[{path:'index.html',encoding:'utf8',content:'<h1>TEST STUDENT SNAPSHOT</h1>'}],note:'TEST 教学版本说明'});
    assert.equal(rev.statusCode,201,rev.body);
    return id;
  };
  const classWork=await makeWork(student,classA,'TEST 教学关联作品',true);
  const privateWork=await makeWork(student,null,'TEST 学员私人作品');
  const peerWork=await makeWork(peerStudent,classB,'TEST 他班作品');
  await makeWork(foreignStudent,classC,'TEST 外校作品');
  const base=await app.listen({host:'127.0.0.1',port:0});
  browser=await chromium.launch({executablePath:chrome,headless:true,args:['--no-sandbox']});
  async function desktopPage(actor){
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await context.route('**/*',route=>{
      const url=route.request().url();
      return url.startsWith(base+'/')||url.startsWith('data:')||url.startsWith('blob:')?route.continue():route.abort('blockedbyclient');
    });
    const page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',dialog=>dialog.accept());
    await page.addInitScript(({token,base})=>{
      const request=async(method,uri,body)=>{
        const res=await fetch(base+uri,{method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
        const data=await res.json();return {ok:res.ok,status:res.status,data,error:data.error};
      };
      const me=async()=>{const r=await request('GET','/api/auth/me');return r.ok?{ok:true,user:r.data.user,org:r.data.org,capabilities:r.data.capabilities}:{ok:false,status:r.status,error:r.error};};
      const engine={state:'ready',ready:true,version:'fixture',model:'kaka-local',models:[],mode:'demo'};
      const meta={id:'test-project',title:'Test local project',cloudStatus:'local'};
      const noChange=()=>()=>{};
      window.kaka={
        app:{info:async()=>({version:'fixture',engine,engineOnline:true,apiBase:base,paths:{projects:'test-fixture-only'},legacy_projects_pending:false}),openProjectsDir:async()=>{},updateInfo:async()=>({has_update:false})},
        auth:{me,logout:async()=>({ok:true}),onInvalidated:noChange},
        cloud:{request:({method='GET',path,body})=>request(method,path,body)},
        engine:{status:async()=>engine,onEvent:noChange,cancel:async()=>({ok:true})},
        projects:{list:async()=>[meta],create:async()=>meta,get:async()=>({meta,messages:[],files:[]}),onRunEvent:noChange,files:async()=>[],read:async()=>({content:''})},
      };
    },{token:actor.token,base});
    await page.goto(base+'/__teacher_desktop/index.html',{waitUntil:'domcontentloaded'});
    return {context,page,errors};
  }
  const nav=(page,name)=>page.locator('.km-sidenav').getByRole('button',{name,exact:true});
  for(const actor of [student,admin,platform]){
    await check(actor.role+' 不显示教师专属入口',async()=>{
      const {context,page,errors}=await desktopPage(actor);
      try {
        if(actor.role==='platform_admin')await mustSee(page.getByText(/请使用平台管理后台/).first());
        else await mustSee(page.locator('.km-sidenav'));
        await mustNot(nav(page,'教师工作台'));await mustNot(nav(page,'课堂管理'));await mustNot(page.getByTestId('teacher-prep'));
        assert.deepEqual(errors,[]);
      }finally{await context.close();}
    });
  }
  const {context,page,errors}=await desktopPage(teacher);
  try {
    const workbench=page.getByTestId('teacher-prep');
    const classPane=page.getByTestId('teacher-classes-pane');
    const coursesPane=page.getByTestId('teacher-courses-pane');
    const lessonPane=page.getByTestId('teacher-lesson-prep');
    const workPane=page.getByTestId('teacher-works-pane');
    const note='TEST 新备课备注：用真实保存重读证明持久化';
    const promptTitle='TEST 新个人提示词';
    const promptBody='TEST 让学员先观察，再写出自己的创意';
    const openPrep=async()=>{
      await mustSee(nav(page,'教师工作台'));await nav(page,'教师工作台').click();
      await mustSee(workbench);
    };
    const selectLesson=async()=>{
      await workbench.getByRole('tab',{name:'备课中心'}).click();
      await mustSee(coursesPane.getByRole('button',{name:/TEST 创作校本课包/}));
      await coursesPane.getByRole('button',{name:/TEST 创作校本课包/}).click();
      await coursesPane.getByRole('button',{name:/TEST 课堂课时一/}).click();
      await mustSee(lessonPane.getByLabel('个人提示词内容'));
    };
    await check('教师本人班列表/学生名单仅显示任教范围',async()=>{
      await openPrep();await mustSee(nav(page,'课堂管理'));
      await workbench.getByRole('tab',{name:'我的班级'}).click();
      await mustSee(classPane.getByRole('button',{name:/TEST 任教班 A/}));
      await classPane.getByRole('button',{name:/TEST 任教班 A/}).click();
      await mustSee(classPane.getByRole('row').filter({hasText:student.name}));await mustSee(classPane.getByRole('row').filter({hasText:absent.name}));
      await mustNot(classPane.getByText('TEST 同机构他班 B',{exact:true}));await mustNot(classPane.getByText('TEST 外机构班 C',{exact:true}));await mustNot(classPane.getByRole('row').filter({hasText:peerStudent.name}));
      assert.ok(!(await classPane.innerText()).includes(row(db,'SELECT phone FROM users WHERE id=?',[student.id]).phone));
    });
    await check('备课备注/个人提示词真实保存，重载前端后重新读取',async()=>{
      await selectLesson();
      await mustSee(lessonPane.getByText('TEST 内置提示词',{exact:true}));
      await mustNot(coursesPane.getByText('TEST 外校私有课包',{exact:true}));
      await expectValue(lessonPane.getByLabel('个人备课备注'),'');
      await lessonPane.getByLabel('个人备课备注').fill(note);
      await lessonPane.getByRole('button',{name:'保存备课备注',exact:true}).click();
      await mustSee(lessonPane.getByText('个人备课备注已保存。',{exact:true}));
      await lessonPane.getByLabel('个人提示词标题').fill(promptTitle);
      await lessonPane.getByLabel('个人提示词内容').fill(promptBody);
      await lessonPane.getByLabel('个人提示词说明').fill('TEST 个人说明');
      await lessonPane.getByRole('button',{name:'保存个人提示词',exact:true}).click();
      await mustSee(lessonPane.getByText('个人提示词已保存。',{exact:true}));
      assert.equal(row(db,'SELECT body FROM lesson_notes WHERE lesson_id=? AND teacher_id=?',[lesson,teacher.id]).body,note);
      assert.equal(row(db,'SELECT body FROM prompt_overrides WHERE lesson_id=? AND teacher_id=?',[lesson,teacher.id]).body,promptBody);
      assert.equal(row(db,'SELECT body FROM lesson_notes WHERE lesson_id=? AND teacher_id=?',[lesson,peer.id]).body,'TEST OTHER TEACHER NOTE');
      await page.reload({waitUntil:'domcontentloaded'});await openPrep();await selectLesson();
      await expectValue(lessonPane.getByLabel('个人备课备注'),note);
      await expectValue(lessonPane.getByLabel('个人提示词标题'),promptTitle);
      await expectValue(lessonPane.getByLabel('个人提示词内容'),promptBody);
    });
    await check('教学作品只读详情、版本和快照权限一致',async()=>{
      await workbench.getByRole('tab',{name:'教学作品'}).click();
      await mustSee(workPane.getByLabel('教学作品班级'));
      await workPane.getByLabel('教学作品班级').selectOption(String(classA));
      await mustSee(workPane.getByLabel('查看作品 TEST 教学关联作品'));
      await mustNot(workPane.getByText('TEST 学员私人作品',{exact:true}));
      await mustNot(workPane.getByText('TEST 他班作品',{exact:true}));
      await workPane.getByLabel('查看作品 TEST 教学关联作品').click();
      const detail=page.getByTestId('teaching-work-detail');
      await mustSee(detail.getByText('TEST 教学版本说明',{exact:true}));
      await mustNot(detail.getByRole('button',{name:/编辑|发布|删除|同步/}));
      const latest=row(db,'SELECT current_revision_id FROM works WHERE id=?',[classWork]).current_revision_id;
      const snapshot=await api(teacher,'GET','/api/org/cloud/works/'+classWork+'/revisions/'+latest+'/files');
      assert.equal(snapshot.statusCode,200,snapshot.body);assert.match(Buffer.from(snapshot.json().data.files[0].content,'base64').toString(),/TEST STUDENT SNAPSHOT/);
      assert.equal((await api(teacher,'PUT','/api/org/cloud/works/'+classWork,{title:'forbidden'})).statusCode,403);
      assert.equal(row(db,'SELECT title FROM works WHERE id=?',[classWork]).title,'TEST 教学关联作品');
      assert.equal((await api(teacher,'GET','/api/org/cloud/works/'+privateWork)).statusCode,403);
      assert.equal((await api(teacher,'GET','/api/org/cloud/works/'+peerWork)).statusCode,403);
    });
    const classroom=page.getByTestId('teacher-classroom');
    let meetingId,meetingCode;
    await check('课堂管理可选择自己班级与已发布课时，真实开课生成课堂码',async()=>{
      // Open from a non-first course's prep pane, preserving selected lesson and series.
      await openPrep();await selectLesson();await workbench.getByRole('button',{name:'选择此课时开课',exact:true}).click();await mustSee(classroom);
      const cls=classroom.getByLabel('任教班级'),series=classroom.getByLabel('已发布课程'),lessonField=classroom.getByLabel('课堂课时');
      await cls.selectOption(String(classA));
      await page.waitForFunction(({course,lesson})=>document.querySelector('[aria-label="已发布课程"]')?.value===String(course)&&document.querySelector('[aria-label="课堂课时"]')?.value===String(lesson),{course,lesson},{timeout:10000});
      await series.selectOption(String(course));
      await lessonField.selectOption(String(lesson));
      const classOptions=await cls.locator('option').allTextContents(),courseOptions=await series.locator('option').allTextContents(),lessonOptions=await lessonField.locator('option').allTextContents();
      assert.ok(!classOptions.some(x=>x.includes('他班 B')||x.includes('外机构班 C')));
      assert.ok(!courseOptions.some(x=>x.includes('外校私有课包')));
      assert.ok(!lessonOptions.some(x=>x.includes('未发布课时')));
      await classroom.getByLabel('课堂标题').fill('TEST 前端真实课堂');
      await classroom.getByLabel('每名学员 AI 次数').fill('2');
      await classroom.getByRole('button',{name:'确认开课',exact:true}).click();
      const code=classroom.locator('[aria-label="课堂码"]');await mustSee(code);meetingCode=(await code.innerText()).trim();
      assert.match(meetingCode,/^[0-9]{6}$/);
      const m=row(db,'SELECT * FROM meetings WHERE org_id=? AND class_id=? AND state=?',[org,classA,'live']);
      assert.ok(m);meetingId=m.id;assert.equal(m.join_code,meetingCode);assert.equal(m.lesson_id,lesson);assert.equal(m.opened_by,teacher.id);assert.equal(m.cap_per_student,2);
      await mustSee(classroom.getByRole('button',{name:'查看进行中的课堂',exact:true}));
      const table=classroom.getByRole('table',{name:'课堂签到与 AI 使用次数'});
      await mustSee(table.getByRole('row').filter({hasText:student.name}).getByText('未签到',{exact:true}));
    });
    await check('真实同班学生加入并消耗一次离线AI，教师刷新看到签到与剩余次数',async()=>{
      const joined=await api(student,'POST','/api/org/meetings/join',{join_code:meetingCode});assert.equal(joined.statusCode,200,joined.body);
      assert.equal((await api(peerStudent,'POST','/api/org/meetings/join',{join_code:meetingCode})).statusCode,403);
      const used=await api(student,'POST','/api/org/ai/chat',{model:'kaka-local',meeting_id:meetingId,messages:[{role:'user',content:'TEST 本地离线课堂'}]});
      assert.equal(used.statusCode,200,used.body);assert.match(used.json().data.demo_notice,/离线演示/);
      await classroom.getByRole('button',{name:'刷新课堂',exact:true}).click();
      const table=classroom.getByRole('table',{name:'课堂签到与 AI 使用次数'});
      const studentRow=table.getByRole('row').filter({hasText:student.name});
      const absentRow=table.getByRole('row').filter({hasText:absent.name});
      await mustSee(studentRow.getByText('已签到',{exact:true}));
      await mustSee(studentRow.getByText('1 / 2',{exact:true}));
      await mustSee(absentRow.getByText('未签到',{exact:true}));
      await mustSee(absentRow.getByText('2 / 2',{exact:true}));
      assert.equal((await studentRow.getByRole('cell').nth(2).innerText()).trim(),'1');
      assert.equal(row(db,'SELECT COUNT(*) n FROM meeting_members WHERE meeting_id=? AND user_id=?',[meetingId,student.id]).n,1);
      assert.equal(row(db,'SELECT COUNT(*) n FROM usage_records WHERE meeting_id=? AND user_id=?',[meetingId,student.id]).n,1);
    });
    await check('教师临时调整cap真实持久化，结束后只读且拒绝任何再调整',async()=>{
      const capInput=classroom.getByLabel('调整 AI 次数');await mustSee(capInput);
      await capInput.fill('4');
      await classroom.getByRole('button',{name:'保存次数',exact:true}).click();
      const studentRow=classroom.getByRole('table',{name:'课堂签到与 AI 使用次数'}).getByRole('row').filter({hasText:student.name});
      await mustSee(studentRow.getByText('3 / 4',{exact:true}));
      const updated=row(db,'SELECT cap_per_student,revision FROM meetings WHERE id=?',[meetingId]);
      assert.equal(updated.cap_per_student,4);assert.equal(updated.revision,2);
      assert.ok(row(db,"SELECT id FROM permission_audit_logs WHERE action='meeting.cap.update' AND target_id=?",[meetingId]));
      await classroom.getByRole('button',{name:'结束课堂',exact:true}).click();
      await mustSee(classroom.getByText(/历史课堂仅供查看/));
      await classroom.locator('[aria-label="课堂码"]').waitFor({state:'detached',timeout:10000});
      await classroom.getByLabel('调整 AI 次数').waitFor({state:'detached',timeout:10000});
      await mustNot(classroom.getByRole('button',{name:'结束课堂',exact:true}));
      assert.equal(row(db,'SELECT state FROM meetings WHERE id=?',[meetingId]).state,'ended');
      assert.equal((await api(teacher,'PUT','/api/org/meetings/'+meetingId+'/cap',{cap_per_student:5,revision:3})).statusCode,409);
      assert.equal((await api(absent,'POST','/api/org/meetings/join',{join_code:meetingCode})).statusCode,404);
      await classroom.getByRole('button',{name:'已结束',exact:true}).click();
      await mustSee(classroom.locator('.tc-meeting').filter({hasText:'TEST 前端真实课堂'}));
      await mustSee(studentRow.getByText('已签到',{exact:true}));await mustSee(studentRow.getByText('3 / 4',{exact:true}));
    });

    assert.deepEqual(errors,[],'unexpected renderer errors');
  }catch(e){console.error('Teacher UI diagnostic',JSON.stringify({errors,body:await page.locator('body').innerText().catch(()=>''),active:await page.locator('.km-sidenav .active').innerText({timeout:500}).catch(()=>null)}).slice(0,1800));throw e;}finally{await context.close();}
  console.log(JSON.stringify({passed:passed.length,verification:'real temporary API + bundled renderer, mock native IPC'},null,2));
}finally{
  try{await browser?.close();}finally{try {await app?.close();}finally{try{db?.close();}finally{fs.rmSync(temp,{recursive:true,force:true});}}}
}
