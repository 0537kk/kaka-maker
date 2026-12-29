import {syntheticGrant} from './fixtures/student-grant.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import zlib from 'node:zlib';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
function crc32(b){let crc=0xffffffff;for(const v of b){crc^=v;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function chunk(type,data){const kind=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([kind,data])));return Buffer.concat([len,kind,data,crc]);}
function png(metadata=false){const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;return 'data:image/png;base64,'+Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),...(metadata?[chunk('tEXt',Buffer.from('PrivateName\0EXIF FIXTURE'))]:[]),chunk('IDAT',zlib.deflateSync(Buffer.from([0,0,100,200,255]))),chunk('IEND',Buffer.alloc(0))]).toString('base64');}
const user={id:7,org_id:9};
const personal={id:'p-ours',cloudWorkId:42};
const work={id:42,project_id:'p-ours',org_id:9,user_id:7,status:'published',can_edit:true,meeting_id:null,published_revision:{id:81,number:2},current_revision:{id:99,number:3}};
test('分享必须是当前本人本机项目绑定的云端作品，确认锁定已发布而不是新草稿版本',()=>{
 const {assertOwnedWork,assertPublishedRevision}=require('./public-share-policy.cjs');
 const result=assertOwnedWork(work,personal,user);
 assert.deepEqual(assertPublishedRevision(result,81),{id:81,number:2});
 for(const other of [{...work,project_id:'p-other'},{...work,user_id:8},{...work,org_id:10},{...work,id:43},{...work,can_edit:false},{...work,meeting_id:33}])assert.throws(()=>assertOwnedWork(other,personal,user));
 assert.throws(()=>assertPublishedRevision(work,99));
 assert.throws(()=>assertPublishedRevision({...work,status:'taken_down'},81));
 assert.throws(()=>assertPublishedRevision({...work,status:'draft'},81));
});
test('公开截图仅允许用户所见的无元数据 PNG；URL、文件路径、元数据和尾随字节均拒绝',()=>{
 const {validateShareScreenshot}=require('./public-share-policy.cjs');
 assert.equal(validateShareScreenshot(png()),png());
 for(const bad of [png(true),'https://evil.invalid/logo.png','/Users/private.png','data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,AAAA',png()+'AAAA'])assert.throws(()=>validateShareScreenshot(bad));
});
const ROOT='/api/org/public-shares';
const submitted={revision_id:81,title:'匿名作品展示',description:'只展示我的创意',confirm_public_content:true,confirm_guardian_permission:true,confirm_image_rights:true,confirm_copyright:true};
const hash='a'.repeat(64),imageHash='b'.repeat(64),rawPath='/share/'+'t'.repeat(43);
const dto={id:17,owner_id:7,org_id:9,work_id:42,revision_id:81,revision_number:2,snapshot_hash:hash,title:submitted.title,description:submitted.description,has_image:false,image_hash:null,status:'pending',revision:1,requested_at:'2026-12-29T12:00:00Z',reviewed_at:null,review_reason:null,revoked_at:null,revocation_reason:null,expires_at:null,link_state:'not_issued',can_issue:false,can_review:false,can_revoke:true,confirmations:{}};
const approved={...dto,status:'approved',revision:2,reviewed_at:'2026-12-29T12:01:00Z',can_issue:true};
const issued={...approved,revision:3,link_state:'active',expires_at:'2026-12-30T12:01:00Z'};
const issueInput={days:7,revision:2,confirm_public_share:true,expected_snapshot_hash:hash,expected_image_hash:null,rotate_existing:false};
test('申请必须四项明确声明、人工匿名标题和精确版本；生成只接受当前服务器相对路径和已批准快照',()=>{
 const {prepareShareRequest,normalizeShareDto,prepareShareIssue,safePublicShareUrl}=require('./public-share-policy.cjs');
 assert.deepEqual(prepareShareRequest(submitted,work),{...submitted,work_id:42});
 assert.equal(prepareShareRequest({...submitted,image_data_uri:png(),confirm_image_from_work:true},work).image_data_uri,png());
 for(const bad of [{...submitted,confirm_public_content:false},{...submitted,confirm_guardian_permission:false},{...submitted,confirm_image_rights:false},{...submitted,confirm_copyright:false},{...submitted,title:' '},{...submitted,title:'a'.repeat(81)},{...submitted,description:'d'.repeat(401)},{...submitted,revision_id:99},{...submitted,image_data_uri:png()},{...submitted,work_id:8},{...submitted,image_data_uri:'https://evil.invalid',confirm_image_from_work:true}])assert.throws(()=>prepareShareRequest(bad,work));
 const fixed=normalizeShareDto({...approved,public_path:rawPath,token:'SECRET',user_name:'PRIVATE'},42,17,user);
 assert.throws(()=>normalizeShareDto({...approved,owner_id:8},42,17,user));assert.throws(()=>normalizeShareDto({...approved,org_id:99},42,17,user));
 for(const key of ['public_path','token','user_name','owner_id','org_id'])assert.equal(Object.hasOwn(fixed,key),false);
 assert.deepEqual(prepareShareIssue(issueInput,fixed,work),{days:7,revision:2,confirm_public_share:true,rotate_existing:false});
 for(const [input,share,w] of [[{...issueInput,confirm_public_share:false},fixed,work],[{...issueInput,days:31},fixed,work],[{...issueInput,revision:1},fixed,work],[{...issueInput,expected_snapshot_hash:imageHash},fixed,work],[issueInput,dto,work],[issueInput,{...fixed,link_state:'active'},work],[issueInput,{...fixed,has_image:true,image_hash:imageHash},work],[issueInput,fixed,{...work,published_revision:{id:99,number:3}}]])assert.throws(()=>prepareShareIssue(input,share,w));
 assert.equal(safePublicShareUrl('https://api.fixture.invalid',rawPath),'https://api.fixture.invalid'+rawPath);
 for(const bad of ['https://evil.invalid/share/'+'t'.repeat(43),'//evil.invalid/share/'+'t'.repeat(43),rawPath+'?token=x','/share/../evil',rawPath+'/preview.png','/share/%2F'+ 'x'.repeat(40)])assert.throws(()=>safePublicShareUrl('https://api.fixture.invalid',bad));
});
test('真实主进程公开分享IPC：本人+项目+epoch、严格版本/审核/PNG/hash、无token列表、相对路径、撤销下架、短时会话及竞态', async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-share-gate-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const crypto=require('node:crypto'),bytes=Buffer.from(png().split(',')[1],'base64'),digest=crypto.createHash('sha256').update(bytes).digest('hex');
 let deniedScopes=[];
 let userId=7,cap=true,projectId='',ownerId=7,workStatus='published',publishId=81,share={...dto},previewBytes=bytes,publicPath=rawPath,defer=null,shareCount=0,issueCount=0,revokeCount=0;
 const requests=[],handlers=new Map(),user=()=>({id:userId,org_id:9,role:'student',status:'active',capabilities:['meeting.read','work.read','work.manage',...(cap?['class.read','public_share.manage']:[])]});
 class Runtime {constructor(o){this.o=o;this.active=null;}async start(){}async shutdown(){}status(){return {state:'ready',ready:true};}}
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>{throw Error('禁止自动打开');},openExternal:async()=>{throw Error('禁止自动打开');}}};
 const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{
   const u=new URL(url),p=u.pathname;assert.equal(u.origin,'https://fixture.invalid');requests.push({p,method:opts.method,b:opts.body?JSON.parse(opts.body):null,redirect:opts.redirect});
   const b=opts.body?JSON.parse(opts.body):null;
   if(p==='/api/auth/login')return Response.json({token:'fixture-token-only-123456789'});
   if(p==='/api/org/student-protection/me')return Response.json({data:syntheticGrant(deniedScopes)});
   if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
   if(p==='/api/auth/logout')return Response.json({ok:true});
   if(p==='/api/org/cloud/works/42'){if(defer){const d=defer;defer=null;d.enter();await d.ready;}return Response.json({data:{...work,project_id:projectId,user_id:ownerId,status:workStatus,published_revision:workStatus==='published'?{id:publishId,number:publishId===81?2:3}:null}});}
   if(p===ROOT&&opts.method==='GET'){assert.equal(u.searchParams.get('work_id'),'42');return Response.json({data:[{...share,public_path:rawPath,raw_token:'PRIVATE',user_name:'MUST_HIDE'}],total:1,page:1,page_size:20});}
   if(p===ROOT&&opts.method==='POST'){shareCount++;assert.equal(b.work_id,42);assert.equal(b.revision_id,81);assert.equal(opts.redirect,'error');share={...dto,has_image:!!b.image_data_uri,image_hash:b.image_data_uri?digest:null};return Response.json({data:share},{status:201});}
   if(p===ROOT+'/17'&&opts.method==='GET')return Response.json({data:{...share,raw_token:'MUST_HIDE'}});
   if(p===ROOT+'/17/preview.png'){assert.equal(opts.redirect,'error');return new Response(previewBytes,{headers:{'Content-Type':'image/png'}});}
   if(p===ROOT+'/17/issue'){issueCount++;assert.equal(opts.redirect,'error');assert.equal(b.confirm_public_share,true);assert.equal(Object.hasOwn(b,'expected_snapshot_hash'),false);share={...share,...issued,has_image:share.has_image,image_hash:share.image_hash};return Response.json({data:{...share,public_path:publicPath,raw_token:'SECRET'}});}
   if(p===ROOT+'/17/revoke'){revokeCount++;share={...share,status:'revoked',link_state:'unavailable',can_issue:false,can_revoke:false};return Response.json({data:share});}
   return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const login=await call('auth:login',{account:'A',password:'x'}),expectedEpoch=login.session_epoch;
 const meta=(await call('projects:create',{title:'私有本机名'})).meta;projectId=meta.id;
 await call('projects:setCloud',{id:projectId,cloudWorkId:42,cloudStatus:'published',cloudPublishedRevision:2});
 const env={projectId,expectedEpoch},request=(over={})=>call('sharing:request',{...env,input:submitted,...over});
 const list=await call('sharing:list',env);assert.equal(list.ok,true);assert.equal(list.data.work.published_revision.id,81);assert.equal(list.data.shares.length,1);assert.equal(list.data.shares[0].public_path,undefined);assert.equal(list.data.shares[0].raw_token,undefined);assert.equal(list.data.shares[0].user_name,undefined);
 for(const over of [{expectedEpoch:undefined},{projectId:'p-absent'},{input:{...submitted,confirm_guardian_permission:false}},{input:{...submitted,revision_id:99}}])assert.equal((await request(over)).ok,false);assert.equal(shareCount,0);
 assert.equal((await call('cloud:request',{method:'POST',path:ROOT,body:submitted})).ok,false);assert.equal(shareCount,0);
 ownerId=8;assert.equal((await request()).ok,false);ownerId=7;workStatus='draft';assert.equal((await request()).ok,false);workStatus='published';publishId=99;assert.equal((await request()).ok,false);publishId=81;assert.equal(shareCount,0);
 deniedScopes=['public_share'];assert.equal((await request()).error.code,'student_consent_required');assert.equal(shareCount,0);assert.equal((await call('sharing:list',env)).ok,true);deniedScopes=[];
 assert.equal((await request({input:{...submitted,image_data_uri:png(),confirm_image_from_work:true}})).ok,true);assert.equal(shareCount,1);
 const issue=(input=issueInput)=>call('sharing:issue',{...env,shareId:17,input});
 assert.equal((await issue()).ok,false);assert.equal(issueCount,0);
 share={...approved,has_image:true,image_hash:digest};
 const preview=await call('sharing:preview',{...env,shareId:17,expectedImageHash:digest});assert.equal(preview.ok,true);assert.equal(preview.data.image_data_uri,png());
 previewBytes=Buffer.from('not-the-image');assert.equal((await call('sharing:preview',{...env,shareId:17,expectedImageHash:digest})).ok,false);previewBytes=bytes;
 const confirmed={...issueInput,expected_image_hash:digest};
 assert.equal((await issue()).ok,false);assert.equal(issueCount,0);
 deniedScopes=['public_share'];assert.equal((await issue(confirmed)).error.code,'student_consent_required');assert.equal(issueCount,0);deniedScopes=[];
 const ok=await issue(confirmed);assert.equal(ok.ok,true);assert.equal(ok.data.public_url,'https://fixture.invalid'+rawPath);assert.equal(ok.data.share.raw_token,undefined);assert.equal(issueCount,1);
 assert.equal((await call('sharing:list',env)).data.shares[0].public_path,undefined);
 const rotation={...confirmed,revision:3,rotate_existing:true};publicPath='https://evil.invalid/share/'+'x'.repeat(43);assert.equal((await issue(rotation)).ok,false);assert.equal(issueCount,2);
 workStatus='taken_down';assert.equal((await issue(rotation)).ok,false);
 assert.equal((await call('sharing:list',env)).ok,true);assert.equal((await call('sharing:revoke',{...env,shareId:17,input:{confirmed:false}})).ok,false);
 deniedScopes=['public_share'];assert.equal((await call('sharing:revoke',{...env,shareId:17,input:{confirmed:true}})).ok,true);deniedScopes=[];assert.equal(revokeCount,1);
 workStatus='published';let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);defer={enter,ready};const pending=request();await entered;
 await call('auth:logout');userId=8;const next=await call('auth:login',{account:'B',password:'x'});release();assert.equal((await pending).ok,false);assert.equal(shareCount,1);assert.equal((await request()).ok,false);
 cap=false;await call('auth:logout');const handoff=await call('auth:login',{account:'fixture-handoff',password:'x'});const handoffProject=await call('projects:create',{title:'课堂交接作品'});const before=requests.length;
 assert.equal((await call('sharing:list',{projectId:handoffProject.meta.id,expectedEpoch:handoff.session_epoch})).ok,false);assert.equal(requests.length,before);
});
