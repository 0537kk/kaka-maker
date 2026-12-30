import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {openDb,insertRow,row,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
import {maintenanceStatus,claimMaintenance,completeMaintenance,runMaintenance,backupCycle} from '../src/maintenance.js';
import {restoreBackup} from '../src/backup.js';
const CLI=fileURLToPath(new URL('../scripts/maintenance.mjs',import.meta.url));
const now=Date.now(),day=86400000;
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ops-maint-fixture-'))),data=path.join(root,'data'),cloud=path.join(data,'cloud'),file=path.join(data,'kaka.sqlite'),archives=path.join(root,'archives');
 fs.mkdirSync(cloud,{recursive:true,mode:0o700});fs.mkdirSync(archives,{mode:0o700});let db=openDb(file);
 const org=insertRow(db,'orgs',{name:'Fixture org',code:'MAINT',balance_points:1000});
 const users={};for(const [i,role] of ['platform_admin','org_admin','student'].entries())users[role]=insertRow(db,'users',{name:'Fixture '+role,phone:'13800000'+String(700+i),role,org_id:role==='platform_admin'?null:org,status:'active',password_hash:'fixture'});
 let closed=false;const close=()=>{if(!closed){db.close();closed=true;}};
 t.after(()=>{close();fs.rmSync(root,{recursive:true,force:true});});
 return {root,data,cloud,file,archives,db,org,users,close};
}
const stamp=ms=>new Date(ms).toISOString();
function execCli(args,{enabled=true}={}){const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('KAKA_')));return spawnSync(process.execPath,[CLI,...args],{env:{...env,NODE_ENV:'test',KAKA_MAINTENANCE_ENABLED:enabled?'true':'false'},encoding:'utf8',timeout:30000});}
test('durable maintenance lease refuses overlap, expires, and stale holder may neither change results nor clean records',t=>{
 const f=fixture(t),d=f.db;
 assert.equal(maintenanceStatus(d).state,'never_run');
 const a=claimMaintenance(d,{nowMs:now});assert.equal(a.state,'claimed');
 assert.equal(claimMaintenance(d,{nowMs:now+1}).state,'busy');
 const b=claimMaintenance(d,{nowMs:now+10*60*1000});assert.equal(b.state,'claimed');
 assert.equal(completeMaintenance(d,a.token,{nowMs:now+10*60*1000+1}).state,'stale');
 assert.equal(maintenanceStatus(d).state,'running');
 assert.equal(completeMaintenance(d,b.token,{nowMs:now+10*60*1000+2}).state,'succeeded');
 const s=maintenanceStatus(d);assert.equal(s.state,'succeeded');assert.equal(s.attempts,2);
 assert.equal(claimMaintenance(d,{nowMs:now+10*60*1000+3}).state,'not_due');
 assert.equal(row(d,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,1000);
});
test('cleanup only safe ephemeral records, counts unresolved old jobs without altering balances, receipt/status or supplier data',t=>{
 const f=fixture(t),d=f.db;
 for(const [digest,expires] of [['old',now-1],['fresh',now+day]])insertRow(d,'login_failure_buckets',{scope:'login_ip',digest,failures:2,expires_ms:expires});
 for(const [digest,time] of [['old',now-3*day],['fresh',now-day/2]])insertRow(d,'org_rate_events',{org_id:f.org,scope:'course_access',occurred_ms:time});
 const old=stamp(now-2*day),recent=stamp(now-1000);
 const r=insertRow(d,'recharge_orders',{org_id:f.org,user_id:f.users.org_admin,amount:1,points:100,status:'pending',channel:'wechat',checkout_version:1,payment_state:'unknown',created_at:old,updated_at:old,out_trade_no:'PRIVATE_FIXTURE_TRADE'});
 const r2=insertRow(d,'recharge_orders',{org_id:f.org,user_id:f.users.org_admin,amount:1,points:100,status:'pending',channel:'wechat',checkout_version:1,payment_state:'awaiting_payment',created_at:recent,updated_at:recent,out_trade_no:'PRIVATE_FIXTURE_TRADE_2'});
 const job=insertRow(d,'ai_media_jobs',{org_id:f.org,user_id:f.users.student,status:'running',provider:'fixture',upstream_task_id:'PRIVATE_FIXTURE_TASK',created_at:old,updated_at:old,settled:1,refunded:0,points:5});
 const refund=insertRow(d,'recharge_refunds',{order_id:r,org_id:f.org,amount_fen:100,points:100,out_trade_no:'PRIVATE_FIXTURE_TRADE',transaction_id:'PRIVATE_FIXTURE_TX',app_id:'fixture',merchant_id:'fixture',requested_by:f.users.org_admin,status:'abnormal',points_state:'held',requested_at:old,updated_at:old});
 const before=JSON.stringify([row(d,'SELECT * FROM recharge_orders WHERE id=?',[r]),row(d,'SELECT * FROM recharge_orders WHERE id=?',[r2]),row(d,'SELECT * FROM ai_media_jobs WHERE id=?',[job]),row(d,'SELECT * FROM recharge_refunds WHERE id=?',[refund])]);
 assert.equal(runMaintenance(d,{nowMs:now}).state,'succeeded');const s=maintenanceStatus(d);
 assert.equal(s.cleanup.login_buckets,1);assert.equal(s.cleanup.org_rate_events,1);
 assert.equal(s.abnormal.wechat_pending,1);assert.equal(s.abnormal.refund_held,1);assert.equal(s.abnormal.video_pending,1);
 assert.equal(row(d,'SELECT COUNT(*) n FROM login_failure_buckets').n,1);assert.equal(row(d,'SELECT COUNT(*) n FROM org_rate_events').n,1);
 assert.equal(JSON.stringify([row(d,'SELECT * FROM recharge_orders WHERE id=?',[r]),row(d,'SELECT * FROM recharge_orders WHERE id=?',[r2]),row(d,'SELECT * FROM ai_media_jobs WHERE id=?',[job]),row(d,'SELECT * FROM recharge_refunds WHERE id=?',[refund])]),before);
 assert.equal(row(d,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,1000);assert.equal(row(d,'SELECT COUNT(*) n FROM point_ledger').n,0);
 assert.doesNotMatch(JSON.stringify(s),/PRIVATE_FIXTURE|digest|token|phone|prompt|url/i);
});
test('disabled CLI and unknown/old database do not create or migrate, two allowed worker processes claim only once',async t=>{
 const f=fixture(t);f.close();
 const args=['tick','--db',f.file,'--confirm-maintenance'];
 assert.notEqual(execCli(args,{enabled:false}).status,0);
 const missing=path.join(f.root,'must-not-exist.sqlite');assert.notEqual(execCli(['tick','--db',missing,'--confirm-maintenance']).status,0);assert.equal(fs.existsSync(missing),false);
 const old=path.join(f.root,'old.sqlite');{const d=new DatabaseSync(old);d.exec('CREATE TABLE fixture(x); PRAGMA user_version=1');d.close();}
 const before=fs.readFileSync(old);assert.notEqual(execCli(['tick','--db',old,'--confirm-maintenance']).status,0);assert.deepEqual(fs.readFileSync(old),before);
 const run=()=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,[CLI,...args],{env:{...process.env,NODE_ENV:'test',KAKA_MAINTENANCE_ENABLED:'true'},stdio:['ignore','pipe','pipe']});let s='',stderr='';p.stdout.on('data',b=>s+=b);p.stderr.on('data',b=>stderr+=b);p.on('error',reject);p.on('close',status=>resolve({status,s,stderr}));});
 const both=await Promise.all([run(),run()]);assert.deepEqual(both.map(x=>x.status),[0,0],JSON.stringify(both));assert.equal(both.filter(x=>JSON.parse(x.s).result==='succeeded').length,1);
 const check=new DatabaseSync(f.file,{readOnly:true});assert.equal(maintenanceStatus(check).attempts,1);check.close();
});
test('platform only read-only fixed maintenance state, public readiness unchanged',async t=>{
 const f=fixture(t);const before=process.env.KAKA_JWT_SECRET;process.env.KAKA_JWT_SECRET=crypto.randomBytes(48).toString('hex');t.after(()=>{if(before===undefined)delete process.env.KAKA_JWT_SECRET;else process.env.KAKA_JWT_SECRET=before;});
 const app=await buildApp({db:f.db,cloudDir:f.cloud});t.after(()=>app.close());
 const url='/api/admin/operations/maintenance';
 const get=role=>app.inject({url,headers:role?{authorization:'Bearer '+signToken(row(f.db,'SELECT * FROM users WHERE id=?',[f.users[role]]))}:{}});
 for(const role of [null,'org_admin','student'])assert.ok([401,403].includes((await get(role)).statusCode));
 const r=await get('platform_admin');assert.equal(r.statusCode,200,r.body);assert.match(r.headers['cache-control'],/no-store/);assert.equal(r.json().data.state,'never_run');
 const ready=await app.inject('/api/ready');assert.deepEqual(ready.json(),{ok:true,service:'kaka-cloud'});
 assert.equal(maintenanceStatus(f.db).attempts,0);
});
test('managed verified offline cycle, explicit retention only, preserve unmanaged/tampered archives and restore workload bytes',t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.cloud,'fixture.txt'),'synthetic workload');f.close();
 assert.throws(()=>backupCycle({dataDir:f.data,backupRoot:f.archives,retain:2}),e=>e.code==='service_stop_confirmation_required');assert.deepEqual(fs.readdirSync(f.archives),[]);
 const create=options=>backupCycle({dataDir:f.data,backupRoot:f.archives,retain:2,confirmServiceStopped:true,...options});
 create();create();const c=create();assert.equal(c.verified,3);assert.equal(c.prune_candidates,1);assert.equal(c.pruned,0);
 const unmanaged=path.join(f.archives,'unmanaged');fs.mkdirSync(unmanaged);fs.writeFileSync(path.join(unmanaged,'marker'),'preserve');
 const done=create({confirmPrune:true});assert.equal(done.verified,2);assert.equal(done.pruned,2);assert.equal(fs.readFileSync(path.join(unmanaged,'marker'),'utf8'),'preserve');
 const restore=path.join(f.root,'restored');restoreBackup({backup:path.join(f.archives,done.backup_name),out:restore});assert.equal(fs.readFileSync(path.join(restore,'cloud','fixture.txt'),'utf8'),'synthetic workload');
 const tamper=path.join(f.archives,done.backup_name,'cloud','fixture.txt');fs.writeFileSync(tamper,'changed');
 const oldNames=fs.readdirSync(f.archives).sort();assert.throws(()=>create({confirmPrune:true}));assert.deepEqual(fs.readdirSync(f.archives).sort(),oldNames);
 assert.equal(fs.readFileSync(path.join(f.cloud,'fixture.txt'),'utf8'),'synthetic workload');
});

