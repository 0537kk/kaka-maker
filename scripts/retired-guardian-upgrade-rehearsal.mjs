#!/usr/bin/env node
// Use an explicit, isolated checkout of the previous schema-31 code. Actual
// old API creates disposable records; current code migrates only a verified
// copy. Never point this at an installed database or production environment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
const previous=process.argv[2];
if(!previous||process.argv.length!==3)throw Error('Supply an isolated schema-31 source checkout directory');
const old=fs.realpathSync(previous),repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
assert.notEqual(old,repo);
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'kaka-retired-upgrade-'))),src=path.join(root,'source'),copy=path.join(root,'copy');
const file=path.join(src,'source.sqlite'),copyFile=path.join(copy,'copy.sqlite');
const rng=()=>crypto.randomBytes(36).toString('hex'),sha=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
for(const k of Object.keys(process.env))if(k.startsWith('KAKA_'))delete process.env[k];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:src,KAKA_DB:file,KAKA_JWT_SECRET:rng(),KAKA_AI_ENC_KEY:rng(),KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:rng(),KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'disabled'});
const originalFetch=globalThis.fetch;globalThis.fetch=()=>{throw Error('All external requests blocked during this synthetic upgrade rehearsal')};
const imported=(home,name)=>import(pathToFileURL(path.join(home,'cloud-api/src',name+'.js')).href);
let app=null,db=null;
try{
 const oldDb=await imported(old,'db');assert.equal(oldDb.CURRENT_SCHEMA_VERSION,31);
 const oldAuth=await imported(old,'auth'),oldApp=await imported(old,'app');db=oldDb.openDb(file);
 const org=oldDb.insertRow(db,'orgs',{name:'Synthetic before retirement',code:'RETIRED-SYNTHETIC',balance_points:123});
 const u=(role,phone)=>oldDb.insertRow(db,'users',{org_id:role==='platform_admin'?null:org,role,name:'Synthetic '+role,phone,status:'active',password_hash:'fixture-never-login'});
 const admin=u('org_admin','13888880001'),student=u('student','13888880002'),platform=u('platform_admin','13888880003');
 const bearer=(id)=>'Bearer '+oldAuth.signToken(oldDb.row(db,'SELECT * FROM users WHERE id=?',[id]));
 const adminToken=bearer(admin),studentToken=bearer(student);
 app=await oldApp.buildApp({db,cloudDir:path.join(src,'cloud'),logger:false});
 async function request(method,url,authorization,payload,status=200){
  const r=await app.inject({method,url,headers:authorization?{authorization}:{},...(payload===undefined?{}:{payload})});
  assert.equal(r.statusCode,status,method+' '+url);return r.json().data??r.json();
 }
 const link=await request('POST','/api/org/guardian-links',adminToken,{student_id:student,relationship:'parent',scope:'learning_summary',consent_verified:true},201);
 const account=await request('POST','/api/guardian/claim',null,{invite_code:link.invite_code,password:'Synthetic-'+rng(),confirm_scope:true},201);
 const oldToken='Guardian '+account.session_token;
 await request('GET','/api/guardian/summary',oldToken);
 await request('POST','/api/org/guardian-links',adminToken,{student_id:student,relationship:'guardian',scope:'learning_summary',consent_verified:true},201);
 await request('PUT','/api/org/guardian-notices/settings',adminToken,{internal_enabled:true,confirm:true});
 await request('PUT','/api/guardian/notices/preferences',oldToken,{internal_enabled:true,confirm:true});
 await request('POST','/api/org/guardian-notices',adminToken,{link_id:link.id,request_id:'synthetic-'+rng(),confirm:true},201);
 const p=await request('PUT','/api/org/guardian-academic-permissions/'+link.id,adminToken,{enabled:true,revision:0,confirm:true,guardian_permission_verified:true});
 assert.equal((await request('PUT','/api/guardian/academic-permission',oldToken,{enabled:true,revision:p.revision,confirm:true})).available,true);
 await request('POST','/api/org/student-protection/'+student+'/consent',adminToken,{scope:'external_ai',granted:true,confirm:true,institution_authorization_confirmed:true});
 oldDb.insertRow(db,'mp_visitors',{openid:'synthetic-only',nickname:'Synthetic visitor'});
 const persisted=await request('GET','/api/org/student-protection/me',studentToken);
 assert.equal(persisted.scopes.external_ai.granted,true);
 assert.equal(oldDb.row(db,'PRAGMA user_version').user_version,31);
 await app.close();app=null;db.close();db=null;
 fs.mkdirSync(copy);const original=sha(file);fs.copyFileSync(file,copyFile);
 assert.equal(sha(copyFile),original);
 const currentDb=await imported(repo,'db'),currentApp=await imported(repo,'app'),currentAuth=await imported(repo,'auth');
 assert.equal(currentDb.CURRENT_SCHEMA_VERSION,33);
 db=currentDb.openDb(copyFile);assert.equal(currentDb.row(db,'PRAGMA user_version').user_version,33);
 assert.equal(sha(file),original);
 const one=(sql)=>currentDb.row(db,sql).n;
 assert.equal(one("SELECT COUNT(*) n FROM guardian_links WHERE status='revoked' AND invite_digest IS NULL"),2);
 assert.equal(one('SELECT COUNT(*) n FROM guardian_sessions WHERE revoked_ms IS NOT NULL'),1);
 assert.equal(one("SELECT COUNT(*) n FROM guardian_notices WHERE status='cancelled'"),1);
 assert.equal(one('SELECT COUNT(*) n FROM guardian_academic_permissions WHERE org_authorized=0 AND guardian_authorized=0'),1);
 assert.equal(one('SELECT COUNT(*) n FROM guardian_accounts'),1);
 assert.equal(one('SELECT COUNT(*) n FROM mp_visitors'),1);
 assert.equal(currentDb.row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,123);
 assert.equal(currentDb.row(db,'PRAGMA quick_check').quick_check,'ok');
 app=await currentApp.buildApp({db,cloudDir:path.join(copy,'cloud'),logger:false});
 for(const url of ['/guardian','/api/guardian/summary','/api/org/guardian-links','/admin/guardian-links','/org/mp-notify','/admin/mp-visitors','/admin/wechat-mini'])await request('GET',url,oldToken,undefined,404);
 await request('GET','/api/auth/me',oldToken,undefined,401);
 const currentStudent='Bearer '+currentAuth.signToken(currentDb.row(db,'SELECT * FROM users WHERE id=?',[student]));
 const currentPlatform='Bearer '+currentAuth.signToken(currentDb.row(db,'SELECT * FROM users WHERE id=?',[platform]));
 assert.equal((await request('GET','/api/org/student-protection/me',currentStudent)).scopes.external_ai.granted,true);
 const channels=await request('GET','/api/admin/commercial/channels/status',currentPlatform);
 assert.deepEqual(Object.keys(channels).sort(),['external_verification','payment','sms']);
 console.log(JSON.stringify({ok:true,legacy_schema:31,current_schema:currentDb.CURRENT_SCHEMA_VERSION,actual_old_api_fixture:true,source_unchanged:true,old_token_denied:true,permissions_preserved:true,real_external_requests:0}));
}finally{globalThis.fetch=originalFetch;try{await app?.close();}finally{db?.close();fs.rmSync(root,{recursive:true,force:true});}}
