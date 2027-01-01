import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const ready={mode:'tencent',development:false,configured:true,reset_available:true,retry_after:60,expires_in:300,dev_code_visible:false};
const challenge_id='a'.repeat(32);
const phone='13800000991',newPassword='fixture-reset-Strong!';
test('真实登录界面：恢复状态、显式发送、倒计时与手填验证码/双密码、恢复成功不自动登录、旧页面结果丢弃',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({loader:{'.png':'dataurl'},stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import LoginScreen from './src/pages/LoginScreen.jsx';import './src/styles.css';createRoot(document.getElementById('root')).render(<LoginScreen info={{apiBase:'https://fixture.invalid',version:'1'}} onLogged={r=>window.logged.push(r)} />);`,sourcefile:'recovery-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage(),errors=[],remote=[];page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{if(r.request().url()==='https://fixture.invalid/')return r.fulfill({contentType:'text/html',body:'<div id="root"></div>'});remote.push(r.request().url());return r.abort();});
  await page.goto('https://fixture.invalid/');
  await page.evaluate(()=>{window.calls=[];window.pending=[];window.logged=[];const invoke=kind=>args=>{window.calls.push({kind,args});return new Promise(resolve=>window.pending.push({kind,args,resolve}));};window.kaka={auth:{recoveryStatus:invoke('status'),sendResetCode:invoke('send'),resetPassword:invoke('reset'),login:invoke('login'),logout:invoke('logout')},cloud:{request:invoke('cloud')}};});
  await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith('.js')).text});
  const css=bundle.outputFiles.find(f=>f.path.endsWith('.css'));if(css)await page.addStyleTag({content:css.text});
  const resolve=async(kind,reply)=>{await page.waitForFunction(k=>window.pending.some(x=>x.kind===k),kind);return page.evaluate(({kind,reply})=>{const i=window.pending.findIndex(x=>x.kind===kind),p=window.pending.splice(i,1)[0];p.resolve(reply);return p.args;},{kind,reply});};
  const count=kind=>page.evaluate(k=>window.calls.filter(x=>x.kind===k).length,kind);
  const open=page.getByRole('button',{name:'忘记密码？',exact:true});
  await open.waitFor();assert.equal(await count('send'),0);await open.click();
  const panel=page.getByTestId('password-recovery'),send=panel.getByRole('button',{name:'发送验证码',exact:true}),reset=panel.getByRole('button',{name:'重置密码',exact:true}),back=panel.getByRole('button',{name:'返回登录',exact:true});
  await panel.waitFor();assert.equal(await send.isDisabled(),true);
  await resolve('status',{ok:true,data:{mode:'disabled',development:false,configured:false,reset_available:false,retry_after:60,expires_in:300,dev_code_visible:false}});
  await panel.getByText(/短信服务未启用/).waitFor();
  assert.equal(await send.isDisabled(),true);assert.equal(await reset.isDisabled(),true);await back.click();
  // Old pending status from one recovery panel must not affect a new mount.
  await open.click();await page.waitForFunction(()=>window.pending.some(x=>x.kind==='status'));await back.click();
  await open.click();await page.waitForFunction(()=>window.pending.filter(x=>x.kind==='status').length===2);
  await resolve('status',{ok:true,data:{mode:'dev',development:true,configured:true,reset_available:true,retry_after:60,expires_in:300,dev_code_visible:true}});
  await resolve('status',{ok:true,data:ready});await panel.getByText(/真实短信/).waitFor();
  await panel.getByLabel('注册手机号',{exact:true}).fill(phone);assert.equal(await count('send'),0);
  await send.click();const args=await resolve('send',{ok:true,data:{mode:'tencent',delivery:'accepted',challenge_id,expires_in:300,retry_after:60,dev_code:'123456'}});
  assert.deepEqual(args,{phone});assert.equal(await count('send'),1);
  await panel.getByRole('button',{name:/\d+ 秒后可重发/}).waitFor();assert.equal(await panel.getByRole('button',{name:/\d+ 秒后可重发/}).isDisabled(),true);
  // A surprising dev_code in a real-mode response must be discarded.
  assert.equal(await panel.getByText('123456',{exact:false}).count(),0);
  const code=panel.getByLabel('短信验证码',{exact:true}),p1=panel.getByLabel('新密码',{exact:true}),p2=panel.getByLabel('确认新密码',{exact:true});
  assert.equal(await code.inputValue(),'');await code.fill('654321');await p1.fill(newPassword);await p2.fill('mismatch-password');
  assert.equal(await reset.isDisabled(),true);assert.equal(await count('reset'),0);await p2.fill(newPassword);await reset.click();
  const resetArgs=await resolve('reset',{ok:false,status:400,error:{code:'invalid_code',message:'验证码错误或已过期'}});
  assert.deepEqual(resetArgs,{phone,code:'654321',new_password:newPassword,challenge_id});await panel.getByRole('alert').getByText(/验证码错误或已过期/).waitFor();
  await code.fill('654322');await reset.click();await resolve('reset',{ok:true,data:{ok:true,requires_relogin:true}});
  await panel.getByText(/密码已重置/).waitFor();assert.equal(await count('login'),0);assert.equal(await page.evaluate(()=>window.logged.length),0);
  await back.click();await panel.waitFor({state:'detached'});assert.equal(await page.locator('#login-password').inputValue(),'');assert.equal(await page.locator('#login-account').inputValue(),phone);
  // Demo only: render actual synthetic dev code as a distinct textual code;
  // don't fill the code on the student's behalf.
  await open.click();await resolve('status',{ok:true,data:{...ready,mode:'dev',development:true,dev_code_visible:true}});await panel.getByText(/开发演示/).waitFor();
  await send.click();await resolve('send',{ok:true,data:{mode:'dev',delivery:'dev',challenge_id,expires_in:300,retry_after:60,dev_code:'111222'}});await panel.getByText(/111222/).waitFor();assert.equal(await code.inputValue(),'');
  await back.click();await panel.waitFor({state:'detached'});
  assert.equal(await count('cloud'),0);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
