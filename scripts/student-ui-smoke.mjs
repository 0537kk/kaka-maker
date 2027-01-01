#!/usr/bin/env node
// Isolated student flow: actual rendered UI + real temporary API/SQLite.
// Native bridge is a deterministic fixture; no model supplier or real account is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(root,'admin-web/node_modules/playwright-core'));
const dist=path.join(root,'desktop/dist');
assert.ok(fs.existsSync(path.join(dist,'index.html')),'Build desktop renderer first');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-student-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'fixture.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
const {buildApp}=await import('../cloud-api/src/app.js');
const {signToken,hashPassword}=await import('../cloud-api/src/auth.js');
let db,app,browser;
const passed=[];
const check=async(name,fn)=>{await fn();passed.push(name);console.log('PASS '+name);};
const see=locator=>locator.waitFor({state:'visible',timeout:10000});
const hide=locator=>locator.waitFor({state:'hidden',timeout:10000});
try{
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'TEST School',code:'STUD-A',balance_points:1000});
 const orgB=insertRow(db,'orgs',{name:'TEST Other School',code:'STUD-B',balance_points:1000});
 let n=0;const add=(role,org_id,name)=>{const id=insertRow(db,'users',{phone:'1398877'+String(++n).padStart(4,'0'),name,role,org_id,status:'active',password_hash:hashPassword('synthetic-only')});const user=row(db,'SELECT * FROM users WHERE id=?',[id]);return {id,user,token:signToken(user)};};
 const teacher=add('teacher',org,'TEST Teacher'),student=add('student',org,'TEST Student'),outsider=add('student',org,'TEST Other Class'),foreign=add('student',orgB,'TEST Other Org'),admin=add('org_admin',org,'TEST Admin'),platform=add('platform_admin',null,'TEST Platform');
 const classId=insertRow(db,'classes',{org_id:org,name:'TEST 学生课堂班',teacher_id:teacher.id,status:'active'});
 insertRow(db,'class_members',{class_id:classId,user_id:student.id});
 const course=insertRow(db,'course_series',{org_id:org,source:'school',title:'TEST 本班课包',status:'published'});
 const lesson=insertRow(db,'lessons',{series_id:course,title:'TEST 种子课堂',summary:'TEST 课堂学习内容',status:'published'});
 insertRow(db,'lesson_assets',{lesson_id:lesson,title:'TEST 课堂文字材料',kind:'text',content:'TEST 安全纯文本课堂材料'});
 insertRow(db,'prompt_templates',{lesson_id:lesson,title:'TEST 创建星星',body:'TEST 请做会发光的星星'});
 insertRow(db,'prompt_overrides',{lesson_id:lesson,teacher_id:teacher.id,title:'TEST 课堂共享引导',body:'TEST 课堂共享老师指引'});
 insertRow(db,'lesson_notes',{lesson_id:lesson,teacher_id:teacher.id,body:'TEST PRIVATE TEACHER NOTE NEVER SHOW'});
 app=await buildApp({db,cloudDir:path.join(tmp,'cloud')});
 app.get('/__student_desktop/*',async(req,reply)=>{const f=path.resolve(dist,req.params['*']||'index.html');if(!f.startsWith(dist+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile())return reply.code(404).send('');const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'}[path.extname(f)];return reply.type(type||'application/octet-stream').send(fs.createReadStream(f));});
 const api=(actor,method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+actor.token}});
 const opened=await api(teacher,'POST','/api/org/meetings',{class_id:classId,lesson_id:lesson,title:'TEST 星星课堂',cap_per_student:2});
 assert.equal(opened.statusCode,201,opened.body);const meeting=opened.json().data;
 const base=await app.listen({host:'127.0.0.1',port:0});
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 async function desktop(actor,token=actor.token){
   const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
   await context.route('**/*',route=>{const u=route.request().url();return u.startsWith(base+'/')||u.startsWith('data:')||u.startsWith('blob:')||u.startsWith('kaka:')?route.continue():route.abort('blockedbyclient');});
   const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
   await page.addInitScript(({token,base})=>{
     const request=async(method,uri,body)=>{const res=await fetch(base+uri,{method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await res.json();return {ok:res.ok,status:res.status,data,error:data.error};};
     const me=async()=>{const r=await request('GET','/api/auth/me');return r.ok?{ok:true,user:r.data.user,org:r.data.org,capabilities:r.data.capabilities,session_epoch:1}:{ok:false,status:r.status,error:r.error};};
     const engine={state:'ready',ready:true,version:'fixture',mode:'demo',demo:true,model:'kaka-local',models:[]};const off=()=>()=>{};
     let seq=0;const created=[],engineStarts=[],posts=[];
     const metas=new Map([['p-existing-private',{id:'p-existing-private',title:'TEST 旧个人作品',createdAt:'2026-12-28T10:00:00Z',cloudStatus:'local'}]]);
     const fixtureFiles=[{path:'index.html',size:32}];
     const get=async({id})=>({meta:metas.get(id),messages:[],files:fixtureFiles});
     window.__studentFixture={created,engineStarts,posts,metas};
     window.kaka={app:{info:async()=>({version:'fixture',engine,engineOnline:true,apiBase:base,paths:{projects:'fixture-no-real-files'}}),openProjectsDir:async()=>{},updateInfo:async()=>({has_update:false})},auth:{me,logout:async()=>({ok:true}),onInvalidated:off},
       cloud:{request:async({method='GET',path,body})=>{if(method==='POST')posts.push({path,body});return request(method,path,body);}},
       engine:{status:async()=>engine,onEvent:off,cancel:async()=>({ok:true}),start:async(p)=>{engineStarts.push(p);return {ok:false,error:'TEST NO AI'};}},
       projects:{list:async()=>[...metas.values()],create:async({title,meetingId}={})=>{const meta={id:'p-student-fixture-'+(++seq),title:title||'New fixture',cloudStatus:'local'};if(meetingId){const r=await request('GET','/api/org/meetings/current');const c=r.data?.data;if(!r.ok||!c||c.meeting.id!==Number(meetingId)||c.meeting.state!=='live')throw Error('not current classroom');meta.classroom={meetingId:c.meeting.id,classId:c.class.id,lessonId:c.lesson.id,title:c.meeting.title,className:c.class.name};}metas.set(meta.id,meta);created.push(meta);return get({id:meta.id});},get,files:async()=>fixtureFiles,read:async()=>({content:'<h1>TEST STUDENT FILE</h1>'}),readSnapshot:async()=>[{path:'index.html',content:'<h1>TEST STUDENT FILE</h1>',encoding:'utf8'}],setCloud:async({id,...patch})=>{const m={...metas.get(id),...patch};metas.set(id,m);return m;},onRunEvent:off,saveMessages:async()=>({ok:true})}
     };
   },{token,base});
   await page.goto(base+'/__student_desktop/index.html',{waitUntil:'domcontentloaded'});return {context,page,errors};
 }
 const nav=page=>page.locator('.km-sidenav').getByRole('button',{name:'我的课堂',exact:true});
 for(const actor of [teacher,admin,platform])await check(actor.user.role+' 不显示学生课堂入口',async()=>{const d=await desktop(actor);try{if(actor.user.role==='platform_admin')await see(d.page.getByText(/请使用平台管理后台/).first());else await see(d.page.locator('.km-sidenav'));assert.equal(await nav(d.page).count(),0);assert.deepEqual(d.errors,[]);}finally{await d.context.close();}});
 for(const actor of [outsider,foreign])await check('非本班学生不得通过课堂码进入',async()=>{const d=await desktop(actor);try{await see(nav(d.page));await nav(d.page).click();const sc=d.page.getByTestId('student-classroom');await see(sc);await sc.getByLabel('课堂码').fill(meeting.join_code);await sc.getByRole('button',{name:'加入课堂',exact:true}).click();await see(sc.getByRole('alert').first());assert.equal(await sc.getByTestId('student-current-classroom').count(),0);assert.deepEqual(d.errors,[]);}finally{await d.context.close();}});
 const d=await desktop(student);const {page}=d;
 try{
  await see(nav(page));await nav(page).click();const sc=page.getByTestId('student-classroom');await see(sc);
  await check('学生课堂码实际加入并展示本人课时、共享提示词和用量',async()=>{
    await sc.getByLabel('课堂码').fill(meeting.join_code);await sc.getByRole('button',{name:'加入课堂',exact:true}).click();await see(sc.getByTestId('student-current-classroom'));
    await see(sc.getByText('TEST 星星课堂',{exact:true}).first());await see(sc.getByText('TEST 课堂学习内容',{exact:true}));await see(sc.getByText('TEST 安全纯文本课堂材料',{exact:true}));
    await see(sc.getByLabel('选择提示词 TEST 创建星星'));await see(sc.getByLabel('选择提示词 TEST 课堂共享引导'));await see(sc.getByTestId('student-classroom-usage'));
    assert.ok(!(await sc.innerText()).includes('PRIVATE TEACHER NOTE'));assert.equal(row(db,'SELECT COUNT(*) n FROM meeting_members WHERE meeting_id=? AND user_id=?',[meeting.id,student.id]).n,1);
  });
  await check('短时课堂交接学生直接恢复当前课且不能切换课堂',async()=>{const scoped=signToken(student.user,{meeting_id:meeting.id,class_id:classId});const s=await desktop(student,scoped);try{await see(s.page.getByTestId('student-current-classroom'));assert.equal(await s.page.getByLabel('课堂码').count(),0);assert.deepEqual(s.errors,[]);}finally{await s.context.close();}});
  await check('从课堂显式新建项目并填草稿，不自动发送AI，不关联旧作品',async()=>{
    await sc.getByLabel('选择提示词 TEST 创建星星').click();await sc.getByRole('button',{name:'开始课堂创作',exact:true}).click();
    const draft=page.getByRole('textbox',{name:'跟咔咔说说你想做什么'});await see(draft);await page.waitForFunction(()=>document.querySelector('#km-prompt')?.value==='TEST 请做会发光的星星');
    const result=await page.evaluate(()=>({created:window.__studentFixture.created,old:window.__studentFixture.metas.get('p-existing-private'),engineStarts:window.__studentFixture.engineStarts}));assert.equal(result.created.length,1);assert.equal(result.created[0].classroom.meetingId,meeting.id);assert.equal(result.old.classroom,undefined);assert.equal(result.engineStarts.length,0);
  });
  await check('明确课堂项目云同步到真实 meeting/class，任教教师只读查看',async()=>{
    const button=page.getByRole('button',{name:'同步到云端',exact:true}).first();await see(button);await button.click();
    await page.waitForFunction(()=>window.__studentFixture.created[0]?.id&&window.__studentFixture.metas.get(window.__studentFixture.created[0].id)?.cloudWorkId);
    const id=await page.evaluate(()=>window.__studentFixture.metas.get(window.__studentFixture.created[0].id).cloudWorkId);
    const w=row(db,'SELECT * FROM works WHERE id=?',[id]);assert.equal(w.meeting_id,meeting.id);assert.equal(w.class_id,classId);assert.equal(w.user_id,student.id);assert.equal(row(db,'SELECT COUNT(*) n FROM works WHERE project_id=?',['p-existing-private']).n,0);
    assert.equal((await api(teacher,'GET','/api/org/cloud/works/'+id)).statusCode,200);assert.equal((await api(teacher,'PUT','/api/org/cloud/works/'+id,{title:'NO'})).statusCode,403);
  });
  await check('教师结束课堂后学生刷新清空内容和创作入口，不能重新加入',async()=>{
    assert.equal((await api(teacher,'POST',`/api/org/meetings/${meeting.id}/end`,{})).statusCode,200);
    await nav(page).click();await see(sc);await sc.getByRole('button',{name:'刷新课堂',exact:true}).click();await hide(sc.getByTestId('student-current-classroom'));assert.equal(await sc.getByRole('button',{name:'开始课堂创作',exact:true}).count(),0);
    await sc.getByLabel('课堂码').fill(meeting.join_code);await sc.getByRole('button',{name:'加入课堂',exact:true}).click();await see(sc.getByRole('alert').first());assert.equal(await sc.getByTestId('student-current-classroom').count(),0);
  });
  assert.deepEqual(d.errors,[],'renderer errors');
 }catch(e){console.error('Student UI diagnostic',JSON.stringify({errors:d.errors,body:await page.locator('body').innerText().catch(()=>''),active:await page.locator('.km-sidenav .active').innerText({timeout:500}).catch(()=>null)}).slice(0,1800));throw e;}finally{await d.context.close();}
 console.log(JSON.stringify({passed:passed.length,verification:'real temporary API + actual bundled renderer with native fixture; no paid AI'},null,2));
}finally{try{await browser?.close();}finally{try{await app?.close();}finally{try{db?.close();}finally{fs.rmSync(tmp,{recursive:true,force:true});}}}}
