import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const admin=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req('playwright-core'));}catch{}
const pkg={id:8,name:'合成套餐',active:1,monthly_points:50,monthly_price:35,sort:0,features_json:'["并非模型权限"]',allowed_models:null,allowed_models_valid:true};
const student={id:6,name:'合成学员',phone:'13900000006',role:'student',status:'active',org_id:3,account_expires_at:null,package_id:8,package_expire_at:'2099-01-31'};
const opts=[{id:'kaka-chat',modality:'chat',enabled:true},{id:'kaka-code',modality:'code',enabled:false},{id:'kaka-realtime',modality:'realtime',enabled:false}];
const org={id:3,name:'合成机构',status:'active',balance_points:77};
const receipt={id:55,student_id:student.id,student_name:student.name,package_name:pkg.name,package_id:pkg.id,kind:'booster',months:1,status:'activated',amount:35,granted_points:50,package_expire_before:'2099-01-31',package_expire_after:'2099-01-31'};
async function mount(browser,component,route){
 const p=await browser.newPage(),errors=[],external=[];p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message));await p.route('**/*',r=>{if(r.request().url()==='https://fixture.invalid/')return r.fulfill({contentType:'text/html',body:'<div id="root"></div>'});external.push(r.request().url());return r.abort();});await p.goto('https://fixture.invalid/');
 await p.evaluate(({pkg,student,opts,org,receipt})=>{
  window.calls=[];window.deny=false;window.failOnce=false;window.pkg=pkg;window.student=student;window.orders=[{...receipt,id:54,kind:'package',granted_points:null,package_expire_before:null,package_expire_after:null}];const good=data=>Response.json({data});
  window.fetch=async(url,o={})=>{const method=o.method||'GET',body=o.body?JSON.parse(o.body):null;window.calls.push({url,method,body});
    if(method==='GET'){
      if(url==='/api/org/billing-packages/model-options')return good(opts);if(url==='/api/org/billing-packages')return good([window.pkg]);if(url.startsWith('/api/org/accounts?'))return good([window.student]);
      if(url==='/api/org/home')return good({org,counts:{students:1,teachers:0},entitlements:{teacher:{capacity:5,used:0,remaining:5,over_capacity:false},student:{capacity:5,used:1,remaining:4,over_capacity:false},contract_start:null,contract_end:null,contract_state:'active'}});
      if(url==='/api/org/student-orders')return Response.json({data:window.orders,policy:{unified_activation:1}});
      return good([]);
    }
    if(window.failOnce){window.failOnce=false;throw Error('response lost');}
    if(url==='/api/org/billing-packages/8'&&method==='PUT'){window.pkg={...window.pkg,...body};return good(window.pkg);}
    if(url==='/api/org/accounts/6'&&method==='PUT'){window.student={...window.student,...body};return good(window.student);}
    if(url==='/api/org/accounts/6/activate'){const order={...receipt,kind:body.kind,package_expire_after:body.kind==='booster'?'2099-01-31':'2099-02-28'};return good({order,account:window.student,granted_points:50,idempotent:false});}
    if(url==='/api/org/student-orders'){window.orders.push({...receipt,kind:body.kind});return Response.json({data:receipt,orders:[receipt],unified_activation:true,idempotent:false});}
    return good(body);
  };
 },{pkg,student,opts,org,receipt});
 const source=`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter}from'react-router-dom';import{ToastProvider,ConfirmProvider}from'./src/components.jsx';import{AuthContext}from'./src/api.js';import{OrgBillingPackages,OrgAccounts,OrgStudentOrders}from'./src/pages/OrgPages.jsx';createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={[${JSON.stringify(route)}]}><ToastProvider><ConfirmProvider><AuthContext.Provider value={{user:{id:1,role:'org_admin',org_id:3,status:'active',capabilities:['billing.manage','account.manage']}}}><${component}/></AuthContext.Provider></ConfirmProvider></ToastProvider></MemoryRouter>);`;
 const b=await build({stdin:{contents:source,sourcefile:'package-ui.jsx',resolveDir:admin,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':JSON.stringify('production')}});await p.addScriptTag({content:b.outputFiles.find(x=>x.path.endsWith('.js')).text});return {p,errors,external};
}
const config={skip:!chromium||!fs.existsSync(chrome)},launch=()=>chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
const writes=p=>p.evaluate(()=>window.calls.filter(c=>c.method==='POST'||c.method==='PUT'));
const clean=h=>{assert.deepEqual(h.errors,[]);assert.deepEqual(h.external,[]);};
test('真实Chromium套餐允许模型：共享 null、明确无付费 []、选逻辑模型而非特色文案',config,async()=>{
 const browser=await launch();try{
  const h=await mount(browser,'OrgBillingPackages','/org/billing-packages'),p=h.p;await p.getByText('共享默认',{exact:true}).waitFor();await p.getByRole('button',{name:'编辑'}).click();let m=p.getByRole('dialog');await m.getByLabel('套餐模型权限').selectOption('limited');await m.getByRole('button',{name:'保存',exact:true}).click();await m.waitFor({state:'detached'});assert.deepEqual((await writes(p))[0].body.allowed_models,[]);
  await p.getByRole('button',{name:'编辑'}).click();m=p.getByRole('dialog');assert.equal(await m.getByRole('checkbox',{name:/kaka-code/}).count(),0);await m.getByRole('checkbox',{name:/语音对话.*kaka-realtime/}).check();await m.getByRole('button',{name:'保存',exact:true}).click();await m.waitFor({state:'detached'});assert.deepEqual((await writes(p))[1].body.allowed_models,['kaka-realtime']);
  await p.getByRole('button',{name:'编辑'}).click();m=p.getByRole('dialog');await m.getByLabel('套餐模型权限').selectOption('shared');await m.getByRole('button',{name:'保存',exact:true}).click();await m.waitFor({state:'detached'});assert.equal((await writes(p))[2].body.allowed_models,null);clean(h);
 } finally{await browser.close();}
});
test('真实Chromium账号续期与档案校正：月底夹取、正向发积分、独立账号有效期、网络重试保留request_id',config,async()=>{
 const browser=await launch();try{
  const h=await mount(browser,'OrgAccounts','/org/accounts'),p=h.p;await p.getByRole('row',{name:/合成学员/}).waitFor();await p.getByRole('button',{name:'续期',exact:true}).click();let m=p.getByRole('dialog');await m.getByText(/2099-02-28/).waitFor();await m.getByText(/增加.*共享积分|发入机构共享积分/).first().waitFor();await p.evaluate(()=>window.failOnce=true);await m.getByRole('button',{name:'确认开通'}).click();await m.getByText(/无法连接服务器/).waitFor();await m.getByRole('button',{name:'确认开通'}).click();await m.waitFor({state:'detached'});let calls=await writes(p);assert.equal(calls[0].body.request_id,calls[1].body.request_id);assert.equal(calls[1].body.kind,'package');assert.equal('account_expires_at'in calls[1].body,false);
  await p.getByRole('button',{name:'编辑',exact:true}).click();m=p.getByRole('dialog');await m.getByLabel('套餐到期日（北京时间）').fill('2099-03-31');await m.getByRole('button',{name:'保存修改'}).click();await p.getByRole('button',{name:'确认校正'}).click();await m.waitFor({state:'detached'});calls=await writes(p);assert.equal(calls[2].body.package_expire_at,'2099-03-31');assert.equal(Object.hasOwn(calls[2].body,'account_expires_at'),false);clean(h);
 } finally{await browser.close();}
});
test('真实Chromium学员加油包明确不改期限、订单旧回执未知和真实新回执、失败重试不双发',config,async()=>{
 const browser=await launch();try{
  const h=await mount(browser,'OrgStudentOrders','/org/student-orders'),p=h.p;await p.getByText(/旧订单未登记/).first().waitFor();await p.getByRole('button',{name:'新建开通订单'}).click();const m=p.getByRole('dialog');await m.getByLabel('学员').selectOption('6');await m.getByLabel('订单类型').selectOption('booster');await m.getByText(/只增加机构共享积分，不改变/).waitFor();await p.evaluate(()=>window.failOnce=true);await m.getByRole('button',{name:'创建并立即生效'}).click();await m.getByText(/无法连接服务器/).waitFor();await m.getByRole('button',{name:'创建并立即生效'}).click();await m.waitFor({state:'detached'});const calls=await writes(p);assert.equal(calls[0].body.request_id,calls[1].body.request_id);assert.equal(calls[1].body.kind,'booster');await p.getByRole('row',{name:/加油包/}).getByText(/2099-01-31/).waitFor();clean(h);
 } finally{await browser.close();}
});
