import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const admin=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req('playwright-core'));}catch{}
const org={id:3,name:'合成机构',code:'TEST',status:'active',plan:'standard',seats_teacher:4,seats_student:9,balance_points:100,contract_start:null,contract_end:null};
const orgAdmin={id:4,name:'合成机构管理员',phone:'13900000004',role:'org_admin',org_id:3,status:'active',account_expires_at:null};
const student={id:5,name:'合成到期学员',phone:'13900000005',role:'student',org_id:3,status:'active',account_expires_at:'2020-01-01T16:00:00.123Z',valid_until:'2026-08-01',package_expire_at:'2027-09-01'};
const platform={id:6,name:'合成永久管理员',phone:'13900000006',role:'platform_admin',org_id:null,status:'active',account_expires_at:null},bad={id:7,name:'合成异常学员',phone:'13900000007',role:'student',org_id:3,status:'active',account_expires_at:'bad-legacy'};
const et={teacher:{capacity:4,used:0,remaining:4,over_capacity:false},student:{capacity:9,used:2,remaining:7,over_capacity:false},contract_start:null,contract_end:null,contract_state:'active'};
const sample='2027-01-02T00:00:00.123',expected='2027-01-01T16:00:00.123Z';
async function mount(browser,jsx,route){
 const p=await browser.newPage({timezoneId:'America/Los_Angeles'}),errors=[],external=[];p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>r.request().url()==='https://fixture.invalid/'?r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}):(external.push(r.request().url()),r.abort()));await p.goto('https://fixture.invalid/');
 await p.evaluate(({org,orgAdmin,student,platform,bad,et})=>{
  window.calls=[];window.deny=false;window.state=[orgAdmin,student,platform,bad];window.org=org;window.authCode='';
  const good=data=>Response.json({data});
  window.fetch=async(url,opts={})=>{const method=opts.method||'GET',body=opts.body?JSON.parse(opts.body):null;window.calls.push({url,method,body});
    if(window.authCode)return Response.json({error:{code:window.authCode,message:'mock'}},{status:403});
    if(method==='GET'){
      if(url.includes('/admin/orgs/3/summary'))return good({org:window.org,stats:{},ledger:[],entitlements:et});
      if(url.startsWith('/api/admin/orgs'))return good([window.org]);
      if(url.startsWith('/api/admin/users?role=org_admin'))return good(window.state.filter(x=>x.role==='org_admin'));
      if(url.startsWith('/api/admin/users?role=platform_admin'))return good(window.state.filter(x=>x.role==='platform_admin'));
      if(url.startsWith('/api/admin/users'))return good(window.state);
      if(url==='/api/org/home')return good({org:window.org,entitlements:et,counts:{students:2,teachers:0}});
      if(url.startsWith('/api/org/accounts?'))return good(window.state.filter(x=>x.role==='student'));
      return good([]);
    }
    if(window.deny)return Response.json({error:{code:'last_permanent_admin',message:'mock denial'}},{status:409});
    const row=/^\/api\/(?:admin\/users|org\/accounts)\/(\d+)$/.exec(url);
    if(row&&method==='PUT')window.state=window.state.map(x=>x.id===Number(row[1])?{...x,...body}:x);
    return good(body);
  };
 },{org,orgAdmin,student,platform,bad,et});
 const source=`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter,Routes,Route}from'react-router-dom';import{ToastProvider,ConfirmProvider}from'./src/components.jsx';import{AuthContext,auth,api}from'./src/api.js';import{SuperOrgs,SuperOrgDetail,SuperUsers}from'./src/pages/PlatformCore.jsx';import{SuperAdmins}from'./src/pages/PlatformPages.jsx';import{OrgAccounts}from'./src/pages/OrgPages.jsx';window.testAuth=auth;window.testApi=api;const value={user:{id:99,org_id:3,role:${JSON.stringify(route.startsWith('/admin')?'platform_admin':'org_admin')},name:'合成管理员',capabilities:['account.manage','org.manage']},ready:true};createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[${JSON.stringify(route)}]}><ToastProvider><ConfirmProvider><AuthContext.Provider value={value}><Routes><Route path="${route.startsWith('/admin/orgs/')?'/admin/orgs/:id':route}" element={${jsx}}/></Routes></AuthContext.Provider></ConfirmProvider></ToastProvider></MemoryRouter>);`;
 const b=await build({stdin:{contents:source,sourcefile:'expiry-fixture.jsx',resolveDir:admin,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':JSON.stringify('production')}});await p.addScriptTag({content:b.outputFiles.find(x=>x.path.endsWith('.js')).text});
 return {p,errors,external};
}
const fixtureOptions={skip:!chromium||!fs.existsSync(chrome)};
const openBrowser=()=>chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
async function setLimited(m,time=sample){await m.getByLabel('账号有效期设置').selectOption('limited');await m.getByLabel('账号到期时间（北京时间）').fill(time);}
const writes=p=>p.evaluate(()=>window.calls.filter(c=>c.method==='POST'||c.method==='PUT'));
const field=(m,label)=>m.locator('.field').filter({hasText:label}).locator('input').first();
const clean=h=>{assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);};
test('真实Chromium新建机构首个管理员与机构详情新增管理员：UTC精确时刻、仅有管理员才创建期限',fixtureOptions,async()=>{
 const browser=await openBrowser();
 try{
  const h=await mount(browser,'<SuperOrgs/>','/admin/orgs'),p=h.p;await p.getByRole('button',{name:'新建机构'}).click();let m=p.getByRole('dialog');
  await field(m,'机构名称').fill('合成无管理员机构');await m.getByRole('button',{name:'创建',exact:true}).click();await m.waitFor({state:'detached'});assert.equal(Object.hasOwn((await writes(p))[0].body,'admin_account_expires_at'),false);
  await p.getByRole('button',{name:'新建机构'}).click();m=p.getByRole('dialog');await field(m,'机构名称').fill('合成管理员机构');await field(m,'机构管理员手机号').fill('13900000009');await field(m,'管理员初始密码').fill('SyntheticFixture2027');await setLimited(m);await m.getByRole('button',{name:'创建',exact:true}).click();await m.waitFor({state:'detached'});
  assert.equal((await writes(p))[1].body.admin_account_expires_at,expected);clean(h);
  const d=await mount(browser,'<SuperOrgDetail/>','/admin/orgs/3');await d.p.getByRole('button',{name:'添加机构管理员'}).click();m=d.p.getByRole('dialog',{name:'添加机构管理员'});await field(m,'手机号').fill('13900000008');await field(m,'初始密码').fill('SyntheticFixture2027');await setLimited(m);await m.getByRole('button',{name:'创建账号'}).click();await m.waitFor({state:'detached'});assert.equal((await writes(d.p))[0].body.account_expires_at,expected);clean(d);
 }finally{await browser.close();}
});
test('真实Chromium平台全角色账号独立到期、旧异常保留、编辑仅传改变的有效期与明确无限期',fixtureOptions,async()=>{
 const browser=await openBrowser();
 try{
  const h=await mount(browser,'<SuperUsers/>','/admin/users'),p=h.p;let row=p.getByRole('row',{name:/合成到期学员/});await row.waitFor();assert.match(await row.innerText(),/账号已到期/);assert.match(await row.innerText(),/正常/);await p.getByRole('columnheader',{name:'账号有效期'}).waitFor();await p.getByRole('columnheader',{name:'套餐有效期'}).waitFor();
  await row.getByRole('button',{name:'编辑'}).click();let m=p.getByRole('dialog');assert.equal(await m.getByLabel('账号到期时间（北京时间）').inputValue(),'2020-01-02T00:00:00.123');await m.getByRole('button',{name:'保存修改'}).click();await m.waitFor({state:'detached'});assert.equal(Object.hasOwn((await writes(p))[0].body,'account_expires_at'),false);
  await row.getByRole('button',{name:'编辑'}).click();m=p.getByRole('dialog');await m.getByLabel('账号有效期设置').selectOption('unlimited');await m.getByRole('button',{name:'保存修改'}).click();await m.waitFor({state:'detached'});assert.equal((await writes(p))[1].body.account_expires_at,null);
  row=p.getByRole('row',{name:/合成异常学员/});await row.getByText(/有效期配置异常/).waitFor();await row.getByRole('button',{name:'编辑'}).click();m=p.getByRole('dialog');await m.getByText(/原有效期未获核对或配置异常/).waitFor();await m.getByRole('button',{name:'保存修改'}).click();await m.waitFor({state:'detached'});assert.equal(Object.hasOwn((await writes(p))[2].body,'account_expires_at'),false);
  await p.getByRole('button',{name:'新建账号'}).click();m=p.getByRole('dialog');await m.getByPlaceholder('真实姓名或昵称').fill('合成新账号');await m.getByPlaceholder('11 位手机号').fill('13900000008');await m.getByPlaceholder('请输入初始密码').fill('SyntheticFixture2027');await setLimited(m);await m.getByRole('button',{name:'创建账号'}).click();await m.waitFor({state:'detached'});assert.equal((await writes(p))[3].body.account_expires_at,expected);clean(h);
 }finally{await browser.close();}
});
test('真实Chromium实际平台管理员路由保留最后永久管理员拒绝提示且不误登出，可另建有限期管理员',fixtureOptions,async()=>{
 const browser=await openBrowser();
 try{
  const h=await mount(browser,'<SuperAdmins/>','/admin/platform-admins'),p=h.p;await p.getByText('无限期',{exact:true}).waitFor();await p.getByRole('row',{name:/合成永久管理员/}).getByRole('button',{name:'编辑'}).click();let m=p.getByRole('dialog');await setLimited(m);await p.evaluate(()=>{window.deny=true;window.testAuth.set('synthetic-token')});await m.getByRole('button',{name:'保存修改'}).click();await m.getByText(/至少保留一名.*永久/).waitFor();assert.equal(await p.evaluate(()=>window.testAuth.token),'synthetic-token');assert.equal((await writes(p))[0].body.account_expires_at,expected);
  await m.getByRole('button',{name:'取消'}).click();await p.evaluate(()=>window.deny=false);await p.getByRole('button',{name:'新增平台管理员'}).click();m=p.getByRole('dialog');await m.getByPlaceholder('真实姓名或工作称呼').fill('合成有限期管理员');await m.getByPlaceholder('11 位手机号').fill('13900000008');await m.getByPlaceholder('至少 6 位').fill('SyntheticFixture2027');await setLimited(m);await m.getByRole('button',{name:'创建管理员'}).click();await m.waitFor({state:'detached'});assert.equal((await writes(p))[1].body.account_expires_at,expected);
  await p.evaluate(()=>{window.authCode='account_expired';window.testAuth.set('synthetic-token');window.revoked=0;window.addEventListener('kaka:unauthorized',()=>window.revoked++)});const invalid=await p.evaluate(async()=>{try{await window.testApi('/admin/users');}catch(e){return {message:e.message,token:window.testAuth.token,notice:window.testAuth.notice,revoked:window.revoked}}});assert.match(invalid.notice,/到期/);assert.equal(invalid.token,'');assert.equal(invalid.revoked,1);clean(h);
 }finally{await browser.close();}
});
test('真实Chromium机构新增/编辑教师与学员，账号到期仍占用启用席位、未改保留旧值',fixtureOptions,async()=>{
 const browser=await openBrowser();
 try{
  const h=await mount(browser,'<OrgAccounts/>','/org/accounts'),p=h.p,row=p.getByRole('row',{name:/合成到期学员/});await row.waitFor();assert.match(await row.innerText(),/账号已到期/);assert.match(await row.innerText(),/正常/);await p.getByText(/到期不会自动释放席位/).first().waitFor();await row.getByRole('button',{name:'编辑'}).click();let m=p.getByRole('dialog');assert.equal(await m.getByLabel('账号到期时间（北京时间）').inputValue(),'2020-01-02T00:00:00.123');await m.getByRole('button',{name:'保存修改'}).click();await m.waitFor({state:'detached'});assert.equal(Object.hasOwn((await writes(p))[0].body,'account_expires_at'),false);
  await row.getByRole('button',{name:'编辑'}).click();m=p.getByRole('dialog');await setLimited(m);await m.getByRole('button',{name:'保存修改'}).click();await m.waitFor({state:'detached'});assert.equal((await writes(p))[1].body.account_expires_at,expected);assert.equal((await writes(p))[1].body.status,'active');
  await p.getByRole('button',{name:/老师/}).click();await p.getByRole('button',{name:'新增账号'}).click();m=p.getByRole('dialog');await m.getByPlaceholder('如：小满').fill('合成教师');await m.getByPlaceholder('11 位手机号（登录账号）').fill('13900000008');await m.getByPlaceholder('请输入初始密码').fill('SyntheticFixture2027');await m.getByRole('button',{name:'创建账号'}).click();await m.waitFor({state:'detached'});assert.equal((await writes(p))[2].body.account_expires_at,null);assert.equal((await writes(p))[2].body.role,'teacher');clean(h);
 }finally{await browser.close();}
});
