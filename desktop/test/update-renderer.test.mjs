import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
const artifact={name:'KakaMaker-fixture.zip',url:'https://releases.invalid/stable/KakaMaker-fixture.zip',bytes:32100,sha256:'a'.repeat(64)};
const result=(over={})=>({status:'update_available',signed:true,current_version:'1.0.0',version:'1.1.0',channel:'stable',sequence:7,issued_at:new Date(Date.now()-1000).toISOString(),expires_at:new Date(Date.now()+3600000).toISOString(),notes:['合成发布说明 <img src=x onerror=window.executed=true>'],artifact,...over});
test('真实 App/Chromium：关于仅离线读取，主动签名检查零参数、防重复、纯文本核验提醒、手动复制、关闭/换账号丢弃旧响应',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import App from './src/App.jsx';createRoot(document.getElementById('root')).render(React.createElement(App));`,sourcefile:'update-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',define:{'process.env.NODE_ENV':JSON.stringify('production')}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage(),errors=[],network=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>{network.push(r.request().url());return r.abort();});await page.setContent('<div id="root"></div>');
  await page.evaluate(()=>{
    window.calls=[];window.pending=[];window.copied=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async s=>window.copied.push(s)}});
    const me={ok:true,user:{id:7,org_id:9,name:'合成学生',role:'student',status:'active'},org:{id:9,status:'active',name:'合成机构'},capabilities:['work.read','work.manage'],session_epoch:4};
    window.kaka={app:{info:async()=>({version:'1.0.0',apiBase:'http://fixture.invalid',platform:'darwin',engine:{state:'ready',ready:true,model:'kaka-local',version:'fixture'}}),
      updateInfo:async(...args)=>{window.calls.push({type:'offline',args});return {status:'offline',signed:false,current_version:'1.0.0',version:'1.2.0',has_update:true,notes:['本地历史'],feed_url:'https://untrusted.invalid'};},
      checkUpdate:(...args)=>{window.calls.push({type:'check',args});return new Promise(resolve=>window.pending.push(resolve));}},
      auth:{me:async()=>me,onInvalidated:fn=>{window.invalidate=fn;return()=>{};},logout:async()=>({ok:true})},
      projects:{list:async()=>[],onRunEvent:()=>()=>{}},engine:{onEvent:()=>()=>{},status:async()=>({state:'ready',ready:true,model:'kaka-local'})},cloud:{request:async()=>({ok:true,data:{data:[]}})}};
  });
  await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
  const menu=page.getByRole('button',{name:'账号与设置'}),dialog=page.getByRole('dialog',{name:'关于咔咔创客'}),panel=page.getByTestId('signed-update-panel');
  const open=async()=>{await menu.click();await page.getByRole('button',{name:'关于与更新'}).click();await dialog.waitFor();await panel.waitFor();};
  await menu.waitFor();assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  await open();await panel.getByText(/离线历史/).first().waitFor();assert.equal(await panel.getByText(/untrusted.invalid/).count(),0);assert.equal(await panel.getByText(/当前已是最新版本/).count(),0);
  assert.deepEqual(await page.evaluate(()=>window.calls),[{type:'offline',args:[]}]);
  const check=panel.getByRole('button',{name:'检查更新',exact:true});await check.click();await panel.getByRole('button',{name:'检查中…'}).waitFor();assert.equal(await panel.getByRole('button',{name:'检查中…'}).isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.type==='check')),[{type:'check',args:[]}]);await page.evaluate(r=>window.pending.shift()(r),result());
  await panel.getByText(/签名元数据已核验，实际下载文件尚未核对/).waitFor();await panel.getByText(artifact.sha256,{exact:true}).waitFor();await panel.getByText(artifact.url,{exact:true}).waitFor();
  assert.equal(await panel.locator('a').count(),0);assert.equal(await page.evaluate(()=>window.executed),undefined);assert.deepEqual(await page.evaluate(()=>window.copied),[]);
  await panel.getByRole('button',{name:'复制下载链接'}).click();assert.deepEqual(await page.evaluate(()=>window.copied),[artifact.url]);assert.deepEqual(network,[]);
  await check.click();await page.evaluate(()=>window.pending.shift()({status:'error',signed:false,current_version:'1.0.0',code:'update_signature_invalid',message:'更新签名无效，已拒绝该版本。'}));await panel.getByText(/更新签名无效/).waitFor();assert.equal(await panel.getByRole('button',{name:'复制下载链接'}).count(),0);assert.equal(await panel.getByText(artifact.url,{exact:true}).count(),0);
  await check.click();await dialog.getByRole('button',{name:'关闭'}).click();await dialog.waitFor({state:'detached'});await open();await panel.getByText(/离线历史/).first().waitFor();
  await page.evaluate(r=>window.pending.shift()(r),result({version:'9.9.9'}));
  assert.equal(await panel.getByText(/9\.9\.9/).count(),0);assert.equal(await panel.getByRole('button',{name:'复制下载链接'}).count(),0);
  await check.click();await page.evaluate(()=>window.pending.shift()({status:'not_configured',signed:false,current_version:'1.0.0',message:'当前安装包尚未配置可信签名更新源。'}));await panel.getByText(/尚未配置可信签名更新源/).waitFor();assert.equal(await panel.getByRole('button',{name:'复制下载链接'}).count(),0);
  await check.click();await page.evaluate(r=>window.pending.shift()(r),result({expires_at:new Date(Date.now()-1000).toISOString()}));await panel.getByText(/该签名元数据已过期/).waitFor();assert.equal(await panel.getByRole('button',{name:'复制下载链接'}).count(),0);assert.equal(await panel.getByText(artifact.url,{exact:true}).count(),0);
  await check.click();await page.evaluate(()=>window.invalidate({error:{message:'合成会话撤销'}}));await dialog.waitFor({state:'detached'});await page.evaluate(r=>window.pending.shift()(r),result({version:'8.8.8'}));assert.equal(await page.getByText(/8\.8\.8/).count(),0);assert.deepEqual(network,[]);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
