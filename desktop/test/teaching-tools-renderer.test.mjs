import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const course={key:'course_lesson_outline',type:'tool',name:'课程资料 / 课时概要',description:'只读概要',input_schema:{type:'object',properties:{lesson_id:{type:'integer'},meeting_id:{type:'integer'}},required:['lesson_id'],additionalProperties:false}};
const timer={key:'classroom_timer',type:'tool',name:'课堂计时器',description:'读取真实课堂时间',input_schema:{type:'object',properties:{meeting_id:{type:'integer'}},required:[],additionalProperties:false}};
const skill={key:'storyboard_plan',type:'skill',name:'创作故事板',description:'文字模板'};
const template='先记录创作主题。\n<script>这只是文字，不能执行。</script>';
const cat={tools:[course,timer],skills:[skill],protocol_version:'2025-06-18',mcp_path:'/api/org/mcp'};
const overview={lesson_id:18,course_id:7,course_title:'我的课程',title:'测试课时',summary:'<img src=x onerror=window.executed=true> 纯文字',minutes:40,materials:[{id:1,title:'课件名称',kind:'text',group:'课件'}],truncated:false};
const timing={meeting_id:33,class_id:12,lesson_id:18,title:'测试课堂',started_at:'2026-12-29T00:00:00Z',planned_minutes:40,elapsed_seconds:25,remaining_seconds:2375,server_time:'2026-12-29T00:00:25Z'};
test('真实 Workspace DOM：真实授权目录和目标，用户点击才call，开关停用刷新，技能预览/复制/追加不发送，课堂绑定和切项目丢弃',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/pages/Workspace.jsx';
 function Fixture(){const [request,setRequest]=useState(null),[ai,setAi]=useState(true);window.openFixtureProject=id=>setRequest({id,nonce:Date.now()});window.setFixtureAI=setAi;return React.createElement(Workspace,{user:{id:7,name:'测试'},session:{epoch:4,user:{id:7,org_id:9,role:'student',status:'active'},org:{id:9,status:'active'},capabilities:['teaching_tools.use','class.read','course.read','meeting.read','work.manage','work.read',...(ai?['ai.use']:[])]},access:{ai,workManage:true,workRead:true},notify:msg=>window.notices.push(msg),engine:{model:'kaka-local',state:'ready',ready:true,demo:true},openRequest:request});}
 createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,sourcefile:'teaching-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
   const page=await browser.newPage(),errors=[],remote=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>{remote.push(r.request().url());return r.abort();});
   await page.setContent('<div id="root"></div>');
   await page.evaluate(cat=>{
     window.pending=[];window.calls=[];window.hermes=[];window.writes=[];window.notices=[];window.clipboard='';
     Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{window.clipboard=t;}}});
     window.currentCat=cat;
     const items=[{id:'p-personal',title:'个人作品',cloudStatus:'local'},{id:'p-class',title:'课堂作品',cloudStatus:'local',classroom:{meetingId:33,classId:12,lessonId:18,title:'测试课堂',className:'合成班级'}},{id:'p-other',title:'另一个作品',cloudStatus:'local'}];
     window.kaka={teaching:{
       catalog:args=>{window.calls.push({kind:'catalog',args});return new Promise(resolve=>window.pending.push({kind:'catalog',args,resolve}));},
       skill:args=>{window.calls.push({kind:'skill',args});return new Promise(resolve=>window.pending.push({kind:'skill',args,resolve}));},
       call:args=>{window.calls.push({kind:'call',args});return new Promise(resolve=>window.pending.push({kind:'call',args,resolve}));}
     },cloud:{request:async args=>{
       const p=args.path,base={id:7,status:'published',source:'school',org_id:9,title:'我的课程'};
       window.calls.push({kind:'cloud',args});
       if(p.startsWith('/api/org/courses?'))return {ok:true,data:{data:[base,{...base,id:8,source:'plaza',org_id:88,plaza_status:'approved',title:'外部广场不得出现'}],total:2}};
       if(p==='/api/org/courses/7')return {ok:true,data:{data:{...base,lessons:[{id:18,series_id:7,status:'published',title:'测试课时',position:1,minutes:40},{id:19,series_id:7,status:'draft',title:'草稿不可读'}]}}};
       if(p==='/api/org/meetings/current')return {ok:true,data:{data:{meeting:{id:33,state:'live',org_id:9,class_id:12,lesson_id:18,title:'测试课堂'},class:{id:12,org_id:9,name:'合成班级'},lesson:{id:18,status:'published',title:'测试课时'}}}};
       return {ok:false,error:{message:'fixture 不调用真实服务'}};
     }},engine:{onEvent:()=>()=>{},start:async x=>{window.hermes.push(x);return {ok:false,error:'fixture'};},cancel:async()=>({ok:true})},
     projects:{onRunEvent:()=>()=>{},list:async()=>items,get:async({id})=>({meta:items.find(x=>x.id===id),messages:[],files:[]}),saveMessages:async x=>{window.writes.push(x);return {ok:true};},write:async x=>{window.writes.push(x);return {ok:true};}}};
   },cat);
   await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
   const open=page.getByRole('button',{name:'教学工具',exact:true}),drawer=page.getByTestId('teaching-tools'),result=drawer.getByTestId('teaching-tool-result'),draft=page.getByLabel('跟阿飞说说你想做什么');
   const wait=kind=>page.waitForFunction(kind=>window.pending.some(x=>x.kind===kind),kind);
   const resolve=async(kind,data)=>{await wait(kind);return page.evaluate(({kind,data})=>{const i=window.pending.findIndex(x=>x.kind===kind),rec=window.pending.splice(i,1)[0];rec.resolve(data);return rec.args;},{kind,data});};
   const numCalls=()=>page.evaluate(()=>window.calls.filter(x=>x.kind==='call').length);
   await draft.waitFor();await draft.fill('原有草稿');await page.getByRole('button',{name:'添加附件与工具'}).click();await open.click();await drawer.waitFor();await wait('catalog');
   assert.equal(await numCalls(),0);assert.ok(await drawer.getByText('正在读取实时授权目录…',{exact:true}).isVisible());
   const firstCatalog=await resolve('catalog',{ok:true,data:cat});assert.equal(firstCatalog.projectId,'p-personal');assert.equal(firstCatalog.expectedEpoch,4);
   await drawer.getByRole('button',{name:'选择工具 课程资料 / 课时概要',exact:true}).click();
   const lesson=drawer.getByLabel('选择课时'),courses=drawer.getByLabel('选择课程'),readLesson=drawer.getByRole('button',{name:'读取课时概要',exact:true});
   await courses.locator('option[value="7"]').waitFor({state:'attached'});assert.equal(await courses.locator('option[value="8"]').count(),0);
   assert.equal(await readLesson.isDisabled(),true);await courses.selectOption('7');await lesson.locator('option[value="18"]').waitFor({state:'attached'});assert.equal(await lesson.locator('option[value="19"]').count(),0);
   assert.equal(await readLesson.isDisabled(),true);await lesson.selectOption('18');assert.equal(await numCalls(),0);
   await readLesson.click();const outlineCall=await resolve('call',{ok:true,data:overview});
   assert.deepEqual(outlineCall,{projectId:'p-personal',expectedEpoch:4,name:course.key,args:{lesson_id:18},confirmed:true});
   await result.waitFor();assert.ok(await result.getByText(overview.summary,{exact:true}).isVisible());assert.equal(await page.evaluate(()=>window.executed),undefined);
   assert.equal(await page.evaluate(()=>window.clipboard),'');await result.getByRole('button',{name:'复制工具结果'}).click();assert.match(await page.evaluate(()=>window.clipboard),/课件名称/);
   await drawer.getByRole('button',{name:'选择工具 课堂计时器',exact:true}).click();const meeting=drawer.getByLabel('选择课堂'),timerBtn=drawer.getByRole('button',{name:'读取课堂计时',exact:true});
   await meeting.locator('option[value="33"]').waitFor({state:'attached'});assert.equal(await timerBtn.isDisabled(),true);
   await meeting.selectOption('33');await timerBtn.click();const timerCall=await resolve('call',{ok:true,data:timing});assert.deepEqual(timerCall.args,{meeting_id:33});
   await result.getByText('39:35',{exact:true}).waitFor();assert.ok(await result.getByText('00:25',{exact:true}).isVisible());
   await timerBtn.click();await resolve('call',{ok:false,code:'forbidden',error:'课堂计时器已停用',status:403});await resolve('catalog',{ok:true,data:{...cat,tools:[course]}});
   await drawer.getByRole('button',{name:'选择工具 课堂计时器',exact:true}).waitFor({state:'detached'});assert.equal(await result.count(),0);assert.ok(await drawer.getByText('课堂计时器已停用',{exact:true}).isVisible());
   // Pure text skill viewing, explicit copy, then explicit re-read and insert.
   await drawer.getByRole('button',{name:'文本技能',exact:true}).click();await drawer.getByRole('button',{name:'查看技能 创作故事板'}).click();
   await resolve('skill',{ok:true,data:{...skill,template}});let preview=drawer.getByTestId('teaching-skill-preview');await preview.getByText(template,{exact:true}).waitFor();
   const callCount=await numCalls();assert.equal(await page.evaluate(()=>window.hermes.length),0);assert.equal(await draft.inputValue(),'原有草稿');
   await preview.getByRole('button',{name:'复制技能模板'}).click();await resolve('skill',{ok:true,data:{...skill,template}});await page.waitForFunction(t=>window.clipboard===t,template);
   await preview.getByRole('button',{name:'追加到草稿（不发送）',exact:true}).click();await resolve('skill',{ok:true,data:{...skill,template}});
   await drawer.waitFor({state:'detached'});assert.equal(await draft.inputValue(),'原有草稿\n\n'+template);assert.equal(await page.evaluate(()=>window.hermes.length),0);assert.equal(await numCalls(),callCount);
   // A bound project has no arbitrary lesson/meeting selector. Main receives
   // only the fixed tool identity and injects the authoritative source.
   await page.evaluate(()=>window.openFixtureProject('p-class'));await page.waitForFunction(()=>document.querySelector('.km-doc-name')?.textContent==='课堂作品');await page.getByRole('button',{name:'添加附件与工具'}).click();await open.click();await resolve('catalog',{ok:true,data:cat});
   await drawer.getByRole('button',{name:'选择工具 课程资料 / 课时概要',exact:true}).click();
   assert.equal(await drawer.getByLabel('选择课时').count(),0);assert.ok(await drawer.getByText(/已固定到本课堂/).isVisible());
   await readLesson.click();const boundCall=await resolve('call',{ok:true,data:overview});assert.deepEqual(boundCall.args,{});assert.equal(boundCall.projectId,'p-class');
   await result.waitFor();await drawer.getByRole('button',{name:'选择工具 课堂计时器'}).click();await timerBtn.click();await wait('call');
   await page.evaluate(()=>window.openFixtureProject('p-other'));await drawer.waitFor({state:'detached'});
   await resolve('call',{ok:true,data:{...timing,title:'旧课堂结果不得显示'}});
   await page.waitForFunction(()=>document.querySelector('.km-doc-name')?.textContent==='另一个作品');
   assert.equal(await result.count(),0);assert.equal(await page.evaluate(()=>window.hermes.length),0);assert.equal(await page.evaluate(()=>window.writes.length),0);
   await page.evaluate(()=>window.setFixtureAI(false));await open.waitFor();await open.click();await resolve('catalog',{ok:true,data:cat});await drawer.getByRole('button',{name:'文本技能'}).click();await drawer.getByRole('button',{name:'查看技能 创作故事板'}).click();await resolve('skill',{ok:true,data:{...skill,template}});
   preview=drawer.getByTestId('teaching-skill-preview');await preview.waitFor();assert.equal(await preview.getByRole('button',{name:'追加到草稿（不发送）'}).count(),0);
   assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
