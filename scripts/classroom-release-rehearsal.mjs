#!/usr/bin/env node
// End-to-end release rehearsal: isolated synthetic SQLite and work snapshots,
// actual Fastify API, actual backup CLI, loopback-only mock AI supplier.
// Never reads a deployed data directory, credentials, or live student data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'kaka-classroom-release-')));
const source=path.join(root,'source'),archive=path.join(root,'backup'),restored=path.join(root,'restored');
const sourceDb=path.join(source,'kaka.sqlite'),restoredDb=path.join(restored,'kaka.sqlite');
const sourceCloud=path.join(source,'cloud'),restoredCloud=path.join(restored,'cloud');
const cli=path.join(repo,'cloud-api','scripts','backup.mjs');
const random=()=>crypto.randomBytes(32).toString('hex');
for(const key of Object.keys(process.env))if(key.startsWith('KAKA_')||/^(?:https?|all|no)_proxy$/i.test(key))delete process.env[key];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:source,KAKA_DB:sourceDb,KAKA_JWT_SECRET:random(),KAKA_AI_ENC_KEY:random(),KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:random(),KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'disabled',KAKA_TRUST_PROXY:'false',NO_PROXY:'127.0.0.1,localhost'});
const originalFetch=globalThis.fetch,requests=[];
let app=null,db=null,upstream=null,providerURL=null,unexpectedOutgoing=0;
globalThis.fetch=async(url,options)=>{
 if(!providerURL||String(url)!==providerURL){unexpectedOutgoing++;throw Error('Rehearsal blocks every non-mock outgoing request');}
 return originalFetch(url,options);
};
const completed=[];
const W='/api/org/cloud/works',M='/api/org/meetings',A='/api/org/assignments',G='/api/guardian',L='/api/org/guardian-links',S='/api/org/public-shares';
const git=spawnSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8',timeout:5000});
const gitSha=String(git.stdout||'').trim();
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function report(name){completed.push(name);console.log('PASS '+name);}
function backupCommand(action,...args){
 const r=spawnSync(process.execPath,[cli,action,...args],{cwd:repo,env:process.env,encoding:'utf8',timeout:90000,maxBuffer:1024*1024});
 if(r.error||r.status!==0)throw Error('Backup CLI '+action+' did not finish (status '+String(r.status)+'). '+String(r.stderr||r.error?.message||'').slice(0,260));
 let parsed;try{parsed=JSON.parse(r.stdout);}catch{throw Error('Backup CLI '+action+' did not return a JSON summary');}
 assert.ok(parsed&&typeof parsed==='object'&&parsed.ok===true,'CLI must affirm the completed backup operation');return parsed;
}
function pngChunk(type,b){const tag=Buffer.from(type),n=Buffer.alloc(4),tail=Buffer.alloc(4);n.writeUInt32BE(b.length);let crc=0xffffffff;for(const x of Buffer.concat([tag,b])){crc^=x;for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}tail.writeUInt32BE((crc^0xffffffff)>>>0);return Buffer.concat([n,tag,b,tail]);}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;
const image=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),pngChunk('IHDR',ihdr),pngChunk('IDAT',zlib.deflateSync(Buffer.from([0,40,120,230,255]))),pngChunk('IEND',Buffer.alloc(0))]);
const imageUri='data:image/png;base64,'+image.toString('base64');
const safePrompt={model:'kaka-chat',messages:[{role:'user',content:'Explain the area of a square in simple terms.'}],max_tokens:64,stream:false};
const PRIVATE={baseline:'BASELINE_PRIVATE_SOURCE_FIXTURE',work:'CLASSROOM_STUDENT_PRIVATE_TITLE',source:'CLASSROOM_PRIVATE_SOURCE_FIXTURE',draft:'CLASSROOM_PRIVATE_DRAFT_FIXTURE',instructions:'ASSIGNMENT_PRIVATE_INSTRUCTIONS_FIXTURE',feedback:'TEACHER_PRIVATE_FEEDBACK_FIXTURE',note:'STUDENT_PRIVATE_NOTE_FIXTURE',class:'CLASSROOM_PRIVATE_NAME_FIXTURE',other:'OTHER_STUDENT_PRIVATE_NAME_FIXTURE'};
const cleanLabel=url=>url.startsWith('/share/')?'/share/<redacted>':url.split('?')[0];
async function raw(method,url,auth,payload){
 const r=await app.inject({method,url,headers:auth?{authorization:auth}:{},...(payload===undefined?{}:{payload})});
 return r;
}
async function call(method,url,auth,payload,expected=200,code){
 const r=await raw(method,url,auth,payload);
 const states=Array.isArray(expected)?expected:[expected];
 let data;try{data=r.json();}catch{data=null;}
 if(!states.includes(r.statusCode))throw Error(method+' '+cleanLabel(url)+' expected '+states.join('/')+', got '+r.statusCode+' ('+String(data?.error?.code||'')+')');
 if(code)assert.equal(data?.error?.code,code,method+' '+cleanLabel(url)+' refusal code');
 return data;
}
const bear=token=>'Bearer '+token,guardian=token=>'Guardian '+token;
const login=async a=>bear((await call('POST','/api/auth/login',null,{account:a.phone,password:a.password})).token);
const count=(sql,args=[])=>Number(db.prepare(sql).get(...args).n);
const noPrivate=(json,values=[])=>{
 const plain=typeof json==='string'?json:JSON.stringify(json);
 for(const marker of [...Object.values(PRIVATE),...values])assert.ok(!plain.includes(marker),'Private fixture field leaked');
};
const collectKeys=(v,s=new Set())=>{if(v&&typeof v==='object')for(const [k,x] of Object.entries(v)){s.add(k);collectKeys(x,s);}return s;};
const checkNoPrivateKeys=(json,keys)=>{const seen=collectKeys(json);for(const k of keys)assert.ok(!seen.has(k),'Unexpected private key: '+k);};
const schema=d=>Number(d.prepare('PRAGMA user_version').get().user_version);
const quick=d=>assert.equal(d.prepare('PRAGMA quick_check').get().quick_check,'ok');
async function closeApp(){if(app){await app.close();app=null;}if(db){db.close();db=null;}}
async function makeWork(auth,project_id,title,content,extra={}){
 const work=(await call('POST',W,auth,{project_id,title,kind:'web',...extra},201)).data;
 const revision=(await call('POST',W+'/'+work.id+'/revisions',auth,{files:[{path:'index.html',content}]},201)).revision;
 return {work,revision};
}
function readFileFromPacket(packet){const items=packet?.files;assert.ok(Array.isArray(items));const file=items.find(x=>x.path==='index.html');assert.ok(file);assert.equal(file.encoding,'base64');return Buffer.from(file.content,'base64').toString('utf8');}
try{
 assert.match(gitSha,/^[a-f0-9]{40,64}$/);
 fs.mkdirSync(sourceCloud,{recursive:true,mode:0o700});
 const {openDb,insertRow,row,rows}=await import('../cloud-api/src/db.js');
 const {hashPassword}=await import('../cloud-api/src/auth.js');
 const {buildApp,VERSION}=await import('../cloud-api/src/app.js');
 const {saveProviderConfig,calculatePoints}=await import('../cloud-api/src/ai-provider.js');
 db=openDb(sourceDb);
 const sourceSchema=schema(db);assert.ok(sourceSchema>0);quick(db);
 const org=insertRow(db,'orgs',{name:'Synthetic rehearsal school',code:'REHEARSAL_A',balance_points:1000});
 const foreignOrg=insertRow(db,'orgs',{name:'Synthetic separate school',code:'REHEARSAL_B',balance_points:500});
 let serial=0;
 const makeAccount=(role,org_id,name)=>{
  const n=++serial,phone='1399985'+String(n).padStart(4,'0'),password='Rehearsal-'+random();
  const id=insertRow(db,'users',{name,phone,role,org_id,status:'active',password_hash:hashPassword(password)});
  return {id,phone,password,role,org_id,name};
 };
 const manager=makeAccount('org_admin',org,'Synthetic manager'),teacher=makeAccount('teacher',org,'Synthetic teacher');
 const student=makeAccount('student',org,'Synthetic learner'),peer=makeAccount('student',org,PRIVATE.other),outsider=makeAccount('student',org,'Synthetic outside class');
 const foreign=makeAccount('student',foreignOrg,'Synthetic separate learner'),foreignManager=makeAccount('org_admin',foreignOrg,'Synthetic separate manager');
 const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher.id,name:PRIVATE.class,status:'active'});
 for(const u of [student,peer])insertRow(db,'class_members',{class_id:cls,user_id:u.id});
 const course=insertRow(db,'course_series',{title:'Synthetic published course',source:'official',status:'published'});
 const lesson=insertRow(db,'lessons',{series_id:course,title:'Synthetic published lesson',status:'published',minutes:45});
 app=await buildApp({db,cloudDir:sourceCloud,logger:false});
 const initialStudent=await login(student);
 const baseline=await makeWork(initialStudent,'fixture-baseline','Synthetic local private work','<main>'+PRIVATE.baseline+'</main>');
 assert.equal(readFileFromPacket((await call('GET',W+'/'+baseline.work.id+'/revisions/'+baseline.revision.id+'/files',initialStudent)).data),'<main>'+PRIVATE.baseline+'</main>');
 fs.mkdirSync(path.join(sourceCloud,'fixture-empty-dir'));
 // Synthetic local key proves that ordinary backups do not accidentally
 // include the optional secret. The actual encryption key for this rehearsal
 // is independently randomized in this process environment.
 fs.writeFileSync(path.join(source,'.ai-secret.key'),random(),{mode:0o600,flag:'wx'});
 await closeApp();
 report('01 synthetic users, course and original API snapshot persisted; source stopped');
 const oldSourceHash=digest(fs.readFileSync(sourceDb));
 backupCommand('create','--data-dir',source,'--out',archive,'--confirm-service-stopped');
 backupCommand('verify','--backup',archive);
 const manifest=JSON.parse(fs.readFileSync(path.join(archive,'manifest.json'),'utf8'));
 assert.equal(manifest.db_user_version,sourceSchema);assert.equal(manifest.local_key?.present,true);assert.equal(manifest.local_key?.included,false);
 assert.ok(!fs.existsSync(path.join(archive,'.ai-secret.key')));
 assert.ok(Array.isArray(manifest.files)&&manifest.files.some(f=>String(f.path).startsWith('cloud/')));
 backupCommand('restore','--backup',archive,'--out',restored);
 assert.equal(digest(fs.readFileSync(restoredDb)),digest(fs.readFileSync(path.join(archive,'kaka.sqlite'))),'Restored database bytes must match the verified backup before open');
 assert.equal(digest(fs.readFileSync(sourceDb)),oldSourceHash,'Backup must not mutate the source DB');
 assert.ok(!fs.existsSync(path.join(restored,'.ai-secret.key'))&&!fs.existsSync(path.join(restored,'manifest.json')));
 assert.ok(fs.statSync(path.join(restoredCloud,'fixture-empty-dir')).isDirectory());
 report('02 actual backup/create, verify and fresh restore retained data tree and excluded optional local key');
 // The same historical minimum table used in the real migration test; no
 // current schema version is falsified and no permissions are invented.
 const legacy=path.join(root,'legacy'),legacyBackup=path.join(root,'legacy-backup'),legacyRestored=path.join(root,'legacy-restored');
 fs.mkdirSync(path.join(legacy,'cloud'),{recursive:true});
 const old=new DatabaseSync(path.join(legacy,'kaka.sqlite'));
 try{old.exec('CREATE TABLE handoffs (id INTEGER PRIMARY KEY, token TEXT UNIQUE, user_id INTEGER, meeting_id INTEGER, expires_at TEXT, used INTEGER DEFAULT 0, created_at TEXT)');assert.equal(schema(old),0);}finally{old.close();}
 backupCommand('create','--data-dir',legacy,'--out',legacyBackup,'--confirm-service-stopped');
 backupCommand('verify','--backup',legacyBackup);
 backupCommand('restore','--backup',legacyBackup,'--out',legacyRestored);
 const legacyReadOnly=new DatabaseSync(path.join(legacyRestored,'kaka.sqlite'),{readOnly:true});
 try{
  assert.equal(schema(legacyReadOnly),0,'Backup/restore must not silently migrate the historical fixture');
  assert.equal(legacyReadOnly.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='users'").get().n,0);
 }finally{legacyReadOnly.close();}
 const oldRestored=openDb(path.join(legacyRestored,'kaka.sqlite'));
 try{
  assert.equal(schema(oldRestored),sourceSchema);quick(oldRestored);
  assert.ok(oldRestored.prepare('PRAGMA table_info(handoffs)').all().some(c=>c.name==='issued_by'));
  assert.equal(oldRestored.prepare('SELECT COUNT(*) n FROM users').get().n,0);
 }finally{oldRestored.close();}
 report('03 separate real v0 table fixture backed up, restored and migrated without manufacturing accounts');
 db=openDb(restoredDb);quick(db);assert.equal(schema(db),sourceSchema);
 app=await buildApp({db,cloudDir:restoredCloud,logger:false});
 const managerAuth=await login(manager),teacherAuth=await login(teacher),studentAuth=await login(student),outsiderAuth=await login(outsider);
 const peerAuth=await login(peer),foreignAuth=await login(foreign),foreignManagerAuth=await login(foreignManager);
 const before=(await call('GET','/api/auth/me',studentAuth));assert.equal(before.user.id,student.id);assert.equal(before.org.id,org);
 assert.ok(before.capabilities.includes('assignment.submit')&&!before.capabilities.includes('assignment.manage'));
 assert.equal(readFileFromPacket((await call('GET',W+'/'+baseline.work.id+'/revisions/'+baseline.revision.id+'/files',studentAuth)).data),'<main>'+PRIVATE.baseline+'</main>');
 await call('GET',W+'/'+baseline.work.id+'/revisions/'+baseline.revision.id+'/files',peerAuth,undefined,403);
 await call('GET',W+'/'+baseline.work.id+'/revisions/'+baseline.revision.id+'/files',foreignAuth,undefined,404);
 report('04 reopened current restored source; original snapshot bytes and account/tenant isolation verified');
 // Actual teacher open and real joins: no direct meeting rows or handoff
 // state seeded by the fixture. A scoped handoff is issued/redeemed once.
 const meeting=(await call('POST',M,teacherAuth,{class_id:cls,lesson_id:lesson,title:'Synthetic classroom session',cap_per_student:2},201)).data;
 assert.equal(meeting.state,'live');assert.equal(meeting.class_id,cls);
 await call('POST',M+'/join',outsiderAuth,{join_code:meeting.join_code},403,'not_in_class');
 await call('POST',M+'/join',foreignAuth,{join_code:meeting.join_code},404,'invalid_join_code');
 const joined=(await call('POST',M+'/join',studentAuth,{join_code:meeting.join_code})).data;assert.equal(joined.meeting.id,meeting.id);
 const same=(await call('GET',M+'/current',studentAuth)).data;assert.equal(same.class.id,cls);assert.equal(same.my_usage.used,0);
 const inviteToken=(await call('POST',M+'/'+meeting.id+'/handoff',teacherAuth,{student_id:student.id},201)).data.token;
 const handoff=(await call('POST','/api/auth/learn-handoff/redeem',null,{token:inviteToken}));const handoffAuth=bear(handoff.token);
 await call('POST','/api/auth/learn-handoff/redeem',null,{token:inviteToken},401);
 await call('GET',A,handoffAuth,undefined,403);
 const pendingHandoff=(await call('POST',M+'/'+meeting.id+'/handoff',teacherAuth,{student_id:student.id},201)).data.token;
 const attendance=(await call('GET',M+'/'+meeting.id+'/attendance',teacherAuth)).data;
 assert.equal(attendance.current_joined_count,1);assert.equal(attendance.members.find(x=>x.user_id===student.id).joined,true);
 assert.equal(attendance.members.find(x=>x.user_id===peer.id).joined,false);
 report('05 real teacher class open/join, other-class and other-tenant refusal, one-time handoff');
 const assignment=(await call('POST',A,teacherAuth,{class_id:cls,meeting_id:meeting.id,title:'Synthetic area exercise',instructions:PRIVATE.instructions},201)).data;
 const publishedAssignment=(await call('POST',A+'/'+assignment.id+'/publish',teacherAuth,{revision:assignment.revision})).data;
 assert.equal(publishedAssignment.counts.assigned,2);
 const {work,revision}=await makeWork(studentAuth,'fixture-classroom',PRIVATE.work,'<main>'+PRIVATE.source+'</main>',{meeting_id:meeting.id,class_id:cls});
 assert.equal(work.meeting_id,meeting.id);assert.equal(work.class_id,cls);
 const submissionBody={request_id:'fixture-'+random(),work_id:work.id,work_revision_id:revision.id,note:PRIVATE.note};
 const submit=(await call('POST',A+'/'+assignment.id+'/submissions',studentAuth,submissionBody,201)).data;
 assert.equal((await call('POST',A+'/'+assignment.id+'/submissions',studentAuth,submissionBody,200)).data.id,submit.id);
 const latest=(await call('POST',W+'/'+work.id+'/revisions',studentAuth,{files:[{path:'index.html',content:'<main>'+PRIVATE.draft+'</main>'}]},201)).revision;
 const exact=(await call('GET',A+'/'+assignment.id+'/submissions/'+submit.id+'/files',teacherAuth)).data;
 assert.equal(exact.revision.id,revision.id);assert.equal(readFileFromPacket(exact),'<main>'+PRIVATE.source+'</main>');
 await call('GET',A+'/'+assignment.id+'/submissions/'+submit.id+'/files',peerAuth,undefined,403);
 const reviewed=(await call('PUT',A+'/'+assignment.id+'/submissions/'+submit.id+'/review',teacherAuth,{revision:submit.revision,status:'reviewed',feedback:PRIVATE.feedback})).data;
 assert.equal(reviewed.status,'reviewed');assert.equal(reviewed.work_revision_id,revision.id);
 const studentDetail=(await call('GET',A+'/'+assignment.id,studentAuth)).data;
 assert.equal(studentDetail.my_recipient.latest_submission.feedback,PRIVATE.feedback);assert.equal(studentDetail.my_recipient.latest_submission.work_revision_id,revision.id);
 assert.equal(count('SELECT COUNT(*) n FROM assignment_submissions WHERE assignment_id=?',[assignment.id]),1);
 report('06 real assignment publish, exact classroom snapshot, idempotent submission and teacher review');
 // Guardian account has completely independent authentication and receives
 // only the classroom/assignment aggregate, never private source material.
 const guardianInvite=(await call('POST',L,managerAuth,{student_id:student.id,relationship:'parent',consent_verified:true,scope:'learning_summary'},201)).data;
 const guardianPassword='Fixture-family-'+random();
 const family=(await call('POST',G+'/claim',null,{invite_code:guardianInvite.invite_code,password:guardianPassword,confirm_scope:true},201)).data;
 const familyAuth=guardian(family.session_token);
 const summary=(await call('GET',G+'/summary',familyAuth)).data;
 assert.equal(summary.student_name,student.name);assert.equal(summary.attendance.attended_count,1);
 assert.deepEqual(summary.assignments,{received_count:1,submitted_count:0,reviewed_count:1,returned_count:0,not_submitted_count:0});
 noPrivate(summary,[student.phone,teacher.phone,guardianPassword,family.session_token,guardianInvite.invite_code]);
 checkNoPrivateKeys(summary,['student_id','phone','class_id','work_id','meeting_id','feedback','note','instructions','token','session_token']);
 await call('GET',G+'/summary?student_id='+peer.id,familyAuth,undefined,400);
 await call('GET',W,familyAuth,undefined,401);await call('GET',G+'/summary',studentAuth,undefined,401);
 report('07 explicit synthetic guardian claim, own aggregate only and cross-authentication refusal');

 // No external endpoint can be reached in this process. The real API sends
 // its one positive request to an ephemeral localhost HTTP mock; an inherited
 // provider destination or accidental third-party fetch fails closed.
 const fixtureKey='fixture-'+random();
 upstream=http.createServer(async(req,res)=>{
  let bytes=0;const chunks=[];
  try{
   for await(const chunk of req){bytes+=chunk.length;if(bytes>128*1024)throw Error('body too large');chunks.push(chunk);}
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));const ok=req.method==='POST'&&req.url==='/chat/completions'&&req.headers.authorization==='Bearer '+fixtureKey&&body.model==='deepseek-chat'&&body.stream===false&&!Object.hasOwn(body,'meeting_id');
   requests.push({ok,body});res.setHeader('Content-Type','application/json');
   if(!ok){res.statusCode=400;res.end('{}');return;}
   res.end(JSON.stringify({id:'fixture-provider-response',model:'deepseek-chat',object:'chat.completion',choices:[{message:{role:'assistant',content:'The area is side times side.'},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}}));
  }catch{requests.push({ok:false});res.statusCode=400;res.end('{}');}
 });
 await new Promise((resolve,reject)=>{upstream.once('error',reject);upstream.listen(0,'127.0.0.1',resolve);});
 const providerBase='http://127.0.0.1:'+upstream.address().port;providerURL=providerBase+'/chat/completions';
 insertRow(db,'ai_models',{name:'kaka-chat',modality:'chat',provider:'deepseek',upstream_model:'deepseek-chat',input_price:10,output_price:20,enabled:1});
 saveProviderConfig(db,{provider:'deepseek',base_url:providerBase,api_key:fixtureKey,upstream_model:'deepseek-chat',default_model:'kaka-chat',enabled:true,allow_demo_fallback:false});
 const strict='/api/org/ai/hermes/meetings/'+meeting.id+'/v1/chat/completions';
 const protection='/api/org/student-protection/'+student.id+'/consent';
 const grant=(scope,granted,actor=managerAuth,expected=200)=>call('POST',protection,actor,{scope,granted,confirm:true,...(granted?{institution_authorization_confirmed:true}:{})},expected);
 const usageBefore=count('SELECT COUNT(*) n FROM usage_records'),ledgerBefore=count("SELECT COUNT(*) n FROM point_ledger WHERE kind='ai_usage'");
 const balanceBefore=row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,otherBalance=row(db,'SELECT balance_points FROM orgs WHERE id=?',[foreignOrg]).balance_points;
 await call('POST',strict,studentAuth,safePrompt,403,'student_consent_required');
 await grant('external_ai',true,foreignManagerAuth,404);
 assert.equal(requests.length,0);assert.equal(count('SELECT COUNT(*) n FROM usage_records'),usageBefore);
 await grant('external_ai',true);await grant('public_share',true);
 const scopes=(await call('GET','/api/org/student-protection/me',studentAuth)).data.scopes;
 assert.equal(scopes.external_ai.granted,true);assert.equal(scopes.public_share.granted,true);assert.equal(scopes.media_upload.granted,false);
 await call('POST',strict,studentAuth,{...safePrompt,messages:[{role:'user',content:'contact@example.invalid'}]},422,'student_content_protected');
 assert.equal(requests.length,0);assert.equal(count('SELECT COUNT(*) n FROM usage_records'),usageBefore);
 const answer=await call('POST',strict,studentAuth,safePrompt);
 assert.equal(answer.choices[0].message.content,'The area is side times side.');assert.equal(requests.length,1);assert.equal(requests[0].ok,true);
 assert.equal(requests[0].body.messages[0].content,safePrompt.messages[0].content);
 const usage=rows(db,'SELECT * FROM usage_records ORDER BY id DESC LIMIT 1')[0];
 const model=row(db,"SELECT * FROM ai_models WHERE name='kaka-chat'");
 const expectedPoints=calculatePoints(model,100,20);
 assert.deepEqual([usage.org_id,usage.user_id,usage.meeting_id,usage.model,usage.source,usage.input_tokens,usage.output_tokens,usage.points],[org,student.id,meeting.id,'kaka-chat','deepseek',100,20,expectedPoints]);
 assert.equal(count('SELECT COUNT(*) n FROM usage_records'),usageBefore+1);
 assert.equal(count("SELECT COUNT(*) n FROM point_ledger WHERE kind='ai_usage'"),ledgerBefore+1);
 const ledger=row(db,"SELECT * FROM point_ledger WHERE kind='ai_usage' ORDER BY id DESC LIMIT 1");
 assert.deepEqual([ledger.org_id,ledger.user_id,ledger.points],[org,student.id,-expectedPoints]);
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,balanceBefore-expectedPoints);
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[foreignOrg]).balance_points,otherBalance);
 assert.equal((await call('GET',M+'/current',studentAuth)).data.my_usage.used,1);
 report('08 explicit separate student grants, privacy denial, exactly one local mock AI call with correct class/org usage and points');

 const published=(await call('POST',W+'/'+work.id+'/publish',studentAuth,{revision_id:revision.id})).data;assert.equal(published.published_revision_id,revision.id);
 const card=(await call('POST',S,studentAuth,{work_id:work.id,revision_id:revision.id,title:'Square learning game',description:'A static anonymous learning card.',image_data_uri:imageUri,confirm_image_from_work:true,confirm_public_content:true,confirm_authorized_content:true,confirm_image_rights:true,confirm_copyright:true},201)).data;
 assert.equal(card.status,'pending');assert.equal(card.revision_id,revision.id);
 const approval=(await call('PUT',S+'/'+card.id+'/review',managerAuth,{revision:card.revision,status:'approved',confirm_public_safe:true})).data;
 assert.equal(approval.status,'approved');assert.equal(approval.link_state,'not_issued');
 const publicLink=(await call('POST',S+'/'+card.id+'/issue',studentAuth,{revision:approval.revision,days:3,confirm_public_share:true})).data;
 assert.match(publicLink.public_path,/^\/share\/[A-Za-z0-9_-]{43}$/);
 const publicPage=await raw('GET',publicLink.public_path,null);
 assert.equal(publicPage.statusCode,200);assert.match(publicPage.body,/Square learning game/);
 noPrivate(publicPage.body,[student.name,teacher.name,manager.name,student.phone,PRIVATE.class]);
 assert.ok(!publicPage.body.includes('<script'));assert.match(publicPage.headers['content-security-policy'],/script-src 'none'/);
 const publicImage=await raw('GET',publicLink.public_path+'/preview.png',null);assert.equal(publicImage.statusCode,200);assert.deepEqual(publicImage.rawPayload,image);
 assert.equal((await raw('GET',publicLink.public_path+'/index.html',null)).statusCode,404);
 report('09 original exact published snapshot, separate admin review and anonymous static card only');

 const ended=(await call('POST',M+'/'+meeting.id+'/end',teacherAuth,{})).data;assert.equal(ended.state,'ended');
 assert.equal((await call('GET',M+'/current',studentAuth)).data,null);
 await call('POST',strict,studentAuth,safePrompt,409,'meeting_ended');
 await call('POST',strict,handoffAuth,safePrompt,401);
 await call('GET','/api/auth/me',handoffAuth,undefined,401);
 await call('POST','/api/auth/learn-handoff/redeem',null,{token:pendingHandoff},401);
 assert.equal(requests.length,1);assert.equal(count('SELECT COUNT(*) n FROM usage_records'),usageBefore+1);
 report('10 classroom ended; strict request, old temporary token and outstanding handoff refused without fallback');

 await grant('external_ai',false);await grant('public_share',false);
 const revoked=(await call('GET','/api/org/student-protection/me',studentAuth)).data.scopes;
 assert.equal(revoked.external_ai.status,'revoked');assert.equal(revoked.public_share.status,'revoked');
 await call('POST','/api/org/ai/hermes/v1/chat/completions',studentAuth,safePrompt,403,'student_consent_required');
 await call('POST','/api/org/ai/chat',studentAuth,safePrompt,403,'student_consent_required');
 assert.equal(requests.length,1);assert.equal(count('SELECT COUNT(*) n FROM usage_records WHERE meeting_id IS NULL'),0);
 assert.equal(count('SELECT COUNT(*) n FROM usage_records'),usageBefore+1);
 assert.equal(count("SELECT COUNT(*) n FROM point_ledger WHERE kind='ai_usage'"),ledgerBefore+1);
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,balanceBefore-expectedPoints);
 assert.equal((await raw('GET',publicLink.public_path,null)).statusCode,404);
 assert.equal((await raw('GET',publicLink.public_path+'/preview.png',null)).statusCode,404);
 const linkState=(await call('GET',S+'/'+card.id,studentAuth)).data;assert.equal(linkState.status,'revoked');assert.equal(linkState.can_issue,false);
 const regrant=await grant('public_share',true);assert.equal(regrant.data.scopes.public_share.granted,true);
 assert.equal((await raw('GET',publicLink.public_path,null)).statusCode,404,'Fresh grant cannot resurrect an old public URL');
 await grant('public_share',false);
 const revokedLink=(await call('POST',L+'/'+guardianInvite.id+'/revoke',managerAuth,{confirm:true})).data;assert.equal(revokedLink.status,'revoked');
 await call('GET',G+'/summary',familyAuth,undefined,401);
 await call('POST',G+'/login',null,{login_id:family.login_id,password:guardianPassword},401);
 report('11 consent and guardian revocation deny new external traffic, old links and guardian token; no personal ledger fallback');
 // Normal login/session revocation does not delete learning history or
 // private workspace snapshots. Reauthenticate explicitly and compare bytes.
 await call('POST','/api/auth/logout',studentAuth,{});
 await call('GET','/api/auth/me',studentAuth,undefined,401);
 const freshStudent=await login(student);
 const preserved=(await call('GET',A+'/'+assignment.id,freshStudent)).data;
 assert.equal(preserved.my_recipient.latest_submission.id,submit.id);assert.equal(preserved.my_recipient.latest_submission.feedback,PRIVATE.feedback);
 assert.equal(readFileFromPacket((await call('GET',W+'/'+work.id+'/revisions/'+revision.id+'/files',freshStudent)).data),'<main>'+PRIVATE.source+'</main>');
 assert.equal(readFileFromPacket((await call('GET',W+'/'+work.id+'/revisions/'+latest.id+'/files',freshStudent)).data),'<main>'+PRIVATE.draft+'</main>');
 const endedAttendance=(await call('GET',M+'/'+meeting.id+'/attendance',teacherAuth)).data;assert.equal(endedAttendance.state,'ended');assert.equal(endedAttendance.members.find(x=>x.user_id===student.id).used,1);
 quick(db);assert.equal(unexpectedOutgoing,0,'No code path attempted a non-mock outgoing fetch');report('12 reauthenticated owner retains exact original/draft snapshots, immutable reviewed assignment and historical attendance');
 console.log(JSON.stringify({result:'passed',checks:completed.length,git_sha:gitSha,application_version:VERSION,node:process.version,source_schema:sourceSchema,restored_schema:schema(db),legacy_schema_before:0,legacy_schema_after:sourceSchema,mock_provider_requests:requests.length,real_external_requests:0,real_payment_or_messages:0}));
}finally{
 globalThis.fetch=originalFetch;
 try{await closeApp();}finally{
  if(upstream)await new Promise(resolve=>upstream.close(resolve));
  fs.rmSync(root,{recursive:true,force:true});
 }
}
