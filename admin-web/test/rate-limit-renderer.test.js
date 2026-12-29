import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const admin=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req('playwright-core'));}catch{}
const scopeNames=['course_access','ai_request','works_publish'],policy={window_seconds:60,min:1,max:10000,defaults:Object.fromEntries(scopeNames.map(k=>[k,60])),default_valid:true,scopes:scopeNames.map(scope=>({scope,label:scope}))};
const rules=[
 {id:1,org_id:3,scope:'org',scope_canonical:'course_access',rule_valid:true,legacy:true,max_per_minute:120,enabled:1},
 {id:2,org_id:3,scope:'课程访问',scope_canonical:'course_access',rule_valid:true,legacy:true,max_per_minute:30,enabled:1},
 {id:3,org_id:3,scope:'export',scope_canonical:null,rule_valid:false,legacy:true,max_per_minute:1,enabled:1},
 {id:4,org_id:3,scope:'ai_request',scope_canonical:'ai_request',rule_valid:true,legacy:false,max_per_minute:33,enabled:0},
];
const orgs=[{id:3,name:'合成机构甲',status:'active'},{id:4,name:'合成机构乙',status:'active'}];
async function mount(browser,component){
 const p=await browser.newPage(),errors=[],network=[];p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message));await p.route('**/*',r=>{if(r.request().url()==='https://fixture.invalid/')return r.fulfill({contentType:'text/html',body:'<div id="root"></div>'});network.push(r.request().url());return r.abort();});await p.goto('https://fixture.invalid/');
 await p.evaluate(({rules,policy,orgs})=>{
  window.rules=rules;window.policy=policy;window.calls=[];window.settings={'platform.name':'合成平台','billing.points_per_yuan':100,'region.warning_ratio':0.8,'seat.warning_ratio':0.9,'access.rate_limit_default':60};
  const good=data=>Response.json({data}),bad=(code,status)=>Response.json({error:{code,message:'fixture refusal'}},{status});
  window.fetch=async(url,o={})=>{const method=o.method||'GET',body=o.body?JSON.parse(o.body):null;window.calls.push({url,method,body});
    if(method==='GET'){
      if(url.startsWith('/api/admin/orgs'))return good(orgs);
      if(url==='/api/admin/rate-limits/policy')return good(window.policy);
      if(url.startsWith('/api/admin/rate-limits/effective?')){const org_id=Number(url.split('=').at(-1));return good({org_id,defaults:window.policy.defaults,default_valid:window.policy.default_valid,scopes:window.policy.scopes.map(({scope})=>{const active=window.rules.filter(r=>r.org_id===org_id&&r.scope_canonical===scope&&r.rule_valid&&r.enabled);return {scope,max_per_minute:active.length?Math.min(...active.map(r=>r.max_per_minute)):60,source:active.length?'override':'default',active_rule_ids:active.map(r=>r.id),legacy_conflicts:active.length>1,invalid_rule_ids:[]};})});}
      if(url.startsWith('/api/admin/rate-limits'))return good(window.rules);
      if(url==='/api/admin/settings')return good(window.settings);
      if(url==='/api/admin/ai-provider')return good({});
      if(url==='/api/admin/sms/status')return good({mode:'disabled',configured:false});
      return good([]);
    }
    if(url==='/api/admin/rate-limits'&&method==='POST'){if(window.rules.some(r=>r.org_id===body.org_id&&r.scope_canonical===body.scope))return bad('rate_rule_conflict',409);window.rules.push({...body,id:5,scope_canonical:body.scope,rule_valid:true,legacy:false});return good(window.rules.at(-1));}
    if(url.startsWith('/api/admin/rate-limits/')&&method==='PUT'){const id=Number(url.split('/').at(-1));window.rules=window.rules.map(r=>r.id===id?{...r,...body,...(body.scope?{scope_canonical:body.scope,legacy:false,rule_valid:true}:{})}:r);return good(window.rules.find(r=>r.id===id));}
    if(url.startsWith('/api/admin/rate-limits/')&&method==='DELETE'){const id=Number(url.split('/').at(-1));window.rules=window.rules.filter(r=>r.id!==id);return good({});}
    if(url==='/api/admin/settings'&&method==='PUT'){window.settings={...window.settings,...body.settings};return good(window.settings);}
    return bad('unexpected',400);
  };
 },{rules,policy,orgs});
 const source=`import React from'react';import{createRoot}from'react-dom/client';import{MemoryRouter}from'react-router-dom';import{ToastProvider,ConfirmProvider}from'./src/components.jsx';import{AuthContext}from'./src/api.js';import{SuperRateLimits}from'./src/pages/PlatformTrust.jsx';import{SuperBilling}from'./src/pages/PlatformFinance.jsx';createRoot(document.getElementById('root')).render(<MemoryRouter><ToastProvider><ConfirmProvider><AuthContext.Provider value={{user:{id:1,role:'platform_admin',capabilities:['ai.manage','billing.manage','org.manage']}}}><${component}/></AuthContext.Provider></ConfirmProvider></ToastProvider></MemoryRouter>);`;
 const built=await build({stdin:{contents:source,sourcefile:'rate-fixture.jsx',resolveDir:admin,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});await p.addScriptTag({content:built.outputFiles.find(x=>x.path.endsWith('.js')).text});return{p,errors,network};
}
const config={skip:!chromium||!fs.existsSync(chrome)},launch=()=>chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
const writes=p=>p.evaluate(()=>window.calls.filter(c=>c.method==='POST'||c.method==='PUT'||c.method==='DELETE'));
test('真实平台限流管理：canonical三选与legacy明示、服务端effective、重复/小数拒绝、停用与删除继承',config,async()=>{
 const browser=await launch();try{
  const h=await mount(browser,'SuperRateLimits'),p=h.p;const effective=p.getByTestId('rate-limits-effective');await effective.waitFor();await p.getByLabel('核对机构实际限流').selectOption('3');await effective.getByText(/30 次\/分钟/).waitFor();await effective.getByText(/多个有效规则/).waitFor();await p.getByText(/未知范围（未生效）/).waitFor();
  await p.getByRole('button',{name:'新增规则'}).click();const modal=p.getByRole('dialog');const scope=modal.getByLabel('限流范围');assert.deepEqual(await scope.locator('option').evaluateAll(x=>x.map(o=>o.value).filter(Boolean)),scopeNames);
  await scope.selectOption('ai_request');await modal.getByLabel('每分钟上限').fill('1.5');await modal.getByRole('button',{name:'新增规则'}).click();await modal.getByRole('alert').getByText(/1–10000/).waitFor();assert.equal((await writes(p)).length,0);
  await modal.getByLabel('每分钟上限').fill('42');await modal.getByRole('button',{name:'新增规则'}).click();await modal.getByText(/已经存在.*范围|已有.*范围/).waitFor();assert.equal((await writes(p))[0].body.max_per_minute,42);
  await scope.selectOption('works_publish');await modal.getByRole('button',{name:'新增规则'}).click();await modal.waitFor({state:'detached'});await effective.getByText(/42 次\/分钟/).waitFor();
  const legacy=p.getByRole('row',{name:/课程访问.*课程访问/}).filter({hasText:'30 次 / 分钟'});await legacy.getByRole('switch').click();const off=p.getByRole('dialog');await off.getByText(/其余.*规则|继承/).first().waitFor();await off.getByRole('button',{name:'确认停用'}).click();await effective.getByText(/120 次\/分钟/).waitFor();
  assert.deepEqual(h.errors,[]);assert.deepEqual(h.network,[]);
 }finally{await browser.close();}
});
test('真实平台默认设置严格值：0/小数不静默改60，修改其他设置不重写旧有效值',config,async()=>{
 const browser=await launch();try{
  const h=await mount(browser,'SuperBilling'),p=h.p;await p.getByRole('button',{name:'平台运营设置',exact:true}).click();const rate=p.getByLabel('平台默认限流');await rate.waitFor();await rate.fill('0');await p.getByRole('button',{name:'保存平台设置'}).click();await p.locator('.toast.error').filter({hasText:'1–10000'}).first().waitFor();assert.equal((await writes(p)).length,0);
  await rate.fill('60');await p.getByRole('button',{name:'保存平台设置'}).click();await p.waitForFunction(()=>window.calls.some(x=>x.method==='PUT'));assert.equal(Object.hasOwn((await writes(p))[0].body.settings,'access.rate_limit_default'),false);
  await p.waitForFunction(()=>{const x=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('已保存'));return x&&!x.disabled;});
  await rate.fill('110');await p.getByRole('button',{name:/保存平台设置|已保存/}).click();await p.waitForFunction(()=>window.calls.filter(x=>x.method==='PUT').length===2);assert.equal((await writes(p))[1].body.settings['access.rate_limit_default'],110);
  assert.deepEqual(h.errors,[]);assert.deepEqual(h.network,[]);
 }finally{await browser.close();}
});
