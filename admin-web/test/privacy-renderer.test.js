import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=require('playwright-core'));}catch{}
const at='2026-01-01T00:00:00.000Z';
const record={id:20,student_id:5,student_name:'Synthetic student',kind:'delete',status:'pending',revision:1,requested_at:at,updated_at:at,reviewed_at:null,targets:{expired_media:true,work_ids:[9,10]},results:{media:null,works:[]},can_process:true,can_download:false,can_withdraw:false};
const done={...record,status:'partial',revision:3,can_process:false,results:{media:{cleared:1,already_absent:1},works:[{work_id:9,status:'deleted',retained_reason:null},{work_id:10,status:'retained',retained_reason:'assignment_history'}]}};
async function script(){return (await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {PrivacyOrgPage} from './src/pages/PrivacyRequestsPage.jsx';createRoot(document.getElementById('root')).render(React.createElement(PrivacyOrgPage,{user:window.fixtureUser}));`,sourcefile:'privacy-fixture.jsx',resolveDir:root,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}})).outputFiles.find(x=>x.path.endsWith('.js')).text;}
test('机构隐私真实DOM：查看明确目标、显式确认、旁人原文不渲染、结果只称核实删除/历史保留',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({body:'<div id="root"></div>',contentType:'text/html'}):r.abort());await page.goto('http://localhost/privacy');
 await page.evaluate(({record,done})=>{localStorage.setItem('kaka_admin_token','fixture-admin');window.fixtureUser={id:1,org_id:7,role:'org_admin',capabilities:['privacy.review']};window.calls=[];let current=record;window.fetch=async(url,o)=>{const body=o.body?JSON.parse(o.body):null;window.calls.push({url,method:o.method,body});if(url.endsWith('/process')){current=done;return Response.json({data:current});}if(url.endsWith('/20'))return Response.json({data:{...current,private_description:'PRIVATE_BODY',export_content:'SECRET_DATA'}});return Response.json({data:[current],total:1,page:1,page_size:20});};},{record,done});
 await page.addScriptTag({content:await script()});await page.getByTestId('privacy-status-20').waitFor();await page.getByTestId('privacy-review-20').click();
 const modal=page.getByRole('dialog',{name:'核对隐私申请'});await modal.waitFor();assert.equal(await modal.getByTestId('privacy-process-submit').isDisabled(),true);
 assert.equal(await page.getByText('SECRET_DATA',{exact:true}).count(),0);
 await modal.getByTestId('privacy-process-confirm').check();await modal.getByTestId('privacy-process-submit').click();await modal.getByText('有作业提交，保留',{exact:true}).waitFor();assert.ok(await modal.getByText('已确认清理',{exact:true}).count());
 const calls=await page.evaluate(()=>window.calls);const mutations=calls.filter(c=>c.method==='POST');assert.equal(mutations.length,1);assert.equal(mutations[0].body.confirm,true);assert.equal(mutations[0].body.revision,1);assert.equal(mutations[0].body.decision,'approve');assert.equal(calls.some(c=>c.url.includes('/export')),false);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
test('机构隐私直达远程HTTP不发送任何数据，非机构角色不挂载',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});try{
 const bundled=await script();
 for(const [origin,role] of [['http://remote-fixture.invalid','org_admin'],['http://localhost','teacher']]){
  const page=await browser.newPage();await page.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({body:'<div id="root"></div>',contentType:'text/html'}):r.abort());await page.goto(origin+'/fixture');
  await page.evaluate(role=>{window.fixtureUser={id:1,org_id:7,role,capabilities:['privacy.review']};window.calls=[];window.fetch=(...a)=>{window.calls.push(a);return Promise.reject(Error('forbidden fixture'));};},role);await page.addScriptTag({content:bundled});if(role==='org_admin')await page.getByText('隐私处理需要 HTTPS',{exact:true}).waitFor();
  assert.equal(await page.getByTestId('privacy-request-admin-page').count(),0);assert.equal(await page.evaluate(()=>window.calls.length),0);await page.close();
 }
 }finally{await browser.close();}
});
