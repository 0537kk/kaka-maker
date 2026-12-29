#!/usr/bin/env node
// Actual guardian and institution browsers against isolated synthetic student
// records. No actual invitations/messages, phone numbers, or WeChat requests.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{chromium}=require('../admin-web/node_modules/playwright-core');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-guardian-ui-'));
Object.assign(process.env,{NODE_ENV:'test',KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'test.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
let app,db,browser;
try{
 const {openDb,insertRow,row}=await import('../cloud-api/src/db.js'),{hashPassword,signToken}=await import('../cloud-api/src/auth.js'),{buildApp}=await import('../cloud-api/src/app.js');
 db=openDb(process.env.KAKA_DB);
 const org=insertRow(db,'orgs',{name:'Synthetic guardian school',code:'GUAR-UI'}),foreign=insertRow(db,'orgs',{name:'Other synthetic school',code:'GUAR-OTHER'});
 const account=(phone,name,role,org_id)=>{const id=insertRow(db,'users',{name,phone,role,org_id,status:'active',password_hash:hashPassword(crypto.randomBytes(16).toString('hex'))});return {id,token:signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))};};
 const manager=account('13999840501','Synthetic manager','org_admin',org),student=account('13999840502','Synthetic Student A','student',org),same=account('13999840503','Synthetic Student B','student',org),teacher=account('13999840504','Synthetic teacher','teacher',org),other=account('13999840505','Other synthetic manager','org_admin',foreign),platform=account('13999840506','Synthetic platform','platform_admin',null);
 const c=insertRow(db,'classes',{name:'Synthetic class',org_id:org,teacher_id:teacher.id,status:'active'});for(const u of [student,same])insertRow(db,'class_members',{class_id:c,user_id:u.id});
 const at=new Date().toISOString();const series=insertRow(db,'course_series',{org_id:org,source:'school',title:'Synthetic course',status:'published'}),lesson=insertRow(db,'lessons',{series_id:series,title:'Synthetic lesson',status:'published'});
 for(const [i,users] of [[1,[student,same]],[2,[same]],[3,[same]]]){const m=insertRow(db,'meetings',{org_id:org,class_id:c,lesson_id:lesson,opened_by:teacher.id,title:'Private room '+i,state:'ended',started_at:at,ended_at:at});for(const u of users)insertRow(db,'meeting_members',{meeting_id:m,user_id:u.id,joined_at:at});}
 const a=insertRow(db,'assignments',{org_id:org,class_id:c,created_by:teacher.id,title:'PRIVATE ASSIGNMENT TITLE',instructions:'PRIVATE STUDENT INSTRUCTION',status:'published',published_at:at});insertRow(db,'assignment_recipients',{assignment_id:a,org_id:org,student_id:student.id,assigned_at:at});insertRow(db,'assignment_recipients',{assignment_id:a,org_id:org,student_id:same.id,assigned_at:at});
 app=await buildApp({db,cloudDir:path.join(dir,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 const call=async(method,url,authorization,payload,expected=200)=>{const r=await app.inject({method,url,payload,headers:authorization?{authorization}:{}});assert.equal(r.statusCode,expected,r.body);return r.json();};
 const adminAuth='Bearer '+manager.token;assert.equal((await call('GET','/api/guardian/status')).data.available,true);
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const errs=[];
 async function page(route,u=null){const c=await browser.newContext({viewport:{width:1440,height:1000}});await c.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());const p=await c.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errs.push(e.message));if(u)await p.addInitScript(t=>localStorage.setItem('kaka_admin_token',t),u.token);await p.goto(base+route);return p;}
 const institution=await page('/org/guardian-links',manager);
 await institution.getByTestId('guardian-student-id').selectOption(String(student.id));await institution.getByTestId('guardian-create').click();
 await institution.getByTestId('guardian-relationship').selectOption('parent');await institution.getByTestId('guardian-consent').check();
 const [inviteRes]=await Promise.all([institution.waitForResponse(r=>r.url().endsWith('/api/org/guardian-links')&&r.request().method()==='POST'),institution.getByRole('button',{name:'确认生成一次性关联码',exact:true}).click()]);
 assert.equal(inviteRes.status(),201);const invite=(await inviteRes.json()).data;assert.match(invite.invite_code,/^[A-Za-z0-9_-]{43}$/);
 assert.ok((await institution.getByTestId('guardian-code-once').textContent()).includes(invite.invite_code));
 await institution.getByRole('button',{name:'关闭并清除关联码',exact:true}).click();
 assert.equal(await institution.getByTestId('guardian-code-once').count(),0);
 const list=await call('GET','/api/org/guardian-links?student_id='+student.id,adminAuth);assert.equal(list.data.length,1);assert.ok(!JSON.stringify(list).includes(invite.invite_code));
 const otherList=await app.inject({method:'GET',url:'/api/org/guardian-links?student_id='+student.id,headers:{authorization:'Bearer '+other.token}});assert.ok([403,404].includes(otherList.statusCode)||otherList.statusCode===200&&otherList.json().data.length===0);
 await call('GET','/api/org/guardian-links','Bearer '+teacher.token,undefined,403);
 console.log('PASS institution verified consent and received one-time invitation; no code in normal list or other tenant');
 const parent=await page('/guardian'),password='Synthetic-'+crypto.randomBytes(12).toString('hex');
 await parent.getByTestId('guardian-claim-tab').click();await parent.getByTestId('guardian-claim-code').fill(invite.invite_code);await parent.getByTestId('guardian-claim-password').fill(password);await parent.getByTestId('guardian-claim-password-confirm').fill(password);await parent.getByTestId('guardian-scope-confirm').check();
 const [claimRes]=await Promise.all([parent.waitForResponse(r=>r.url().endsWith('/api/guardian/claim')&&r.request().method()==='POST'),parent.getByRole('button',{name:'确认认领并查看学习摘要',exact:true}).click()]);
 assert.equal(claimRes.status(),201);const claimed=(await claimRes.json()).data;assert.match(claimed.login_id,/^[a-f0-9]{24}$/);assert.match(claimed.session_token,/^[A-Za-z0-9_-]{43}$/);
 await parent.getByTestId('guardian-summary').waitFor();assert.ok((await parent.getByTestId('guardian-login-id-once').textContent()).includes(claimed.login_id));
 const guardianAuth='Guardian '+claimed.session_token,summary=(await call('GET','/api/guardian/summary',guardianAuth)).data;
 assert.equal(summary.student_name,'Synthetic Student A');assert.equal(summary.attendance.attended_count,1);assert.equal(summary.assignments.received_count,1);assert.equal(summary.assignments.not_submitted_count,1);
 assert.ok(!JSON.stringify(summary).includes('PRIVATE STUDENT INSTRUCTION'));assert.ok(!JSON.stringify(summary).includes('Synthetic Student B'));
 const browserStorage=await parent.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage},href:location.href}));assert.ok(!browserStorage.includes(claimed.session_token)&&!browserStorage.includes(password)&&!browserStorage.includes(invite.invite_code));
 await call('POST','/api/guardian/claim',null,{invite_code:invite.invite_code,password,confirm_scope:true},401);
 const denied=await app.inject({method:'GET',url:'/api/org/home',headers:{authorization:'Bearer '+claimed.session_token}});assert.ok([401,403].includes(denied.statusCode));
 await call('GET','/api/guardian/summary','Bearer '+manager.token,undefined,401);
 console.log('PASS guardian claimed once, separate token sees only own aggregate, cannot access four-role APIs or store credentials');
 await parent.getByTestId('guardian-logout').click();await parent.getByTestId('guardian-login-id').waitFor();await call('GET','/api/guardian/summary',guardianAuth,undefined,401);
 await parent.getByTestId('guardian-login-id').fill(claimed.login_id);await parent.getByTestId('guardian-login-password').fill(password);
 const [loginRes]=await Promise.all([parent.waitForResponse(r=>r.url().endsWith('/api/guardian/login')&&r.request().method()==='POST'),parent.getByRole('button',{name:'登录家长摘要',exact:true}).click()]);
 assert.equal(loginRes.status(),200);const login=(await loginRes.json()).data;assert.notEqual(login.session_token,claimed.session_token);await parent.getByTestId('guardian-summary').waitFor();
 await institution.reload();await institution.getByTestId('guardian-student-id').selectOption(String(student.id));await institution.getByTestId('guardian-revoke-'+invite.id).click();await institution.getByRole('checkbox',{name:'确认撤销该家长查看授权',exact:true}).check();
 const [revoked]=await Promise.all([institution.waitForResponse(r=>r.url().endsWith('/api/org/guardian-links/'+invite.id+'/revoke')&&r.request().method()==='POST'),institution.getByRole('button',{name:'确认撤销授权',exact:true}).click()]);assert.equal(revoked.status(),200);
 await call('GET','/api/guardian/summary','Guardian '+login.session_token,undefined,401);
 await parent.getByTestId('guardian-refresh-summary').click();await parent.getByTestId('guardian-login-id').waitFor();assert.equal(await parent.getByTestId('guardian-summary').count(),0);
 const platformPage=await page('/admin/guardian-links',platform);await platformPage.getByTestId('guardian-admin-summary').getByRole('row').filter({hasText:'#'+org}).waitFor();const aggregate=await call('GET','/api/admin/guardian-links/summary','Bearer '+platform.token);assert.equal(aggregate.data.find(x=>x.org_id===org).revoked_count,1);assert.ok(!JSON.stringify(aggregate).includes('Synthetic Student A'));
 assert.deepEqual(errs,[]);console.log('PASS logout and institutional revocation invalidate parent sessions; platform sees only anonymous organization counters (3/3)');
}finally{await browser?.close();await app?.close();db?.close();fs.rmSync(dir,{recursive:true,force:true});}
