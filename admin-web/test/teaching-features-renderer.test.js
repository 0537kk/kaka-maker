import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=require('playwright-core'));}catch{}
const admin={id:1,role:'platform_admin',status:'active',org_id:null,capabilities:['teaching_tools.manage']};
const org={id:3,role:'org_admin',status:'active',org_id:4,org:{id:4,status:'active'},capabilities:['teaching_tools.manage']};
const course={key:'course_lesson_outline',type:'tool',name:'课程资料',description:'只读课时概要',enabled:false,revision:1,updated_at:null};
const timer={key:'classroom_timer',type:'tool',name:'课堂计时器',description:'只读计时',enabled:false,revision:1};
const skill={key:'storyboard_plan',type:'skill',name:'创作故事板',description:'固定纯文字模板',enabled:true,revision:1,template:'<script>window.executed = true</script>'};
const orgify=(item,platform=true)=>({...item,platform_enabled:platform,enabled:false,student_enabled:false,effective_enabled:false,effective_student_enabled:false});
test('real teaching management UI: fixed catalog + explicit platform/organization grants + 409 recovery + read-only history',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import TeachingFeaturesManager from './src/pages/TeachingFeaturesManager.jsx';const root=createRoot(document.getElementById('root'));window.renderAs=(user,scope)=>root.render(React.createElement(TeachingFeaturesManager,{user,scope}));window.renderAs(window.admin,'admin');`,sourcefile:'teaching-fixture.jsx',resolveDir:root,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());await page.setContent('<div id="root"></div>');
  await page.evaluate(admin=>{window.admin=admin;window.pending=[];window.fetch=(url,opts)=>new Promise(resolve=>window.pending.push({url,method:opts.method,body:opts.body?JSON.parse(opts.body):null,resolve}));},admin);
  await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
  const pending=async p=>page.waitForFunction(p=>window.pending.some(r=>r.url.startsWith(p)),p);
  const respond=async(p,data,status=200)=>page.evaluate(({p,data,status})=>{const i=window.pending.findIndex(r=>r.url.startsWith(p));window.pending.splice(i,1)[0].resolve(new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}}));},{p,data,status});
  const get='/api/admin/teaching-features',put=get+'/course_lesson_outline',manager=page.getByTestId('admin-teaching-features');
  await manager.waitFor();await pending(get);await respond(get,{data:[course,timer,skill,{...course,key:'malicious-endpoint',name:'恶意命令'}],total:3});
  const card=page.getByTestId('teaching-feature-course_lesson_outline');await card.getByText('平台已停用',{exact:true}).waitFor();
  assert.equal(await manager.getByText('恶意命令',{exact:true}).count(),0);assert.equal(await manager.getByRole('button',{name:'添加连接器'}).count(),0);
  await card.getByLabel('开放 课程资料').click();const dialog=page.getByTestId('teaching-platform-confirm');
  assert.equal(await page.evaluate(()=>window.pending.length),0);await dialog.getByRole('button',{name:'确认开放',exact:true}).click();await pending(put);
  assert.deepEqual(await page.evaluate(p=>window.pending.find(r=>r.url===p).body,put),{enabled:true,revision:1});
  // A failed/ambiguous write must reload actual state, not display the old
  // status as a newly confirmed success.
  await respond(put,{error:{code:'server_error',message:'合成暂时失败'}},500);await pending(get);await respond(get,{data:[course,timer,skill],total:3});
  await card.getByText('平台已停用',{exact:true}).waitFor();
  await card.getByLabel('开放 课程资料').click();await dialog.getByRole('button',{name:'确认开放',exact:true}).click();await pending(put);
  await respond(put,{error:{code:'stale_revision',message:'版本已变化'}},409);await pending(get);await respond(get,{data:[{...course,revision:2},timer,skill],total:3});
  await card.getByText('平台已停用',{exact:true}).waitFor();
  await card.getByLabel('开放 课程资料').click();await dialog.getByRole('button',{name:'确认开放',exact:true}).click();await pending(put);
  const opened={...course,enabled:true,revision:3};await respond(put,{data:opened});await pending(get);await respond(get,{data:[opened,timer,skill],total:3});
  await card.getByText('平台已开放',{exact:true}).waitFor();
  await manager.getByRole('button',{name:'文本 Skills',exact:true}).click();await manager.getByLabel('查看技能模板 创作故事板').click();
  const template=page.getByTestId('teaching-skill-template');await template.getByText(skill.template,{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.executed),undefined);
  await template.getByRole('button',{name:'关闭',exact:true}).last().click();
  await manager.getByRole('button',{name:'历史连接登记',exact:true}).click();await pending('/api/admin/mcp-connectors?');
  await respond('/api/admin/mcp-connectors?',{data:[{id:9,name:'旧STDIO',category:'历史',transport:'stdio',endpoint_hint:'已登记命令（隐藏）',endpoint:'RAW_SECRET_COMMAND',enabled:1,legacy:true}],total:1,page:1,page_size:50});
  const history=page.getByTestId('legacy-connectors');await history.getByText('已登记命令（隐藏）',{exact:true}).waitFor();assert.doesNotMatch(await history.innerText(),/RAW_SECRET_COMMAND/);assert.equal(await history.locator('a,input').count(),0);assert.equal(await history.getByRole('button',{name:/编辑|启用|删除|执行/}).count(),0);
  await manager.getByRole('button',{name:'刷新',exact:true}).click();await pending(get);await pending('/api/admin/mcp-connectors?');
  await page.evaluate(org=>window.renderAs(org,'org'),org);const orgPanel=page.getByTestId('org-teaching-features'),og='/api/org/teaching-features',op=og+'/course_lesson_outline';await pending(og);
  await respond(get,{data:[opened,timer,skill],total:3});await respond('/api/admin/mcp-connectors?',{data:[{id:8,name:'不可串入机构的旧登记',legacy:true}],total:1});
  await respond(og,{data:[orgify(opened),orgify(timer,false),orgify(skill)],total:3});
  assert.equal(await manager.count(),0);assert.equal(await orgPanel.getByText('不可串入机构的旧登记').count(),0);
  const owned=page.getByTestId('teaching-feature-course_lesson_outline');await owned.getByText('本机构未启用',{exact:true}).waitFor();assert.equal(await page.getByLabel('配置 课堂计时器').isDisabled(),true);
  await orgPanel.getByLabel('配置 课程资料').click();const settings=page.getByTestId('teaching-org-settings');
  await settings.getByLabel('机构启用',{exact:true}).check();await settings.getByLabel('学生可使用',{exact:true}).check();
  await settings.getByRole('button',{name:'保存授权',exact:true}).click();assert.equal(await page.evaluate(()=>window.pending.length),0);
  await settings.getByLabel('确认允许学生使用',{exact:true}).check();await settings.getByRole('button',{name:'保存授权',exact:true}).click();await pending(op);
  assert.deepEqual(await page.evaluate(p=>window.pending.find(r=>r.url===p).body,op),{enabled:true,student_enabled:true,revision:3,confirm_student_use:true});
  const grant={...orgify(opened),enabled:true,student_enabled:true,effective_enabled:true,effective_student_enabled:true,revision:4};
  await respond(op,{data:grant});await pending(og);await respond(og,{data:[grant,orgify(timer,false),orgify(skill)],total:3});
  await owned.getByText('学生可使用',{exact:true}).waitFor();
  await orgPanel.getByRole('button',{name:'刷新',exact:true}).click();await pending(og);await respond(og,{data:[orgify({...opened,revision:5},false),orgify(timer,false),orgify(skill)],total:3});
  await owned.getByText('平台未开放',{exact:true}).waitFor();assert.equal(await owned.getByText('学生可使用',{exact:true}).count(),0);
  await page.evaluate(org=>window.renderAs({...org,role:'student'},'org'),org);await page.getByText('当前账号没有教学工具管理权限',{exact:true}).waitFor();assert.equal(await orgPanel.count(),0);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
