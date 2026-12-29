import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=req('playwright-core'));}catch{}
const platform={id:1,org_id:null,role:'platform_admin',name:'合成管理员',capabilities:['operations.read']};
const check={database:'ok',schema:'ok',cloud_storage:'ok',admin_web:'ok'};
const status={ready:true,service:'kaka-cloud',version:'1.0.0',schema_version:16,uptime_seconds:3723,checked_at:'2026-01-01T00:00:00.000Z',checks:check,requests:{total:1357,success:1300,redirect:7,client_error:40,server_error:9,other:1}};
const endpoint='/api/admin/operations/status';
const secret='PRIVATE-DO-NOT-RENDER';
async function bundle(){return(await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{BrowserRouter}from'react-router-dom';import App from './src/App.jsx';createRoot(document.getElementById('root')).render(React.createElement(BrowserRouter,{},React.createElement(App)));`,sourcefile:'operations-fixture.jsx',resolveDir:root,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}})).outputFiles.find(x=>x.path.endsWith('.js')).text;}
async function setup(browser,script,user=platform,origin='http://localhost',pathname='/admin/operations'){
 const url=origin+pathname,page=await browser.newPage(),errors=[],remote=[];page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>r.request().url()===url&&r.request().isNavigationRequest()?r.fulfill({body:'<div id="root"></div>',contentType:'text/html'}):(remote.push(r.request().url()),r.abort()));
 await page.goto(url);
 await page.evaluate(u=>{window.fixtureUser=u;window.calls=[];window.pending=[];localStorage.setItem('kaka_admin_token','SYNTHETIC-SESSION-A');
  window.fetch=(url,opts={})=>{const call={url,method:opts.method??'GET',headers:opts.headers??{},body:opts.body??null,cache:opts.cache??null};window.calls.push(call);
   const respond=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
   if(url==='/api/auth/me')return Promise.resolve(respond({user:window.fixtureUser,capabilities:window.fixtureUser.capabilities}));
   if(url==='/api/auth/logout')return Promise.resolve(respond({ok:true}));
   if(url==='/api/auth/login'){window.fixtureUser={...window.fixtureUser,id:2,name:'合成管理员B'};return Promise.resolve(respond({token:'SYNTHETIC-SESSION-B'}));}
   if(url==='/api/auth/sms/status')return Promise.resolve(respond({data:{mode:'disabled',development:false,configured:false,reset_available:false,bind_available:false,expires_in:300,retry_after:60}}));
   return new Promise(resolve=>window.pending.push({url,resolve:(body,status)=>resolve(respond(body,status))}));
  };},user);
 await page.addScriptTag({content:script});
 async function resolve(body,httpStatus=200){await page.waitForFunction(url=>window.pending.some(x=>x.url===url),endpoint);await page.evaluate(({url,body,httpStatus})=>{const i=window.pending.findIndex(x=>x.url===url);window.pending.splice(i,1)[0].resolve(body,httpStatus);},{url:endpoint,body,httpStatus});}
 return {page,resolve,errors,remote};
}
const options={skip:!chromium||!fs.existsSync(chrome)};
async function withBrowser(fn){const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});try{await fn(browser,await bundle());}finally{await browser.close();}}

test('真实App平台运行状态和六类计数只读，刷新不伪造就绪或显示隐私字段',options,()=>withBrowser(async(browser,script)=>{
 const {page,resolve,errors,remote}=await setup(browser,script);await page.getByRole('link',{name:'系统运行监控'}).waitFor();
 const panel=page.getByTestId('operations-status'),refresh=page.getByTestId('operations-refresh');await panel.waitFor();assert.equal(await panel.getByTestId('operations-ready').count(),0);assert.equal(await refresh.isDisabled(),true);
 await resolve({data:{...status,api_key:secret,request_path:'/PRIVATE-REQUEST',user_name:'PRIVATE-USER',org_name:'PRIVATE-ORG',checks:{...check,error:secret}}});
 await panel.getByTestId('operations-ready').getByText('已就绪',{exact:true}).waitFor();assert.match(await panel.getByTestId('operations-requests-total').textContent(),/1,357/);
 for(const key of ['database','schema','cloud_storage','admin_web'])await panel.getByTestId('operations-check-'+key).getByText('正常',{exact:true}).waitFor();
 for(const [key,value] of Object.entries(status.requests))assert.match(await panel.getByTestId('operations-requests-'+key).textContent(),new RegExp(value.toLocaleString('zh-CN').replace(/,/g,',')));
 assert.match(await panel.getByTestId('operations-version').textContent(),/1\.0\.0/);assert.match(await panel.getByTestId('operations-schema-version').textContent(),/16/);assert.match(await panel.getByTestId('operations-uptime').textContent(),/1.*2.*3/);
 assert.match(await panel.getByTestId('operations-checked-at').textContent(),/2026-01-01/);
 assert.match(await page.locator('body').textContent(),/进程累计/);assert.match(await page.locator('body').textContent(),/不是外部实时监控/);
 for(const x of [secret,'/PRIVATE-REQUEST','PRIVATE-USER','PRIVATE-ORG'])assert(!((await panel.textContent()).includes(x)));
 await refresh.click();assert.equal(await panel.getByTestId('operations-ready').count(),0);
 const degraded={...status,ready:false,checks:{...check,schema:'mismatch',cloud_storage:'unavailable'}};
 await resolve({data:degraded});await panel.getByTestId('operations-ready').getByText('未就绪',{exact:true}).waitFor();await panel.getByTestId('operations-check-schema').getByText('版本不匹配',{exact:true}).waitFor();await panel.getByTestId('operations-check-cloud_storage').getByText('不可用',{exact:true}).waitFor();
 await refresh.click();await resolve({data:{...status,requests:{...status.requests,total:1358}}});await page.getByRole('alert').getByText(/运行状态未能核对/).waitFor();assert.equal(await panel.getByTestId('operations-requests-total').count(),0);assert.equal(await panel.getByTestId('operations-ready').count(),0);
 await refresh.click();await resolve({error:{message:secret,code:'forbidden'}},403);await page.getByRole('alert').getByText(/无权读取运行状态/).waitFor();assert(!((await page.locator('body').textContent()).includes(secret)));assert.equal(await panel.getByTestId('operations-requests-total').count(),0);
 for(const call of (await page.evaluate(()=>window.calls)).filter(x=>x.url===endpoint)){assert.equal(call.method,'GET');assert.equal(call.headers.Authorization,'Bearer SYNTHETIC-SESSION-A');assert.equal(call.body,null);}
 assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
}));

test('实际管理端路由及菜单需平台角色和 operations.read；远程HTTP不挂载Bearer认证',options,()=>withBrowser(async(browser,script)=>{
 for(const user of [{...platform,capabilities:['platform.manage']},{...platform,role:'org_admin',org_id:8},{...platform,role:'teacher',org_id:8},{...platform,role:'student',org_id:8}]){
  const c=await setup(browser,script,user);await c.page.getByTestId(['teacher','student'].includes(user.role)?'desktop-only':'permission-denied').waitFor();assert.equal(await c.page.getByRole('link',{name:'系统运行监控'}).count(),0);assert.equal(await c.page.getByTestId('operations-status').count(),0);assert.equal(await c.page.evaluate(url=>window.calls.filter(x=>x.url===url).length,endpoint),0);assert.deepEqual(c.errors,[]);assert.deepEqual(c.remote,[]);await c.page.close();
 }
 for(const pathname of ['/admin/operations','/admin/operations/','/ADMIN/OPERATIONS','/admin/oper%61tions']){
  const c=await setup(browser,script,platform,'http://operations-insecure.invalid',pathname);
  await c.page.getByTestId('operations-https-required').waitFor();assert.equal(await c.page.evaluate(()=>window.calls.length),0);assert.equal(await c.page.locator('input,textarea,select').count(),0);assert.deepEqual(c.errors,[]);assert.deepEqual(c.remote,[]);await c.page.close();
 }
}));

test('实际账户退出切换：旧认证的延迟401不覆盖新会话，旧监控数据不会回来',options,()=>withBrowser(async(browser,script)=>{
 const {page,resolve,errors,remote}=await setup(browser,script);
 await page.getByTestId('operations-status').waitFor();await resolve({data:status});
 await page.getByTestId('operations-requests-total').waitFor();await page.getByTestId('operations-refresh').click();
 await page.waitForFunction(url=>window.pending.some(x=>x.url===url),endpoint);
 await page.getByRole('button',{name:'退出登录'}).click();await page.getByPlaceholder('请输入手机号').fill('fixture-account');await page.getByPlaceholder('请输入密码').fill('synthetic-secret');await page.getByRole('button',{name:/登录控制台/}).click();
 await page.getByTestId('operations-status').waitFor();
 await page.waitForFunction(url=>window.pending.filter(x=>x.url===url).length===2,endpoint);
 await resolve({error:{code:'session_revoked',message:secret}},401);
 const newStatus={...status,requests:{total:5,success:5,redirect:0,client_error:0,server_error:0,other:0}};await resolve({data:newStatus});
 await page.getByTestId('operations-requests-total').getByText('5',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>localStorage.getItem('kaka_admin_token')),'SYNTHETIC-SESSION-B');assert.equal(await page.getByText('1,357',{exact:true}).count(),0);
 await page.getByTestId('operations-refresh').click();await page.waitForFunction(url=>window.pending.some(x=>x.url===url),endpoint);
 await page.evaluate(()=>{const key='kaka_admin_token',oldValue=localStorage.getItem(key);localStorage.setItem(key,'SYNTHETIC-SESSION-C');window.dispatchEvent(new StorageEvent('storage',{key,oldValue,newValue:'SYNTHETIC-SESSION-C'}));});
 await resolve({data:{...status,requests:{total:23,success:23,redirect:0,client_error:0,server_error:0,other:0}}});await page.getByRole('alert').getByText(/登录状态已变化/).waitFor();assert.equal(await page.getByTestId('operations-requests-total').count(),0);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
}));
