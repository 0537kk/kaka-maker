import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=require('playwright-core'));}catch{}
const org={id:7,org_id:9,role:'org_admin',status:'active',name:'合成机构人员',capabilities:['org.read','guardian.read','guardian.manage','notify.manage','student_protection.read','privacy.review','safety_report.review_org','public_share.review']};
const platform={id:8,org_id:null,role:'platform_admin',status:'active',name:'合成平台人员',capabilities:['platform.manage','guardian.read','report.read','notify.manage','billing.manage','ai.manage','operations.read']};
async function fixture(){
 return (await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {BrowserRouter} from 'react-router-dom';import App from './src/App.jsx';import CommercialChannelsPanel from './src/pages/CommercialChannelsPanel.jsx';import {AuthContext} from './src/api.js';const node=window.commercial?React.createElement(AuthContext.Provider,{value:{user:window.fixtureUser}},React.createElement(CommercialChannelsPanel)):React.createElement(BrowserRouter,{},React.createElement(App));createRoot(document.getElementById('root')).render(node);`,resolveDir:root,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}})).outputFiles.find(f=>f.path.endsWith('.js')).text;
}
async function setup(browser,code,pathname,user=org,{commercial=false,origin='https://fixture.invalid'}={}){
 const page=await browser.newPage(),errors=[],remote=[];page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));const url=origin+pathname;
 await page.route('**/*',r=>r.request().url()===url&&r.request().isNavigationRequest()?r.fulfill({body:'<div id="root"></div>',contentType:'text/html'}):(remote.push(r.request().url()),r.abort()));
 await page.goto(url);
 await page.evaluate(({user,commercial})=>{
  window.fixtureUser=user;window.commercial=commercial;window.calls=[];localStorage.setItem('kaka_admin_token','SYNTHETIC-FIXTURE');
  const data={external_verification:'not_performed',sms:{mode:'tencent',configuration_ready:true,reset_available:true,bind_available:true},payment:{mode:'wechat',configuration_ready:true,payment_available:true,refunds_enabled:true,simulation_allowed:false}};
  window.fetch=async(url,opts={})=>{window.calls.push({url,method:opts.method||'GET'});if(url==='/api/auth/me')return Response.json({user,org:user.org_id?{id:user.org_id,name:'合成机构',status:'active'}:null,capabilities:user.capabilities});
   if(url==='/api/admin/commercial/channels/status')return Response.json({data});
   return Response.json({data:[],total:0});
  };
 },{user,commercial});await page.addScriptTag({content:code});return {page,errors,remote};
}
test('real App hides legacy parent routes/nav, retired paths mount no auth and no former API; both inboxes remain',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const code=await fixture(),browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const retired=['/guardian','/guardian/','/org/guardian-links','/org/mp-notify','/admin/guardian-links','/admin/mp-visitors','/admin/wechat-mini','/ADMIN/WECHAT-MINI'];
  for(const route of retired){const {page,errors,remote}=await setup(browser,code,route,route.includes('/admin/')?platform:org);await page.getByTestId('retired-feature-page').waitFor({timeout:1000});assert.equal(await page.locator('input,select,textarea').count(),0);assert.deepEqual(await page.evaluate(()=>window.calls),[]);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);await page.close();}
  for(const [role,route] of [[org,'/org/inbox'],[platform,'/admin/inbox']]){
   const {page,errors,remote}=await setup(browser,code,route,role);await page.locator('a[href="'+route+'"]').waitFor();
   const href=await page.locator('a[href]').evaluateAll(a=>a.map(x=>x.getAttribute('href')));assert.equal(href.some(x=>retired.includes(x)),false);
   assert.equal(href.includes(route),true);if(role===org)for(const x of ['/org/student-protection','/org/privacy-requests','/org/safety-reports','/org/public-shares'])assert.ok(href.includes(x),x);
   assert.equal((await page.evaluate(()=>window.calls)).some(x=>/guardian|mp-visitors|wechat-mini|mp-notify/.test(x.url)),false);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);await page.close();
  }
 }finally{await browser.close();}
});
test('new commercial readiness DTO preserves SMS/payment/refund, has no family or mini-program service',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const code=await fixture(),browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{const {page,errors,remote}=await setup(browser,code,'/fixture',platform,{commercial:true});
  const panel=page.getByTestId('commercial-channel-readiness');await panel.getByRole('button',{name:'核对已配置通道'}).click();await panel.getByText('腾讯云短信',{exact:true}).waitFor({timeout:1000});
  for(const text of ['微信 Native 充值','微信退款'])await panel.getByText(text,{exact:true}).waitFor();
  assert.doesNotMatch(await panel.textContent(),/家长|小程序|订阅提醒/);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
test('institution secure transport no longer depends on retired product, and remote HTTP protection entry sends no bearer',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const {institutionSecureTransport}=await import('../src/pages/institution-secure-transport.js');
 for(const [url,secure,wanted] of [['https://fixture.invalid/',true,true],['https://fixture.invalid/',false,false],['http://127.0.0.1/',true,true],['http://localhost/',true,true],['http://fixture.invalid/',true,false]])assert.equal(institutionSecureTransport(new URL(url),secure),wanted);
 const code=await fixture(),browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{const {page,errors,remote}=await setup(browser,code,'/org/student-protection',org,{origin:'http://insecure.invalid'});
  await page.getByTestId('institution-protection-https-required').waitFor();assert.deepEqual(await page.evaluate(()=>window.calls),[]);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
