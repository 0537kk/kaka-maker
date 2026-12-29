#!/usr/bin/env node
// Scoped frontend RBAC smoke test. Build both renderers first:
// npm run build:admin && npm run build:desktop && node scripts/rbac-ui-smoke.mjs
// Runs Fastify on a fresh loopback port and an ephemeral SQLite database. No live APIs,
// existing project data, model providers, Electron userData or native engine are used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(root,'admin-web/node_modules/playwright-core'));
const chrome=process.env.KAKA_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const adminIndex=path.join(root,'admin-web/dist/index.html');
const desktopDist=path.join(root,'desktop/dist');
assert.ok(fs.existsSync(adminIndex),'Build admin-web first');
assert.ok(fs.existsSync(path.join(desktopDist,'index.html')),'Build desktop renderer first');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-rbac-ui-'));
process.env.NODE_ENV='test';
process.env.KAKA_DATA_DIR=dir;
process.env.KAKA_DB=path.join(dir,'smoke.sqlite');
process.env.KAKA_RUNTIME_DIR=path.join(dir,'no-runtime');
process.env.KAKA_JWT_SECRET=crypto.randomBytes(32).toString('hex');
process.env.KAKA_TOKEN_TTL='3600';
let app,db,browser;
const passed=[],failed=[];
const secret=crypto.randomBytes(18).toString('base64url');
async function check(name,fn) {
  try { await fn();passed.push(name);console.log('PASS '+name); }
  catch(e) { failed.push({name,error:String(e.message||e).slice(0,500)});console.error('FAIL '+name+': '+String(e.message||e).slice(0,500)); }
}

