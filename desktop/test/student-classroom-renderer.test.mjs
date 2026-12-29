import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=require(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const session={epoch:1,user:{id:12,org_id:3,role:'student',name:'小创客',status:'active'},org:{id:3,status:'active'},capabilities:['class.read','meeting.read','work.manage']};
const live={data:{meeting:{id:8,org_id:3,class_id:5,lesson_id:6,state:'live',title:'测试课堂',cap_per_student:3,join_code:'123456'},
 class:{id:5,org_id:3,name:'测试班级'},lesson:{id:6,series_id:7,status:'published',title:'测试课时',summary:'课时简介'},
 course:{id:7,org_id:3,source:'school',status:'published',title:'测试课程'},teacher_name:'测试老师',note:'绝密老师备注',
 assets:[{id:2,title:'安全纯文字素材',content:'<script>window.executed = true</script>',url:'javascript:window.executed=true'}],
 prompts:[{id:3,source:'builtin',title:'测试提示词',body:'给星星画一条路线'}],my_usage:{used:1,cap:3,remaining:2}}};
test('real React DOM safely transitions through pending/empty/join/current, explicit draft and ended', {skip:!chromium||!fs.existsSync(chrome)},async()=>{
 // No service or dist: bundle this page in memory and give it a controlled,
 // asynchronous version of the preload IPC. Every request remains pending
 // until the browser test resolves its response.
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';
 import StudentClassroom from './src/pages/StudentClassroom.jsx';
 createRoot(document.getElementById('root')).render(React.createElement(StudentClassroom,{session:window.fixtureSession,onCreateClassroomWork:async p=>{window.creations.push(p);return {ok:true};}}));`,
  sourcefile:'student-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
   const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',r=>r.abort());
   await page.setContent('<div id="root"></div>');
   await page.evaluate(fixtureSession=>{
     window.fixtureSession=fixtureSession;window.pending=[];window.creations=[];
     window.kaka={cloud:{request:args=>new Promise(resolve=>window.pending.push({args,resolve}))}};
   },session);
   await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
   const pending=async path=>page.waitForFunction(p=>window.pending.some(x=>x.args.path===p),path);
   const respond=async(path,data)=>page.evaluate(({path,data})=>{const at=window.pending.findIndex(x=>x.args.path===path);window.pending.splice(at,1)[0].resolve({ok:true,status:200,data});},{path,data});
   const current='/api/org/meetings/current',join='/api/org/meetings/join';
   await page.getByTestId('student-classroom').waitFor();
   await pending(current);
   assert.equal(await page.getByTestId('student-current-classroom').count(),0);
   assert.ok(await page.getByText('正在读取课堂…',{exact:true}).isVisible());
   await respond(current,{data:null});
   await page.getByText('当前没有进行中的课堂',{exact:true}).waitFor();
   await page.getByLabel('课堂码').fill('123456');await page.getByRole('button',{name:'加入课堂',exact:true}).click();
   await pending(join);
   const args=await page.evaluate(()=>window.pending.find(x=>x.args.path.endsWith('/join')).args);
   assert.deepEqual(args.body,{join_code:'123456'});assert.equal(args.method,'POST');
   await respond(join,{data:{...live.data,meeting:{...live.data.meeting,id:900,title:'不得展示 POST 上下文'}}});
   await pending(current);assert.equal(await page.getByTestId('student-current-classroom').count(),0);
   await respond(current,live);
   await page.getByTestId('student-current-classroom').waitFor();
   assert.ok(await page.getByText('测试课时',{exact:true}).isVisible());
   assert.ok(await page.getByText('<script>window.executed = true</script>',{exact:true}).isVisible());
   assert.equal(await page.evaluate(()=>window.executed),undefined);
   assert.equal(await page.locator('a,iframe,video,script[src]').count(),0);
   assert.doesNotMatch(await page.locator('body').innerText(),/绝密老师备注|不得展示 POST 上下文|javascript:/);
   await page.getByLabel('选择提示词 测试提示词').click();
   assert.equal(await page.evaluate(()=>window.creations.length),0);
   await page.getByRole('button',{name:'开始课堂创作',exact:true}).click();
   await pending(current);assert.equal(await page.evaluate(()=>window.creations.length),0);
   await respond(current,live);await page.waitForFunction(()=>window.creations.length===1);
   assert.deepEqual(await page.evaluate(()=>window.creations[0]),{meetingId:8,draft:'给星星画一条路线',title:'测试课时 · 课堂创作'});
   await page.getByRole('button',{name:'刷新课堂',exact:true}).click();
   await pending(current);await respond(current,{data:null});
   await page.getByTestId('student-current-classroom').waitFor({state:'detached'});
   assert.equal(await page.getByTestId('student-lesson-materials').count(),0);
   assert.equal(await page.getByTestId('student-shared-prompts').count(),0);
   assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
