import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const admin=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req('playwright-core'));}catch{}
const org={id:3,name:'合成机构',code:'TEST',contact:'测试联系人',phone:'',region:'测试',status:'suspended',plan:'standard',seats_teacher:0,seats_student:2,balance_points:100,contract_start:'2026-01-01',contract_end:'2026-12-01'};
const entitlements={teacher:{capacity:0,used:0,remaining:0,over_capacity:false},student:{capacity:2,used:4,remaining:0,over_capacity:true},contract_start:org.contract_start,contract_end:org.contract_end,contract_state:'expired'};
const account=(id,name,status)=>({id,name,phone:'139000000'+String(id).padStart(2,'0'),role:'student',org_id:org.id,status,package_id:null});
const testAccount=account(1,'合成停用学员','disabled'),deleted=account(2,'合成删除学员','deleted');
async function bundle(jsx,route){
 const source=`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter,Routes,Route}from'react-router-dom';import{ToastProvider,ConfirmProvider}from'./src/components.jsx';import{AuthContext}from'./src/api.js';import{SuperOrgs,SuperOrgDetail,SuperUsers}from'./src/pages/PlatformCore.jsx';import{OrgAccounts,OrgHome}from'./src/pages/OrgPages.jsx';const value={user:{id:99,org_id:3,role:${JSON.stringify(route.startsWith('/admin')?'platform_admin':'org_admin')},name:'合成管理员',capabilities:['account.manage','org.manage']},ready:true};createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[${JSON.stringify(route)}]}><ToastProvider><ConfirmProvider><AuthContext.Provider value={value}><Routes><Route path="${route.startsWith('/admin/orgs/')?'/admin/orgs/:id':route}" element={${jsx}}/></Routes></AuthContext.Provider></ConfirmProvider></ToastProvider></MemoryRouter>);`;
 const r=await build({stdin:{contents:source,sourcefile:'seat-fixture.jsx',resolveDir:admin,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':JSON.stringify('production')}});return r.outputFiles.find(x=>x.path.endsWith('.js')).text;
}
async function mount(browser,jsx,route){
 const page=await browser.newPage(),errors=[],network=[];page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>{network.push(r.request().url());return r.abort();});await page.setContent('<div id="root"></div>');
 await page.evaluate(({org,entitlements,testAccount,deleted})=>{
  window.calls=[];window.failSeat=false;window.org={...org};window.entitlements={...entitlements};
  const success=data=>Response.json({data}),fail=(code)=>Response.json({error:{code,message:'合成拒绝'}},{status:409});
  window.fetch=async(url,opts={})=>{const method=opts.method||'GET',body=opts.body?JSON.parse(opts.body):null;window.calls.push({url,method,body});
    if(method==='GET'){
      if(url.startsWith('/api/admin/orgs/3/summary'))return success({org:window.org,stats:{teachers:99,students:99,classes:1},ledger:[],entitlements:window.entitlements});
      if(url.startsWith('/api/admin/orgs'))return success([window.org]);if(url.startsWith('/api/admin/users'))return success([testAccount,deleted]);
      if(url==='/api/org/home')return success({org:window.org,counts:{teachers:999,students:999,classes:1},entitlements:window.entitlements});
      if(url.startsWith('/api/org/accounts?include_deleted'))return success([deleted]);
      if(url.startsWith('/api/org/accounts?'))return success([testAccount]);
      if(url==='/api/org/billing-packages')return success([{id:1,name:'合成套餐',monthly_points:100,monthly_price:99}]);
      return success([]);
    }
    if(url==='/api/admin/orgs/3'&&method==='PUT'){
      if(window.failSeat)return fail('seat_capacity_below_usage');
      window.org={...window.org,...body};window.entitlements={...window.entitlements,contract_start:window.org.contract_start,contract_end:window.org.contract_end,contract_state:'active'};return success(window.org);
    }
    if(url.startsWith('/api/org/accounts')||url.startsWith('/api/admin/users'))return fail('seat_limit_reached');
    return Response.json({error:{code:'unexpected'}},{status:400});
  };
 },{org,entitlements,testAccount,deleted});
 await page.addScriptTag({content:await bundle(jsx,route)});
 return {page,errors,network};
}
test('真实Chromium平台机构列表严格日期/零席位，详情权威用量及显式续期/恢复，409不覆盖数据', {skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const list=await mount(browser,'<SuperOrgs/>','/admin/orgs');const p=list.page;
  await p.getByText(/教师 0（无席位）/).waitFor();await p.getByText(/实际用量见详情/).waitFor();await p.getByRole('button',{name:'编辑',exact:true}).click();
  const m=p.getByRole('dialog'),field=label=>m.locator('.field').filter({hasText:label}).locator('input');
  await m.getByText(/北京时间.*结束日/).first().waitFor();await field('运营服务结束日期').fill('2026-02-30');await m.getByRole('button',{name:'保存',exact:true}).click();await m.getByText(/不是有效的日历日期/).waitFor();
  assert.equal(await p.evaluate(()=>window.calls.filter(x=>x.method==='PUT').length),0);await field('运营服务结束日期').fill('2027-01-01');await m.getByRole('button',{name:'保存',exact:true}).click();await m.waitFor({state:'detached'});
  const save=await p.evaluate(()=>window.calls.find(x=>x.method==='PUT').body);assert.equal(save.contract_end,'2027-01-01');assert.equal(Object.hasOwn(save,'seats_teacher'),false);assert.equal(Object.hasOwn(save,'seats_student'),false);assert.deepEqual(list.errors,[]);assert.deepEqual(list.network,[]);
  const detail=await mount(browser,'<SuperOrgDetail/>','/admin/orgs/3'),q=detail.page;
  await q.getByText('服务期限已结束',{exact:true}).waitFor();await q.getByText(/历史超额 2 · 可新增 0/).waitFor();await q.getByText(/上限 0（无席位） · 可新增 0/).waitFor();assert.equal(await q.getByText('99',{exact:true}).count(),0);
  await q.getByRole('button',{name:'编辑服务期限与席位'}).click();const d=q.getByRole('dialog',{name:'编辑运营服务期限与席位'});await d.getByLabel('合作状态').selectOption('active');await d.getByLabel('运营服务结束日期').fill('2027-12-31');await d.getByLabel('学员席位数').fill('1');
  await q.evaluate(()=>window.failSeat=true);await d.getByRole('button',{name:'保存运营设置'}).click();await d.getByText(/席位降低到当前已启用账号用量以下/).waitFor();assert.equal(await d.count(),1);assert.equal(await q.evaluate(()=>window.org.contract_end),org.contract_end);
  await q.evaluate(()=>window.failSeat=false);await d.getByLabel('学员席位数').fill('2');await d.getByRole('button',{name:'保存运营设置'}).click();await d.waitFor({state:'detached'});await q.getByText('服务期限内',{exact:true}).waitFor();const writes=await q.evaluate(()=>window.calls.filter(x=>x.method==='PUT'));assert.equal(writes.length,2);assert.deepEqual(writes[1].body,{contract_end:'2027-12-31',status:'active'});assert.deepEqual(detail.errors,[]);assert.deepEqual(detail.network,[]);
 }finally{await browser.close();}
});
test('真实Chromium机构与平台账号新增/启用/恢复的409提示，旧超额仍能核对且无虚假成功', {skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const h=await mount(browser,'<OrgAccounts/>','/org/accounts'),p=h.page;
  await p.getByText(/历史超额 2 · 可新增 0/).waitFor();await p.getByText(/上限 0（无席位）/).waitFor();await p.getByRole('button',{name:'新增账号'}).click();
  const m=p.getByRole('dialog');await m.getByPlaceholder('如：小满').fill('合成新增');await m.getByPlaceholder('11 位手机号（登录账号）').fill('13900000009');await m.getByPlaceholder('请输入初始密码').fill('SyntheticFixture2026');await m.getByRole('button',{name:'创建账号'}).click();
  await m.getByText(/席位已用满或没有可新增名额/).waitFor();assert.equal(await p.getByText('账号已创建',{exact:true}).count(),0);await m.getByRole('button',{name:'取消'}).click();
  await p.getByRole('row',{name:/合成停用学员/}).getByRole('button',{name:'启用',exact:true}).click();await p.locator('.toast.error').filter({hasText:'席位已用满'}).first().waitFor();assert.match(await p.getByRole('row',{name:/合成停用学员/}).innerText(),/已停用/);
  await p.getByRole('button',{name:/回收站/}).click();await p.getByRole('row',{name:/合成删除学员/}).getByRole('button',{name:'恢复账号'}).click();await p.waitForFunction(()=>window.calls.some(x=>x.method==='POST'&&x.url.endsWith('/restore')));assert.equal(await p.getByText('账号已恢复',{exact:true}).count(),0);
  const writes=await p.evaluate(()=>window.calls.filter(x=>['POST','PUT'].includes(x.method)));assert.deepEqual(writes.map(r=>r.url),['/api/org/accounts','/api/org/accounts/1','/api/org/accounts/2/restore']);
  const platform=await mount(browser,'<SuperUsers/>','/admin/users'),q=platform.page;await q.getByRole('row',{name:/合成删除学员/}).waitFor();
  await q.getByRole('row',{name:/合成删除学员/}).getByRole('button',{name:'编辑'}).click();const edit=q.getByRole('dialog');assert.equal(await edit.locator('.field').filter({hasText:'状态'}).locator('input').inputValue(),'已注销（请使用列表「恢复」单独确认）');await edit.getByRole('button',{name:'取消'}).click();
  await q.getByRole('row',{name:/合成删除学员/}).getByRole('button',{name:'恢复',exact:true}).click();await q.getByRole('button',{name:'确认恢复'}).click();await q.locator('.toast.error').filter({hasText:'席位已用满'}).first().waitFor();assert.deepEqual(await q.evaluate(()=>window.calls.filter(x=>x.method==='PUT').map(x=>x.body)),[{status:'active'}]);
  assert.deepEqual(h.errors,[]);assert.deepEqual(h.network,[]);assert.deepEqual(platform.errors,[]);assert.deepEqual(platform.network,[]);
 }finally{await browser.close();}
});