try {
  const {openDb,insertRow,row}=await import('../cloud-api/src/db.js');
  const {hashPassword,signToken}=await import('../cloud-api/src/auth.js');
  const {buildApp}=await import('../cloud-api/src/app.js');
  db=openDb(process.env.KAKA_DB);
  const orgA=insertRow(db,'orgs',{name:'RBAC TEST A',code:'RBAC-A'});
  const orgB=insertRow(db,'orgs',{name:'RBAC TEST B',code:'RBAC-B'});
  let i=0;
  const addUser=(role,org_id)=>{
    const phone='1399999'+String(++i).padStart(4,'0');
    const id=insertRow(db,'users',{phone,name:'Test '+role+' '+i,password_hash:hashPassword(secret),role,org_id,status:'active'});
    return {phone,id,role,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};
  };
  const users={platform_admin:addUser('platform_admin',null),org_admin:addUser('org_admin',orgA),teacher:addUser('teacher',orgA),student:addUser('student',orgA)};
  const other=addUser('org_admin',orgB);
  const teacherClass=insertRow(db,'classes',{org_id:orgA,name:'RBAC 教师班',teacher_id:users.teacher.id});
  insertRow(db,'class_members',{class_id:teacherClass,user_id:users.student.id});
  const school=insertRow(db,'course_series',{org_id:orgA,source:'school',title:'RBAC 校本课程',status:'published'});
  const off=insertRow(db,'course_series',{source:'official',title:'RBAC 官方课程',status:'published'});
  insertRow(db,'lessons',{series_id:school,title:'RBAC 校本课时'});
  insertRow(db,'lessons',{series_id:off,title:'RBAC 官方课时'});
  insertRow(db,'hackathon_settings',{org_id:orgA,season:'RBAC TEST SEASON',student_entry_enabled:1,status:'active'});
  const work=insertRow(db,'works',{org_id:orgA,user_id:users.student.id,class_id:teacherClass,project_id:'rbac-browser',title:'RBAC TEST WORK',status:'published'});
  const rev=insertRow(db,'work_revisions',{work_id:work,number:1,manifest_json:'[]',storage_dir:'test-only',size_bytes:0});
  db.prepare('UPDATE works SET current_revision_id=?,published_revision_id=? WHERE id=?').run(rev,rev,work);
  // Two tenants prove audit scope; markers are synthetic and contain no credentials.
  const markerA='rbac.smoke.local',markerB='rbac.smoke.foreign';
  for(const [org,actor,action,target_id] of [[orgA,users.org_admin,markerA,42421],[orgB,other,markerB,42422]]) {
    insertRow(db,'permission_audit_logs',{org_id:org,user_id:actor.id,actor_role:'org_admin',action,target_type:'smoke',target_id,result:'success',detail_json:'{}'});
  }
  app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
  // Serve only this build's local renderer assets on the same ephemeral origin.
  // The browser injects an inert preload bridge; cloud methods still use the real RBAC API.
  app.get('/__rbac_desktop/*',async(req,reply)=>{
    const rel=req.params['*'] || 'index.html';
    const abs=path.resolve(desktopDist,rel);
    if(!abs.startsWith(desktopDist+path.sep)||!fs.existsSync(abs)||!fs.statSync(abs).isFile())return reply.code(404).send('');
    const type={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'}[path.extname(abs)];
    return reply.type(type||'application/octet-stream').send(fs.createReadStream(abs));
  });
  const base=await app.listen({host:'127.0.0.1',port:0});
  async function api(user,method,url,payload) {
    return app.inject({method,url,payload,headers:{authorization:'Bearer '+user.token}});
  }
  await check('真实 RBAC API：四角色登录、审计与租户权限',async()=>{
    for(const u of Object.values(users)) {
      const me=await api(u,'GET','/api/auth/me');
      assert.equal(me.statusCode,200);
      assert.equal(me.json().user.role,u.role);
      assert.ok(Array.isArray(me.json().capabilities));
    }
    const platform=await api(users.platform_admin,'GET','/api/admin/permission-audit-logs');
    assert.equal(platform.statusCode,200);assert.ok(platform.json().data.some(x=>x.action===markerA));assert.ok(platform.json().data.some(x=>x.action===markerB));
    const org=await api(users.org_admin,'GET','/api/org/permission-audit-logs?org_id='+orgB);
    assert.equal(org.statusCode,200);assert.ok(org.json().data.some(x=>x.action===markerA));assert.ok(org.json().data.every(x=>x.org_id===orgA));
    for(const role of ['teacher','student'])for(const scope of ['org','admin'])assert.equal((await api(users[role],'GET','/api/'+scope+'/permission-audit-logs')).statusCode,403);
    assert.equal((await api(users.org_admin,'GET','/api/admin/permission-audit-logs')).statusCode,403);
    assert.equal((await api(users.platform_admin,'GET','/api/org/permission-audit-logs')).statusCode,403);
    assert.equal((await api(users.teacher,'POST','/api/org/accounts',{phone:'13999999999',name:'denied',role:'student',password:secret})).statusCode,403);
  });
  browser=await chromium.launch({executablePath:chrome,headless:true,args:['--no-sandbox']});
  async function openContext() {
    const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await ctx.route('**/*',r=>{
      const u=r.request().url();
      return u.startsWith(base+'/') || u.startsWith('data:') || u.startsWith('blob:') ? r.continue() : r.abort('blockedbyclient');
    });
    return ctx;
  }
  async function pageWithErrors(ctx) {
    const p=await ctx.newPage();const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    return {p,errors};
  }
  function assertNoErrors(errors) {assert.deepEqual(errors,[],'unexpected browser renderer errors');}
  async function login(p,u) {
    await p.goto(base+'/login',{waitUntil:'domcontentloaded'});
    await p.locator('input[autocomplete="username"]').fill(u.phone);
    await p.locator('input[autocomplete="current-password"]').fill(secret);
    await p.locator('button[type="submit"]').click();
  }
  const nav=(p,url)=>p.locator('.nav a[href="'+url+'"]');
  async function goto(p,url) {await p.goto(base+url,{waitUntil:'domcontentloaded'});}
  async function visible(locator) {await locator.waitFor({state:'visible',timeout:8000});}
  async function absent(locator) {assert.equal(await locator.count(),0);}
  async function assertDenied(p,url,testId) {
    const protectedCalls=[];
    const listener=req=>{const pathname=new URL(req.url()).pathname;if(pathname.startsWith('/api/admin/')||pathname.startsWith('/api/org/'))protectedCalls.push(pathname);};
    p.on('request',listener);
    try {
      await goto(p,url);
      await visible(p.getByTestId(testId));
      await p.waitForTimeout(100);
      assert.deepEqual(protectedCalls,[],'denied page must not request protected content');
      await absent(p.getByRole('button',{name:/新增账号|删除班级|提交审核|新建校本课程/}));
    } finally {p.off('request',listener);}
  }
  for(const [role,home] of [['platform_admin','/admin'],['org_admin','/org']]) {
    await check('管理后台 '+role+' 导航、审计、跨区拒绝',async()=>{
      const ctx=await openContext();
      try {
        const {p,errors}=await pageWithErrors(ctx);
        await login(p,users[role]);
        const auditUrl=home+'/permission-audit-logs';
        await visible(nav(p,auditUrl));
        await absent(nav(p,role==='platform_admin'?'/org/accounts':'/admin/users'));
        await nav(p,auditUrl).click();
        await visible(p.getByTestId('permission-audit-page'));
        await visible(p.getByText(markerA,{exact:true}).first());
        if(role==='platform_admin')await visible(p.getByText(markerB,{exact:true}).first());
        else await absent(p.getByText(markerB,{exact:true}));
        await assertDenied(p,role==='platform_admin'?'/org/accounts':'/admin/users','permission-denied');
        assertNoErrors(errors);
      } finally {await ctx.close();}
    });
  }
  for(const role of ['teacher','student']) {
    await check('管理后台 '+role+' 只进入桌面端提示且无管理操作',async()=>{
      const ctx=await openContext();
      try {
        const {p,errors}=await pageWithErrors(ctx);
        await login(p,users[role]);
        await visible(p.getByTestId('desktop-only'));
        const refreshed=await p.reload({waitUntil:'domcontentloaded'});assert.equal(refreshed.status(),200);
        await visible(p.getByTestId('desktop-only'));
        await absent(p.locator('.nav a'));
        await assertDenied(p,'/org/permission-audit-logs','desktop-only');
        await assertDenied(p,'/admin/permission-audit-logs','desktop-only');
        assertNoErrors(errors);
      } finally {await ctx.close();}
    });
  }
  await check('管理后台模拟缩减能力：账户入口隐藏，课程只读但可访问',async()=>{
    const ctx=await openContext();
    try {
      await ctx.route(base+'/api/auth/me',async r=>{
        const upstream=await r.fetch();
        const payload=await upstream.json();
        const keep=c=>!['account.manage','course.manage'].includes(c);
        payload.capabilities=(payload.capabilities||[]).filter(keep);
        payload.user.capabilities=(payload.user.capabilities||[]).filter(keep);
        await r.fulfill({response:upstream,json:payload});
      });
      const {p,errors}=await pageWithErrors(ctx);
      await login(p,users.org_admin);
      await visible(nav(p,'/org/courses'));
      await absent(nav(p,'/org/accounts'));
      await visible(p.locator('.quick-grid'));
      await absent(p.locator('.quick-grid').getByText('账号管理',{exact:true}));
      await goto(p,'/org/courses');
      await visible(p.getByText('RBAC 官方课程',{exact:true}).first());
      await absent(p.getByRole('button',{name:'新建校本课程'}));
      await goto(p,'/org/courses/'+school);
      await visible(p.getByText('RBAC 校本课程',{exact:true}).first());
      await absent(p.getByRole('button',{name:/删除课程|编辑内容|复制到本校|提交.*审核|发布课程/}));
      await assertDenied(p,'/org/accounts','permission-denied');
      assertNoErrors(errors);
    } finally {await ctx.close();}
  });

  await check('管理后台资源403保留登录态，实际账号撤销后401退回登录',async()=>{
    const ctx=await openContext();
    try {
      const {p,errors}=await pageWithErrors(ctx);
      await login(p,other);
      await visible(nav(p,'/org/courses'));
      await ctx.route(new RegExp('/api/org/courses[?]'),async r=>{await r.fulfill({status:403,contentType:'application/json',body:JSON.stringify({error:{code:'forbidden',message:'测试：无权访问该资源'}})});});
      await nav(p,'/org/courses').click();
      await visible(p.getByRole('heading',{name:'课程中心',exact:true}));
      await visible(nav(p,'/org/courses'));
      assert.ok(await p.evaluate(()=>localStorage.getItem('kaka_admin_token')?.length>0));
      await ctx.unroute(new RegExp('/api/org/courses[?]'));
      db.prepare('UPDATE users SET token_version=token_version+1 WHERE id=?').run(other.id);
      await goto(p,'/org');
      await visible(p.locator('input[autocomplete="username"]'));
      assert.equal(await p.evaluate(()=>localStorage.getItem('kaka_admin_token')),null);
      assertNoErrors(errors);
    } finally {await ctx.close();}
  });

  // Mock only the preload bridge and project fixture. Navigation, role capabilities and
  // the hackathon read endpoints exercise the actual bundled renderer and live test API.
  async function desktopPage(ctx,user,remove=[]) {
    const {p,errors}=await pageWithErrors(ctx);
    await p.addInitScript(({token,base,remove})=>{
      const request=async(method,uri,body)=>{
        const res=await fetch(base+uri,{method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
        const data=await res.json();return {ok:res.ok,status:res.status,data,error:data.error};
      };
      const me=async()=>{
        const r=await request('GET','/api/auth/me');
        const d=r.data;
        if(!r.ok)return {ok:false,status:r.status,error:r.error};
        const capabilities=d.capabilities.filter(x=>!remove.includes(x));
        return {ok:true,user:{...d.user,capabilities},org:d.org,capabilities};
      };
      const ready={state:'ready',ready:true,version:'test',model:'kaka-local',models:[],mode:'demo'};
      const meta={id:'rbac-local-project',title:'Synthetic local project',cloudStatus:'local'};
      const noChange=()=>()=>{};
      window.kaka={
        app:{info:async()=>({version:'test',engine:ready,engineOnline:true,apiBase:base,paths:{projects:'synthetic'}}),openProjectsDir:async()=>{},updateInfo:async()=>({has_update:false})},
        auth:{me,logout:async()=>({ok:true}),onChange:noChange,onSessionChange:noChange,onInvalidated:noChange},
        cloud:{request:({method='GET',path,body})=>request(method,path,body)},
        engine:{status:async()=>ready,onEvent:noChange,cancel:async()=>({ok:true})},
        projects:{list:async()=>[meta],create:async()=>meta,get:async()=>({meta,messages:[],files:[]}),onRunEvent:noChange,files:async()=>[],read:async()=>({content:''})},
      };
    },{token:user.token,base,remove});
    await goto(p,'/__rbac_desktop/index.html');
    return {p,errors};
  }
  for(const role of Object.keys(users)) {
    await check('桌面 renderer '+role+' 能力与投稿入口',async()=>{
      const ctx=await openContext();
      try {
        const {p,errors}=await desktopPage(ctx,users[role]);
        if(role==='platform_admin') {
          await visible(p.getByText(/请使用平台管理后台/).first());
          await absent(p.locator('.km-workspace'));
        } else {
          await visible(p.locator('.km-sidenav'));
          await visible(p.locator('.km-workspace'));
          await visible(p.locator('.km-sidenav').getByRole('button',{name:'课程中心'}));
          await visible(p.locator('.km-sidenav').getByRole('button',{name:'作品社区'}));
          await p.locator('.km-sidenav').getByRole('button',{name:'黑客松'}).click();
          await visible(p.getByText('RBAC TEST SEASON',{exact:true}));
          if(role==='student') await visible(p.getByRole('button',{name:'提交参赛'}));
          else await absent(p.getByRole('button',{name:'提交参赛'}));
        }
        assertNoErrors(errors);
      } finally {await ctx.close();}
    });
  }
  await check('桌面 renderer 缩减课程、投稿、AI能力后隐藏入口',async()=>{
    const ctx=await openContext();
    try {
      const {p,errors}=await desktopPage(ctx,users.student,['course.read','hackathon.submit','ai.use']);
      await visible(p.locator('.km-sidenav'));
      await visible(p.locator('.km-workspace'));
      await visible(p.locator('.km-doc-name').filter({hasText:'Synthetic local project'}));
      await visible(p.locator('.km-permission-note'));
      await absent(p.locator('.km-composer-wrap'));
      await absent(p.getByRole('button',{name:'发送',exact:true}));
      await absent(p.locator('.km-sidenav').getByRole('button',{name:'课程中心'}));
      const hack=p.locator('.km-sidenav').getByRole('button',{name:'黑客松'});
      // A read-only hackathon view may remain visible; posting must never be possible.
      if(await hack.count()) {await hack.click();await visible(p.getByText('RBAC TEST SEASON',{exact:true}));}
      await absent(p.getByRole('button',{name:'提交参赛'}));
      assertNoErrors(errors);
    } finally {await ctx.close();}
  });
  await check('桌面 renderer 服务器撤销账号后刷新身份回登录并清空工坊',async()=>{
    const ctx=await openContext();
    try {
      const {p,errors}=await desktopPage(ctx,users.teacher);
      await visible(p.locator('.km-workspace'));
      db.prepare('UPDATE users SET token_version=token_version+1 WHERE id=?').run(users.teacher.id);
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await visible(p.locator('#login-account'));
      await absent(p.locator('.km-workspace'));
      await absent(p.locator('.km-sidenav'));
      assertNoErrors(errors);
    } finally {await ctx.close();}
  });
} finally {
  try { await browser?.close(); } finally {
    try { await app?.close(); } finally { try {db?.close();} finally {fs.rmSync(dir,{recursive:true,force:true});} }
  }
}
console.log(JSON.stringify({total:passed.length+failed.length,passed:passed.length,failed},null,2));
if(failed.length)process.exitCode=1;
