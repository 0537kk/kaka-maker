import {syntheticGrant} from './fixtures/student-grant.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import zlib from 'node:zlib';
import {build} from 'esbuild';
const desktop=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),req=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=req(path.join(desktop,'../admin-web/node_modules/playwright-core')));}catch{}
function crc32(b){let crc=0xffffffff;for(const v of b){crc^=v;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const kind=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([kind,data])));return Buffer.concat([len,kind,data,crc]);}
function pngWithPrivateMetadata(){const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('tEXt',Buffer.from('PrivateName\0EXIF FIXTURE')),chunk('IDAT',zlib.deflateSync(Buffer.from([0,0,100,200,255]))),chunk('IEND',Buffer.alloc(0))]);}
const work={id:42,status:'published',published_revision:{id:81,number:2}};
const share={id:17,work_id:42,revision_id:81,revision_number:2,snapshot_hash:'a'.repeat(64),title:'匿名作品',description:'纯文字 <img src=x onerror=window.executed=true>',has_image:true,image_hash:null,status:'pending',revision:1,requested_at:'2026-12-29T11:00:00Z',reviewed_at:null,review_reason:'',revoked_at:null,revocation_reason:'',expires_at:null,link_state:'not_issued',can_issue:false,can_revoke:true};
const link='https://fixture.invalid/share/'+'t'.repeat(43);
const list=(shares=[],w=work)=>({ok:true,data:{work:w,shares,total:shares.length,page:1,page_size:20}});
test('真实 Workspace DOM：仅本人作品显式申请、匿名字段/截图去元数据、审核后单次链接、复制/轮换/撤销、切换项目丢弃、无交接入口',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import Workspace from './src/pages/Workspace.jsx';
 function Fixture(){const [request,setRequest]=useState(null),[allowed,setAllowed]=useState(true);window.openFixtureProject=id=>setRequest({id,nonce:Date.now()});window.setShareCapability=setAllowed;return React.createElement(Workspace,{user:{id:7,name:'私人真实姓名'},session:{epoch:4,user:{id:7,org_id:9,role:'student',status:'active'},org:{id:9,status:'active'},studentProtection:${JSON.stringify(syntheticGrant())},capabilities:['meeting.read','work.manage','work.read',...(allowed?['class.read','public_share.manage']:[])]},access:{ai:true,workManage:true,workRead:true},notify:msg=>window.notices.push(msg),engine:{model:'kaka-local',state:'ready',ready:true,demo:true},openRequest:request});}
 createRoot(document.getElementById('root')).render(React.createElement(Fixture));`,sourcefile:'share-fixture.jsx',resolveDir:desktop,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage(),errors=[],remote=[];page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>{remote.push(r.request().url());return r.abort();});
  await page.setContent('<div id="root"></div>');
  await page.evaluate(()=>{
    window.pending=[];window.calls=[];window.hermes=[];window.writes=[];window.notices=[];window.clipboard='';
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{window.clipboard=t;}}});
    window.confirm=()=>true;
    const items=[{id:'p-personal',title:'含有实名的本机作品',cloudWorkId:42,cloudRevision:3,cloudPublishedRevision:2,cloudStatus:'published'},{id:'p-other',title:'另一个作品',cloudStatus:'local'}];
    window.kaka={sharing:Object.fromEntries(['list','request','preview','issue','revoke'].map(kind=>[kind,args=>{window.calls.push({kind,args});return new Promise(resolve=>window.pending.push({kind,args,resolve}));}])),
      cloud:{request:async args=>args.path==='/api/org/cloud/works/42'?{ok:true,data:{data:{id:42,project_id:'p-personal',org_id:9,user_id:7,can_edit:true,status:'published',meeting_id:null,published_revision:{id:81,number:2},current_revision:{id:99,number:3}}}}:{ok:false,error:{message:'fixture 拒绝'}},},
      engine:{onEvent:()=>()=>{},start:async x=>{window.hermes.push(x);return {ok:false,error:'fixture'};},cancel:async()=>({ok:true})},
      projects:{onRunEvent:()=>()=>{},list:async()=>items,get:async({id})=>({meta:items.find(x=>x.id===id),messages:[],files:[]}),setCloud:async({id,...patch})=>Object.assign(items.find(x=>x.id===id),patch),saveMessages:async x=>{window.writes.push(x);return {ok:true};},write:async x=>{window.writes.push(x);return {ok:true};}}};
  });
  await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
  const open=page.getByRole('button',{name:'公开分享',exact:true}),drawer=page.getByTestId('public-share-drawer');
  const wait=kind=>page.waitForFunction(kind=>window.pending.some(x=>x.kind===kind),kind);
  const resolve=async(kind,data)=>{await wait(kind);return page.evaluate(({kind,data})=>{const i=window.pending.findIndex(x=>x.kind===kind),r=window.pending.splice(i,1)[0];r.resolve(data);return r.args;},{kind,data});};
  await open.waitFor();await open.click();await drawer.waitFor();await resolve('list',list());
  const title=drawer.getByLabel('匿名展示标题'),desc=drawer.getByLabel('公开说明'),submit=drawer.getByRole('button',{name:'提交机构审核',exact:true});
  assert.equal(await title.inputValue(),'');assert.equal(await desc.inputValue(),'');assert.equal(await submit.isDisabled(),true);
  await drawer.getByText(/社区已发布版本 r2/).waitFor();assert.equal(await drawer.getByText(/社区已发布版本 r3/).count(),0);
  await title.fill(share.title);await desc.fill(share.description);
  await drawer.getByLabel('选择作品截图').setInputFiles({name:'private-real-name.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg onload=alert(1)></svg>')});
  await drawer.getByRole('alert').waitFor();assert.equal(await drawer.getByTestId('public-share-image-preview').count(),0);
  await drawer.getByLabel('选择作品截图').setInputFiles({name:'private-real-name.png',mimeType:'image/png',buffer:pngWithPrivateMetadata()});
  await drawer.getByTestId('public-share-image-preview').waitFor();assert.equal(await submit.isDisabled(),true);
  const form=drawer.getByTestId('public-share-form');for(const check of await form.getByRole('checkbox').all())await check.check();
  assert.equal(await submit.isEnabled(),true);await desc.fill('编辑后需要再次确认');assert.equal(await submit.isDisabled(),true);
  await desc.fill(share.description);for(const check of await form.getByRole('checkbox').all())await check.check();
  assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.kind==='request').length),0);
  await submit.click();await wait('request');const args=await page.evaluate(()=>window.pending.find(x=>x.kind==='request').args);
  assert.equal(args.projectId,'p-personal');assert.equal(args.expectedEpoch,4);assert.equal(args.input.revision_id,81);assert.equal(args.input.title,share.title);
  assert.equal(Object.hasOwn(args.input,'work_id'),false);assert.equal(Object.hasOwn(args.input,'path'),false);assert.equal(Object.hasOwn(args.input,'files'),false);
  assert.ok(args.input.image_data_uri.startsWith('data:image/png;base64,'));const bytes=Buffer.from(args.input.image_data_uri.split(',')[1],'base64');
  assert.equal(bytes.includes(Buffer.from('PrivateName')),false);assert.equal(bytes.includes(Buffer.from('EXIF FIXTURE')),false);assert.equal(bytes.includes(Buffer.from('tEXt')),false);
  const imageHash=createHash('sha256').update(bytes).digest('hex'),pending={...share,image_hash:imageHash};await resolve('request',{ok:true,data:{share:pending}});
  await drawer.getByText('等待机构审核',{exact:true}).waitFor();assert.equal(await drawer.getByRole('button',{name:'生成限时链接'}).count(),0);
  await drawer.getByRole('button',{name:'刷新分享状态'}).click();const approved={...pending,status:'approved',revision:2,can_issue:true};await resolve('list',list([approved]));
  await drawer.getByRole('button',{name:'查看分享详情'}).click();await wait('preview');
  const issue=drawer.getByRole('button',{name:'生成限时链接',exact:true});await issue.waitFor();assert.equal(await issue.isDisabled(),true);
  await resolve('preview',{ok:true,data:{image_data_uri:args.input.image_data_uri,image_hash:imageHash}});
  await drawer.getByTestId('public-share-reviewed-image').waitFor();await drawer.getByLabel('链接有效天数').fill('7');await drawer.getByLabel('确认生成限期链接').check();await issue.click();
  const issued={...approved,revision:3,link_state:'active',expires_at:'2099-12-30T12:00:00Z'};
  const issueArgs=await resolve('issue',{ok:true,data:{share:issued,public_url:link}});assert.equal(issueArgs.input.expected_snapshot_hash,approved.snapshot_hash);assert.equal(issueArgs.input.expected_image_hash,imageHash);assert.equal(issueArgs.input.rotate_existing,false);
  const raw=drawer.getByTestId('public-share-link');await raw.waitFor();assert.equal(await raw.getByRole('link').count(),0);assert.equal(await page.evaluate(()=>window.clipboard),'');await drawer.getByRole('button',{name:'复制分享链接'}).click();await wait('list');assert.equal(await page.evaluate(()=>window.clipboard),'');await resolve('list',list([issued]));await page.waitForFunction(link=>window.clipboard===link,link);
  await drawer.getByRole('button',{name:'关闭公开分享'}).click();await drawer.waitFor({state:'detached'});
  await open.click();await resolve('list',list([issued]));assert.equal(await raw.count(),0);
  await drawer.getByRole('button',{name:'查看分享详情'}).click();await resolve('preview',{ok:true,data:{image_data_uri:args.input.image_data_uri,image_hash:imageHash}});
  const rotate=drawer.getByRole('button',{name:'轮换限时链接',exact:true});await drawer.getByLabel('确认生成限期链接').check();await rotate.click();
  const rotated={...issued,revision:4};const rotatedArgs=await resolve('issue',{ok:true,data:{share:rotated,public_url:'https://fixture.invalid/share/'+'x'.repeat(43)}});assert.equal(rotatedArgs.input.rotate_existing,true);await raw.waitFor();
  // Concurrent rotation by another owner session invalidates the raw result;
  // the desktop must not copy a stale token.
  await drawer.getByRole('button',{name:'复制分享链接'}).click();const externallyRotated={...rotated,revision:5};await resolve('list',list([externallyRotated]));await raw.waitFor({state:'detached'});assert.equal(await page.evaluate(()=>window.clipboard),link);
  await drawer.getByRole('button',{name:'撤销分享',exact:true}).click();assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.kind==='revoke').length),0);await drawer.getByRole('button',{name:'确认撤销分享'}).click();
  await resolve('revoke',{ok:true,data:{share:{...externallyRotated,status:'revoked',link_state:'unavailable',can_issue:false,can_revoke:false}}});await drawer.getByText('已撤销',{exact:true}).waitFor();assert.equal(await raw.count(),0);
  // Old async data cannot open a new drawer or expose a previous project's link.
  await drawer.getByRole('button',{name:'刷新分享状态'}).click();await wait('list');await page.evaluate(()=>window.openFixtureProject('p-other'));await drawer.waitFor({state:'detached'});await resolve('list',list([issued]));await page.waitForFunction(()=>document.querySelector('.km-doc-name')?.textContent==='另一个作品');assert.equal(await raw.count(),0);assert.equal(await open.count(),0);
  await page.evaluate(()=>window.openFixtureProject('p-personal'));await open.waitFor();await page.evaluate(()=>window.setShareCapability(false));await open.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.executed),undefined);assert.equal(await page.evaluate(()=>window.hermes.length),0);assert.equal(await page.evaluate(()=>window.writes.length),0);assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);
 }finally{await browser.close();}
});