test('partial cleanup failure rolls back and persists bounded failure/backoff; successful retry clears only expired records',t=>{
 const f=fixture(t),d=f.db;
 insertRow(d,'login_failure_buckets',{scope:'login_ip',digest:'fixture-old',failures:1,expires_ms:now-1});
 insertRow(d,'org_rate_events',{org_id:f.org,scope:'course_access',occurred_ms:now-3*day});
 d.exec("CREATE TRIGGER fixture_failure BEFORE DELETE ON org_rate_events BEGIN SELECT RAISE(ABORT,'PRIVATE_FIXTURE_ERROR'); END");
 assert.deepEqual(runMaintenance(d,{nowMs:now}),{state:'failed'});const status=maintenanceStatus(d);
 assert.equal(status.state,'failed');assert.equal(status.needs_attention,true);assert.equal(status.cleanup,null);
 assert.doesNotMatch(JSON.stringify(status),/PRIVATE_FIXTURE_ERROR/);assert.equal(row(d,'SELECT COUNT(*) n FROM login_failure_buckets').n,1);
 assert.equal(runMaintenance(d,{nowMs:now+1000}).state,'not_due');
 d.exec('DROP TRIGGER fixture_failure');assert.equal(runMaintenance(d,{nowMs:now+5*60000}).state,'succeeded');
 assert.equal(maintenanceStatus(d).cleanup.login_buckets,1);assert.equal(row(d,'SELECT COUNT(*) n FROM org_rate_events').n,0);
});
test('actual concurrent loopback classroom joins, bounded AI demo calls and private works, concurrent maintenance, then offline verified restore',async t=>{
 const f=fixture(t),d=f.db,prior=process.env.KAKA_JWT_SECRET;process.env.KAKA_JWT_SECRET=crypto.randomBytes(48).toString('hex');t.after(()=>{if(prior===undefined)delete process.env.KAKA_JWT_SECRET;else process.env.KAKA_JWT_SECRET=prior;});
 const teacher=insertRow(d,'users',{org_id:f.org,role:'teacher',status:'active',name:'Synthetic Teacher',phone:'13800000800',password_hash:'fixture'});
 const students=Array.from({length:8},(_,i)=>insertRow(d,'users',{org_id:f.org,role:'student',status:'active',name:'Synthetic Student '+i,phone:'138000008'+String(i+1).padStart(2,'0'),password_hash:'fixture'}));
 const classId=insertRow(d,'classes',{org_id:f.org,name:'Synthetic concurrent class',teacher_id:teacher});
 for(const id of students)insertRow(d,'class_members',{class_id:classId,user_id:id});
 const series=insertRow(d,'course_series',{source:'official',title:'Synthetic class course'}),lesson=insertRow(d,'lessons',{series_id:series,title:'Synthetic lesson'});
 const hats=new Map([teacher,...students].map(id=>[id,'Bearer '+signToken(row(d,'SELECT * FROM users WHERE id=?',[id]))]));
 const app=await buildApp({db:d,cloudDir:f.cloud}),base=await app.listen({host:'127.0.0.1',port:0});let live=true;
 t.after(async()=>{if(live)await app.close();});
 const realFetch=globalThis.fetch;let external=0;globalThis.fetch=async(url,options)=>{if(new URL(String(url)).origin!==base){external++;throw Error('No external requests in synthetic classroom');}return realFetch(url,options);};t.after(()=>{globalThis.fetch=realFetch;});
 async function call(id,method,route,body){const x=await fetch(base+route,{method,headers:{authorization:hats.get(id),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:x.status,body:await x.json()};}
 const opened=await call(teacher,'POST','/api/org/meetings',{class_id:classId,lesson_id:lesson,cap_per_student:2});assert.equal(opened.status,201,JSON.stringify(opened.body));const meet=opened.body.data;
 const worker=new Promise((resolve,reject)=>{const p=spawn(process.execPath,[CLI,'tick','--db',f.file,'--confirm-maintenance'],{env:{...process.env,NODE_ENV:'test',KAKA_MAINTENANCE_ENABLED:'true'},stdio:['ignore','pipe','pipe']});let s='';p.stdout.on('data',b=>s+=b);p.on('error',reject);p.on('close',status=>resolve({status,s}));});
 const joined=await Promise.all(students.flatMap(id=>[call(id,'POST','/api/org/meetings/join',{join_code:meet.join_code}),call(id,'POST','/api/org/meetings/join',{join_code:meet.join_code})]));assert.ok(joined.every(r=>r.status===200));
 const generated=await Promise.all(students.flatMap(id=>Array.from({length:3},()=>call(id,'POST','/api/org/ai/chat',{model:'kaka-local',meeting_id:meet.id,messages:[{role:'user',content:'Explain a square'}]}))));
 assert.equal(generated.filter(x=>x.status===200).length,16,JSON.stringify(generated.map(x=>x.status)));assert.equal(generated.filter(x=>x.status===429).length,8);
 const works=await Promise.all(students.map(async(id,i)=>{const create=await call(id,'POST','/api/org/cloud/works',{project_id:'synthetic-project-'+i,title:'Synthetic work '+i,meeting_id:meet.id});assert.equal(create.status,201,JSON.stringify(create.body));const work=create.body.data;const content='Synthetic square '+i;const rev=await call(id,'POST','/api/org/cloud/works/'+work.id+'/revisions',{files:[{path:'index.html',content}]});assert.equal(rev.status,201,JSON.stringify(rev.body));return {id,work:work.id,revision:rev.body.revision.id,content};}));
 const completed=await worker;assert.equal(completed.status,0,completed.s);assert.equal(JSON.parse(completed.s).result,'succeeded');
 assert.equal(row(d,'SELECT COUNT(*) n FROM meeting_members WHERE meeting_id=?',[meet.id]).n,8);
 assert.equal(row(d,'SELECT COUNT(*) n FROM usage_records WHERE meeting_id=?',[meet.id]).n,16);
 assert.equal(row(d,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,984);
 assert.equal(row(d,'SELECT COUNT(*) n FROM point_ledger').n,16);assert.equal(row(d,'SELECT SUM(points) n FROM point_ledger').n,-16);assert.equal(external,0);
 await app.close();live=false;f.close();
 const saved=backupCycle({dataDir:f.data,backupRoot:f.archives,retain:2,confirmServiceStopped:true});
 const out=path.join(f.root,'restored-classroom');restoreBackup({backup:path.join(f.archives,saved.backup_name),out});
 const restored=openDb(path.join(out,'kaka.sqlite'));const restoredApp=await buildApp({db:restored,cloudDir:path.join(out,'cloud')});
 try{
  const attendance=await restoredApp.inject({url:'/api/org/meetings/'+meet.id+'/attendance',headers:{authorization:hats.get(teacher)}});assert.equal(attendance.statusCode,200,attendance.body);assert.equal(attendance.json().data.current_joined_count,8);
  for(const w of works){const r=await restoredApp.inject({url:'/api/org/cloud/works/'+w.work+'/revisions/'+w.revision+'/files',headers:{authorization:hats.get(w.id)}});assert.equal(r.statusCode,200,r.body);assert.equal(Buffer.from(r.json().data.files[0].content,'base64').toString(),w.content);}
  assert.equal(maintenanceStatus(restored).state,'succeeded');assert.equal(row(restored,'SELECT COUNT(*) n FROM usage_records WHERE meeting_id=?',[meet.id]).n,16);assert.equal(row(restored,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,984);assert.equal(row(restored,'SELECT SUM(points) n FROM point_ledger').n,-16);
 }finally{await restoredApp.close();restored.close();}
});

test('historical v28 migration additive and idempotent, existing business records preserved',t=>{
 const f=fixture(t),d=f.db;
 const old=row(d,'SELECT * FROM orgs WHERE id=?',[f.org]);d.exec('DROP TABLE operations_maintenance_state; PRAGMA user_version=28');f.close();
 const migrated=openDb(f.file);assert.equal(row(migrated,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(maintenanceStatus(migrated).state,'never_run');assert.deepEqual(row(migrated,'SELECT * FROM orgs WHERE id=?',[f.org]),old);assert.equal(runMaintenance(migrated).state,'succeeded');migrated.close();
 const reopened=openDb(f.file);assert.equal(maintenanceStatus(reopened).attempts,1);assert.deepEqual(row(reopened,'SELECT * FROM orgs WHERE id=?',[f.org]),old);reopened.close();
});

test('offline rotation refuses source overlap, symlink root, preexisting non-managed content and active lock without modifying them',t=>{
 const f=fixture(t);f.close();
 const opts={dataDir:f.data,retain:2,confirmServiceStopped:true};
 assert.throws(()=>backupCycle({...opts,backupRoot:f.data}),e=>e.code==='unsafe_path');
 const nested=path.join(f.data,'backup-root');fs.mkdirSync(nested,{mode:0o700});
 assert.throws(()=>backupCycle({...opts,backupRoot:nested}),e=>e.code==='unsafe_path');assert.deepEqual(fs.readdirSync(nested),[]);
 if(process.platform!=='win32'){const alias=path.join(f.root,'archive-alias');fs.symlinkSync(f.archives,alias);assert.throws(()=>backupCycle({...opts,backupRoot:alias}),e=>e.code==='unsafe_path');}
 const marker=path.join(f.archives,'personal');fs.writeFileSync(marker,'fixture');assert.throws(()=>backupCycle({...opts,backupRoot:f.archives}),e=>e.code==='unmanaged_backup_root');assert.deepEqual(fs.readdirSync(f.archives),['personal']);assert.equal(fs.readFileSync(marker,'utf8'),'fixture');fs.unlinkSync(marker);
 const lock=path.join(f.archives,'.kaka-maintenance-lock');fs.mkdirSync(lock,{mode:0o700});assert.throws(()=>backupCycle({...opts,backupRoot:f.archives}),e=>e.code==='backup_cycle_busy');assert.ok(fs.existsSync(lock));
});

test('6b exact media review storage: bounded expiry removes only overdue live payloads, preserves proof, future approved and terminal receipts',t=>{
 const f=fixture(t),d=f.db;
 assert.equal(runMaintenance(d,{nowMs:now}).state,'succeeded');
 const hadTable=Boolean(row(d,"SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='student_media_reviews'"));
 assert.equal(maintenanceStatus(d).cleanup.expired_media_reviews,hadTable?0:null);
 if(!hadTable)d.exec(fs.readFileSync(new URL('./support/media-review-maintenance-schema.sql',import.meta.url),'utf8'));
 const put=(i,status,expires,payload,usage=null)=>{
  const isReview=['approved','rejected'].includes(status),created=now-2*day,hash=payload?crypto.createHash('sha256').update(payload).digest('hex'):null;
  return Number(d.prepare(`INSERT INTO student_media_reviews(org_id,student_id,operation,request_digest,intent_digest,external_rev,media_rev,format,sha256,size_bytes,payload,status,revision,created_ms,expires_ms,updated_ms,reviewed_by,reviewed_ms,usage_id,balance_points,points)
 VALUES(?,?,?,?,?,1,1,'png',?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(f.org,f.users.student,'image_output','fixture-'+i,'fixture-intent-'+i,hash,payload?.length??0,payload,status,isReview?2:1,created,expires,created,isReview?f.users.org_admin:null,isReview?created+1:null,usage,usage?999:null,usage?1:null).lastInsertRowid);
 };
 const bytes=Buffer.from('synthetic media fixture');
 const due=put('approved','approved',now-100,bytes,123);
 const future=put('future','approved',now+day,bytes,124);
 const generating=put('generating','generating',now-1,null);
 const terminal=put('terminal','rejected',now-1,null);
 for(let i=0;i<1000;i++)put('batch-'+i,'pending',now-1,bytes);
 const proof=()=>row(d,'SELECT status,revision,payload,sha256,size_bytes,usage_id,points,balance_points,reviewed_by,reviewed_ms FROM student_media_reviews WHERE id=?',[due]);
 const before=proof();assert.equal(runMaintenance(d,{nowMs:now+16*60000}).state,'succeeded');
 assert.equal(maintenanceStatus(d).cleanup.expired_media_reviews,1000);
 const after=proof();
 assert.deepEqual({...after},{...before,status:'expired',revision:before.revision+1,payload:null});
 assert.deepEqual(Buffer.from(row(d,'SELECT payload FROM student_media_reviews WHERE id=?',[future]).payload),bytes);
 assert.equal(row(d,'SELECT status FROM student_media_reviews WHERE id=?',[generating]).status,'expired');
 assert.equal(row(d,'SELECT status FROM student_media_reviews WHERE id=?',[terminal]).status,'rejected');
 assert.equal(runMaintenance(d,{nowMs:now+32*60000}).state,'succeeded');assert.equal(maintenanceStatus(d).cleanup.expired_media_reviews,2);
 assert.equal(row(d,"SELECT COUNT(*) n FROM student_media_reviews WHERE status='expired'").n,1002);
 assert.equal(row(d,'SELECT COUNT(*) n FROM student_media_reviews').n,1004);assert.equal(row(d,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,1000);
});

test('old visitor counter in last maintenance snapshot is retained in DB but no longer exposed or swept',t=>{
 const f=fixture(t);assert.equal(runMaintenance(f.db,{nowMs:now}).state,'succeeded');
 const status=maintenanceStatus(f.db),old={...status.cleanup,guardian_rate_events:19};
 f.db.prepare('UPDATE operations_maintenance_state SET cleanup_json=? WHERE id=1').run(JSON.stringify(old));
 const read=maintenanceStatus(f.db);assert.equal(Object.hasOwn(read.cleanup,'guardian_rate_events'),false);
 assert.equal(JSON.parse(row(f.db,'SELECT cleanup_json FROM operations_maintenance_state').cleanup_json).guardian_rate_events,19);
 assert.equal(runMaintenance(f.db,{nowMs:now+16*60000}).state,'succeeded');
 assert.equal(Object.hasOwn(maintenanceStatus(f.db).cleanup,'guardian_rate_events'),false);
});
