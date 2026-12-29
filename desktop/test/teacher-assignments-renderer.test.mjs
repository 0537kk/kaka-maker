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
const session={epoch:1,user:{id:9,role:'teacher',status:'active',org_id:7},org:{id:7,status:'active'},capabilities:['class.read','course.read','meeting.read','assignment.read','assignment.manage','assignment.review']};
const cls={id:5,org_id:7,teacher_id:9,status:'active',name:'测试班',student_count:1};
const draft={id:1,org_id:7,class_id:5,class_status:'active',class_name:'测试班',title:'旧草稿',instructions:'旧草稿正文',status:'draft',revision:1,counts:{assigned:0,pending:0,submitted:0,returned:0,reviewed:0}};
const published={...draft,id:2,title:'已发布作业',instructions:'课堂创作任务',status:'published',counts:{assigned:1,pending:0,submitted:1,returned:0,reviewed:0}};
const attempt={id:12,assignment_id:2,recipient_id:10,student_id:8,attempt_no:1,work_id:21,work_revision_id:1,work_title:'测试作品',revision:1,status:'submitted',late:true};
const assetText='<script>window.executed=true</script>';
test('real teacher React DOM handles delayed detail and stale selection, frozen recipients, exact text snapshot, and confirm before publish', {skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import TeacherAssignments from './src/pages/TeacherAssignments.jsx';createRoot(document.getElementById('root')).render(React.createElement(TeacherAssignments,{session:window.session}));`,sourcefile:'assignment-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());await page.setContent('<div id="root"></div>');
  await page.evaluate(session=>{window.session=session;window.pending=[];window.kaka={cloud:{request:args=>new Promise(resolve=>window.pending.push({args,resolve}))}};},session);
  await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
  const pending=async path=>page.waitForFunction(p=>window.pending.some(x=>x.args.path.startsWith(p)),path);
  const respond=async(path,data)=>page.evaluate(({path,data})=>{const i=window.pending.findIndex(x=>x.args.path.startsWith(path));window.pending.splice(i,1)[0].resolve({ok:true,status:200,data});},{path,data});
  await page.getByTestId('teacher-assignments').waitFor();await pending('/api/org/classes?');
  await respond('/api/org/classes?',{data:[cls]});await pending('/api/org/assignments?');
  await respond('/api/org/assignments?',{data:[draft,published],total:2});await pending('/api/org/assignments/1');
  await page.getByLabel('查看作业 已发布作业').click();await pending('/api/org/assignments/2');
  await respond('/api/org/assignments/1',{data:draft});
  const detail=page.getByTestId('teacher-assignment-detail');assert.equal(await detail.getByText('旧草稿正文',{exact:true}).count(),0);
  await respond('/api/org/assignments/2',{data:published});
  await detail.getByText('课堂创作任务',{exact:true}).waitFor();await pending('/api/org/assignments/2/submissions?');
  await respond('/api/org/assignments/2/submissions?',{total:1,data:[{recipient_id:10,student_id:8,student_name:'测试学员',status:'submitted',can_review:true,latest_submission:attempt,submissions:[attempt],phone:'不应显示手机号'}]});
  const submissions=page.getByTestId('teacher-assignment-submissions');
  await submissions.getByLabel('查看提交 测试学员').click();await pending('/api/org/assignments/2/submissions/12/files');
  // Revision id and review revision can coincide. Selecting the latest entry
  // again while the preview is loading must not duplicate keyed sibling panes.
  await page.getByLabel('查看第 1 次提交').click();
  assert.equal(await page.getByTestId('teacher-submission-files').count(),1);
  await respond('/api/org/assignments/2/submissions/12/files',{data:{revision:{id:1,work_id:21,number:4},files:[{path:'index.html',encoding:'base64',size:Buffer.byteLength(assetText),content:Buffer.from(assetText).toString('base64')}]}});
  const files=page.getByTestId('teacher-submission-files');await files.getByText(assetText,{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.executed),undefined);assert.equal(await files.locator('a,iframe,script,video').count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/不应显示手机号/);
  await page.getByLabel('查看作业 旧草稿').click();await pending('/api/org/assignments/1');await respond('/api/org/assignments/1',{data:draft});
  await detail.getByRole('button',{name:'发布作业',exact:true}).click();
  await page.getByRole('alertdialog').waitFor();assert.equal(await page.evaluate(()=>window.pending.some(x=>x.args.path.endsWith('/publish'))),false);
  await page.getByRole('button',{name:'确认发布',exact:true}).click();await pending('/api/org/assignments/1/publish');
  const action=await page.evaluate(()=>window.pending.find(x=>x.args.path.endsWith('/publish')).args);
  assert.deepEqual(action.body,{revision:1});assert.equal(action.method,'POST');assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
