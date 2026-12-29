import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
const chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chromium;try{({chromium}=require('playwright-core'));}catch{}
function crc(b){let c=0xffffffff;for(const v of b){c^=v;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function chunk(type,data){const kind=Buffer.from(type),n=Buffer.alloc(4),checksum=Buffer.alloc(4);n.writeUInt32BE(data.length);checksum.writeUInt32BE(crc(Buffer.concat([kind,data])));return Buffer.concat([n,kind,data,checksum]);}
const header=Buffer.alloc(13);header.writeUInt32BE(1);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(Buffer.from([0,0,100,200,255]))),chunk('IEND',Buffer.alloc(0))]);
const manager={id:2,role:'org_admin',status:'active',org_id:7,org:{id:7,status:'active'},capabilities:['public_share.review']};
const platform={id:1,role:'platform_admin',status:'active',org_id:null,capabilities:['public_share.supervise']};
const request={id:8,org_id:7,owner_id:22,owner_role:'student',work_id:11,revision_id:16,revision_number:2,snapshot_hash:'a'.repeat(64),title:'匿名创作',description:'<script>window.executed = true</script>',has_image:true,image_hash:crypto.createHash('sha256').update(png).digest('hex'),status:'pending',revision:1,requested_at:'2026-12-29T12:00:00Z',link_state:'not_issued',can_review:true,can_revoke:false,confirmations:{public_content:true,guardian_permission:true,image_rights:true,copyright:true,image_from_work:true},token:'UNSAFE_TOKEN_MUST_NOT_RENDER',raw_public_path:'https://unsafe.invalid/raw',content:'RAW_SOURCE_MUST_NOT_RENDER'};
const labels=['已查看精确版本及全部拟公开内容','已核验适用的监护人合法授权','已核验肖像、版权及公开传播权','已检查并移除个人隐私及敏感信息'];
test('real review DOM checks exact pinned version, safe static PNG, explicit human statements, 409 refresh, platform supervision and revoke',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import PublicShareReview from './src/pages/PublicShareReview.jsx';const root=createRoot(document.getElementById('root'));window.renderAs=(user,scope)=>root.render(React.createElement(PublicShareReview,{user,scope,orgs:[{id:7,name:'测试机构'}]}));window.renderAs(window.fixture,'org');`,sourcefile:'shares-fixture.jsx',resolveDir:root,loader:'jsx'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}});
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.abort());await page.setContent('<div id="root"></div>');
  await page.evaluate(fixture=>{window.fixture=fixture;window.pending=[];window.fetch=(url,opts)=>new Promise(resolve=>window.pending.push({url,method:opts.method,body:opts.body?JSON.parse(opts.body):null,resolve}));},manager);
  await page.addScriptTag({content:bundle.outputFiles.find(x=>x.path.endsWith('.js')).text});
  const pending=async p=>page.waitForFunction(p=>window.pending.some(r=>r.url.startsWith(p)),p);
  const respond=async(p,data,status=200)=>page.evaluate(({p,data,status})=>{const i=window.pending.findIndex(r=>r.url.startsWith(p));window.pending.splice(i,1)[0].resolve(new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}}));},{p,data,status});
  const image=async p=>page.evaluate(({p,b64})=>{const i=window.pending.findIndex(r=>r.url===p);window.pending.splice(i,1)[0].resolve(new Response(Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),{status:200,headers:{'content-type':'image/png'}}));},{p,b64:png.toString('base64')});
  const org=page.getByTestId('org-public-shares'),list='/api/org/public-shares?',detail='/api/org/public-shares/8',review=detail+'/review',preview=detail+'/preview.png';
  await org.waitFor();await pending(list);await respond(list,{data:[request,{...request,id:90,org_id:99,title:'他机构申请'}],total:1,page:1,page_size:20});
  await org.getByLabel('审核分享 匿名创作').click();await pending(detail);await respond(detail,{data:request});
  const modal=page.getByTestId('public-share-review');await modal.getByTestId('public-share-version').getByText(request.snapshot_hash,{exact:true}).waitFor();await pending(preview);
  const approve=modal.getByRole('button',{name:'批准公开分享',exact:true});
  assert.equal(await approve.isDisabled(),true);await image(preview);
  const img=modal.getByTestId('public-share-png');await img.waitFor();assert.match(await img.getAttribute('src'),/^data:image\/png;base64,/);
  await modal.getByText(request.description,{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.executed),undefined);
  assert.doesNotMatch(await org.innerText(),/UNSAFE_TOKEN|RAW_SOURCE|unsafe\.invalid|他机构申请/);assert.equal(await modal.locator('a,iframe,script,video').count(),0);
  for(const label of labels.slice(0,3))await modal.getByLabel(label,{exact:true}).check();assert.equal(await approve.isDisabled(),true);await modal.getByLabel(labels[3],{exact:true}).check();
  await approve.click();await pending(review);assert.deepEqual(await page.evaluate(p=>window.pending.find(r=>r.url===p).body,review),{revision:1,status:'approved',confirm_public_safe:true});
  await respond(review,{error:{code:'stale_revision',message:'已变化'}},409);
  await pending(detail);await pending(list);const fresh={...request,revision:2};await respond(detail,{data:fresh});await respond(list,{data:[fresh],total:1,page:1,page_size:20});await pending(preview);await image(preview);
  for(const label of labels)assert.equal(await modal.getByLabel(label,{exact:true}).isChecked(),false);
  for(const label of labels)await modal.getByLabel(label,{exact:true}).check();await approve.click();await pending(review);
  const approved={...fresh,status:'approved',revision:3,reviewed_at:'2026-12-29T12:10:00Z',can_review:false,can_revoke:true,link_state:'not_issued'};
  await respond(review,{data:approved});await pending(list);await respond(list,{data:[approved],total:1,page:1,page_size:20});
  await org.getByText('尚未签发链接',{exact:true}).first().waitFor();assert.doesNotMatch(await org.innerText(),/UNSAFE_TOKEN/);
  await page.evaluate(platform=>window.renderAs(platform,'admin'),platform);const admin=page.getByTestId('admin-public-shares'),al='/api/admin/public-shares?',ad='/api/admin/public-shares/8';
  await pending(al);await respond(al,{data:[{...approved,can_review:true}],total:1,page:1,page_size:20});
  await admin.getByLabel('查看分享 匿名创作').click();await pending(ad);await respond(ad,{data:{...approved,can_review:true}});await pending(ad+'/preview.png');await image(ad+'/preview.png');
  await modal.getByRole('button',{name:'撤销分享',exact:true}).waitFor();assert.equal(await modal.getByRole('button',{name:'批准公开分享',exact:true}).count(),0);assert.equal(await modal.getByRole('button',{name:'驳回申请',exact:true}).count(),0);
  await modal.getByRole('button',{name:'撤销分享',exact:true}).click();const confirm=modal.getByRole('button',{name:'确认撤销',exact:true});assert.equal(await confirm.isDisabled(),true);
  await modal.getByLabel('撤销理由').fill('撤回公开授权');await confirm.click();await pending(ad+'/revoke');
  const body=await page.evaluate(p=>window.pending.find(r=>r.url===p).body,ad+'/revoke');assert.deepEqual(body,{reason:'撤回公开授权'});
  await respond(ad+'/revoke',{data:{...approved,status:'revoked',link_state:'unavailable',revocation_reason:'撤回公开授权',can_revoke:false}});await pending(al);await respond(al,{data:[{...approved,status:'revoked',link_state:'unavailable',can_revoke:false}],total:1});
  await admin.locator('.badge').filter({hasText:'已撤销'}).waitFor();await page.evaluate(manager=>window.renderAs({...manager,role:'student'},'org'),manager);
  await page.getByText('当前账号没有公开分享审核权限',{exact:true}).waitFor();assert.equal(await org.count(),0);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
