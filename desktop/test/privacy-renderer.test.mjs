import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url),chrome=process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';let chromium;try{({chromium}=require(path.join(root,'../admin-web/node_modules/playwright-core')));}catch{}
import {safeJsonExport,safeCsvExport,privacyAccess} from '../src/privacy-requests.mjs';
import policy from '../electron/privacy-policy.cjs';
const at='2026-01-01T00:00:00.000Z',normal={epoch:7,user:{id:5,role:'student',status:'active',org_id:9},org:{id:9,status:'active'},capabilities:['class.read','privacy.read_own','privacy.request']};
const row={id:12,kind:'export',status:'completed',revision:2,requested_at:at,updated_at:at,targets:{expired_media:false,work_ids:[]},results:{media:null,works:[]},can_download:true,can_withdraw:false};
const pending={id:13,kind:'delete',status:'pending',revision:1,requested_at:at,updated_at:at,targets:{expired_media:true,work_ids:[44]},results:{media:null,works:[]},can_download:false,can_withdraw:true};
const doc={schema_version:1,generated_at:at,account:{id:5,name:'Synthetic',role:'student',status:'active',account_expires_at:null,created_at:at},attendance:{classroom_joins:[],confirmed_attendance:[]},assignments:[],authorizations:['external_ai','media_upload','public_share'].map(scope=>({scope,granted:false,status:'not_granted',verified_at:null,expires_at:null,revoked_at:null})),usage:{calls:0,points:0},safety_requests:[],privacy_requests:[]};
async function script(){return(await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import StudentPrivacy from './src/pages/StudentPrivacy.jsx';createRoot(document.getElementById('root')).render(React.createElement(StudentPrivacy,{session:window.fixtureSession}));`,sourcefile:'privacy-fixture.jsx',resolveDir:root,loader:'jsx'},bundle:true,write:false,format:'iife',platform:'browser',outfile:'fixture.js',define:{'process.env.NODE_ENV':'"production"'}})).outputFiles.find(x=>x.path.endsWith('.js')).text;}
test('desktop fixed main policy rejects handoff, arbitrary subject, admin decision, unscoped epoch and forged file links',()=>{
 const can=k=>normal.capabilities.includes(k),base={role:'student',can,epoch:7,expectedEpoch:7,method:'GET',apiPath:policy.ROOT};
 assert.equal(policy.prepare(base).path,policy.ROOT);
 for(const v of [{role:'teacher'},{can:k=>k!=='class.read'},{expectedEpoch:8},{apiPath:policy.ROOT+'?student_id=9'},{apiPath:policy.ROOT+'/12/export?format=html'},{apiPath:policy.ROOT+'/12/process',method:'POST',body:{revision:1,confirm:true}},{projectId:'unknown'}])assert.throws(()=>policy.prepare({...base,...v}));
 assert.equal(privacyAccess(normal),true);assert.equal(privacyAccess({...normal,capabilities:['meeting.read','privacy.read_own','privacy.request']}),false);
 assert.ok(safeJsonExport(doc,5));assert.equal(safeJsonExport(doc,6),null);assert.equal(safeJsonExport({...doc,guardian_token:'unsafe'},5),null);
 const header='"section","record_id","status","created_at","updated_at","metric","value"\r\n';
 assert.ok(safeCsvExport(header+'"account","5","active","","","name","Synthetic"\r\n'));
 assert.equal(safeCsvExport(header+'"account","5","active","","","name","=1+1"\r\n'),null);
});
test('学生隐私真实DOM：明确选择本人草稿和终态媒体，保留禁选历史，不自动下载，明确本人JSON下载',{skip:!chromium||!fs.existsSync(chrome)},async()=>{
 const browser=await chromium.launch({headless:true,executablePath:chrome,args:['--no-sandbox']});try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({body:'<div id="root"></div>',contentType:'text/html'}):r.abort());await page.goto('http://localhost/fixture');
 await page.evaluate(({normal,row,pending,doc})=>{window.fixtureSession=normal;window.calls=[];window.kaka={cloud:{request:async args=>{window.calls.push(args);const p=args.path;if(p==='/api/org/privacy-candidates')return {ok:true,data:{data:[{work_id:44,title:'My own draft',eligible:true,retained_reason:null},{work_id:45,title:'Historical homework',eligible:false,retained_reason:'assignment_history'}],total:2,truncated:false}};
 if(p.endsWith('/export?format=json'))return {ok:true,data:doc};
 if(p.endsWith('/12'))return {ok:true,data:{data:row}};
 if(args.method==='POST')return {ok:true,data:{data:pending}};
 return {ok:true,data:{data:[row],total:1,page:1,page_size:20}};}}};
 },{normal,row,pending,doc});
 await page.addScriptTag({content:await script()});await page.getByTestId('privacy-status-12').waitFor();assert.equal((await page.evaluate(()=>window.calls)).some(c=>c.path.includes('/export?')),false);
 await page.getByTestId('privacy-kind-delete').check();await page.getByTestId('privacy-work-44').waitFor();assert.equal(await page.getByTestId('privacy-work-45').isDisabled(),true);
 await page.getByTestId('privacy-expired-media').check();await page.getByTestId('privacy-work-44').check();assert.equal(await page.getByTestId('privacy-request-submit').isDisabled(),true);
 await page.getByTestId('privacy-request-confirm').check();await page.getByTestId('privacy-request-submit').click();await page.getByText('机构已收到你的请求；未自动删除或导出数据。',{exact:true}).waitFor();
 const call=(await page.evaluate(()=>window.calls)).find(c=>c.method==='POST');assert.deepEqual(call.body.targets,{expired_media:true,work_ids:[44]});assert.equal(call.expectedEpoch,7);
 await page.getByTestId('privacy-detail-12').click();const downloaded=page.waitForEvent('download');await page.getByTestId('privacy-download-json-12').click();const dl=await downloaded;assert.equal(dl.suggestedFilename(),'student-privacy.json');const content=JSON.parse(fs.readFileSync(await dl.path(),'utf8'));assert.equal(content.account.id,normal.user.id);assert.deepEqual(content,doc);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
