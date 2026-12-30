import test,{after} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-reports-'));for(const k of Object.keys(process.env))if(k.startsWith('KAKA_'))delete process.env[k];Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'fixture.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex')});after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {openDb,insertRow,row,run}=await import('../src/db.js');const {signToken}=await import('../src/auth.js');const {buildApp}=await import('../src/app.js');
const ROOT='/api/org/reports/institution',RANGE='from=2026-12-01&to=2027-01-01',at='2026-12-15 01:00:00',iso='2026-12-15T01:00:00.000Z';
const data=(r,status=200)=>{assert.equal(r.statusCode,status,r.body);return r.json().data};
const err=(r,status,code)=>{assert.equal(r.statusCode,status,r.body);assert.equal(r.json().error.code,code,r.body)};
async function fixture(t){
 const db=openDb(':memory:'),a=insertRow(db,'orgs',{name:'Synthetic A',status:'active',seats_teacher:4,seats_student:6,contract_start:'2000-01-01',contract_end:'2099-12-31'}),b=insertRow(db,'orgs',{name:'Synthetic B',status:'active',balance_points:987654321});
 let n=0;const user=(role,org_id,extra={})=>{const id=insertRow(db,'users',{phone:'1398820'+String(++n).padStart(4,'0'),name:'Fixture '+n,role,org_id,status:'active',password_hash:'synthetic-private',...extra});return row(db,'SELECT * FROM users WHERE id=?',[id]);};
 const admin=user('org_admin',a),teacher=user('teacher',a),student=user('student',a),peer=user('student',a),foreignAdmin=user('org_admin',b),foreign=user('student',b),platform=user('platform_admin',null);
 const c=insertRow(db,'classes',{org_id:a,name:'Own class',teacher_id:teacher.id}),c2=insertRow(db,'classes',{org_id:a,name:'New class',teacher_id:teacher.id}),foreignClass=insertRow(db,'classes',{org_id:b,name:'FOREIGN PRIVATE',teacher_id:foreignAdmin.id});
 insertRow(db,'class_members',{class_id:c2,user_id:student.id});
 const m=insertRow(db,'meetings',{org_id:a,class_id:c,opened_by:teacher.id,state:'ended'}),fm=insertRow(db,'meetings',{org_id:b,class_id:foreignClass,opened_by:foreignAdmin.id,state:'ended'});
 const model='fixture-report-model';insertRow(db,'ai_models',{name:model,provider:'mock',modality:'chat',input_price:2,output_price:4,enabled:1});
 const app=await buildApp({db,cloudDir:path.join(tmp,'cloud')});t.after(async()=>{await app.close();db.close();});
 const call=(u,query,endpoint=ROOT)=>app.inject({method:'GET',url:endpoint+(query?'?'+query:''),headers:{authorization:'Bearer '+signToken(u)}});
 const addUsage=(u,extra={})=>insertRow(db,'usage_records',{org_id:u.org_id,user_id:u.id,meeting_id:m,model,modality:'chat',input_tokens:1000,output_tokens:1000,points:9,upstream_cost:0,source:'deepseek',detail:'PRIVATE RAW PROMPT https://example.invalid/private',created_at:at,...extra});
 return {db,a,b,admin,teacher,student,peer,foreignAdmin,foreign,platform,c,c2,foreignClass,m,fm,model,call,addUsage};
}
test('actual AI usage and current tariff estimate are separate, exact Beijing half-open dates, tenant/meeting attribution and no private raw data',async t=>{
 const f=await fixture(t);
 f.addUsage(f.student,{created_at:'2026-11-30 16:00:00'});f.addUsage(f.student,{model:'legacy-removed',input_tokens:10,output_tokens:20,points:3,created_at:iso});
 f.addUsage(f.student,{created_at:'2026-12-31 16:00:00',points:100});
 f.addUsage(f.student,{created_at:'not-a-date',points:77});f.addUsage(f.peer,{meeting_id:null,points:2,source:'demo'});
 f.addUsage(f.foreign,{meeting_id:f.fm,points:9000});f.addUsage(f.student,{meeting_id:f.fm,points:1});
 run(f.db,"INSERT INTO platform_settings(key,value_json) VALUES('billing.points_per_yuan','100') ON CONFLICT(key) DO UPDATE SET value_json='100'");
 const d=data(await f.call(f.admin,'dataset=ai_usage&'+RANGE));assert.equal(d.total,4);assert.equal(d.unplaced_time_count,1);
 assert.equal(d.summary.recorded_points,15);assert.equal(d.summary.current_tariff_estimated_points,18);assert.equal(d.summary.estimate_unknown_rows,1);assert.equal(d.summary.vendor_actual_cost,null);assert.equal(d.summary.budget_estimate_fen,15);
 assert.equal(d.rows.find(r=>r.model==='legacy-removed').current_tariff_points_estimate,null);
 assert.equal(d.rows.find(r=>r.recorded_points===1).class_id,null);
 assert.equal(JSON.stringify(d).includes('PRIVATE RAW PROMPT'),false);assert.equal(JSON.stringify(d).includes('FOREIGN PRIVATE'),false);assert.equal(JSON.stringify(d).includes(f.student.phone),false);
 const byClass=data(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&class_id='+f.c));assert.equal(byClass.total,2);
 assert.equal(data(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&class_id='+f.c2)).total,0);
 assert.equal(data(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&model='+f.model+'&page=1&page_size=1')).rows.length,1);
 assert.equal((await f.call(f.teacher,'dataset=ai_usage&'+RANGE)).statusCode,403);assert.equal((await f.call(f.platform,'dataset=ai_usage&'+RANGE)).statusCode,403);
 err(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&class_id='+f.foreignClass),404,'report_filter_not_found');
 err(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&user_id='+f.foreign.id),404,'report_filter_not_found');
});
test('current service, account expiry and package are distinct; real point ledger uses recorded signed points, not invented class or model attribution',async t=>{
 const f=await fixture(t),pkg=insertRow(f.db,'billing_packages',{org_id:f.a,name:'Old sold package',allowed_models:JSON.stringify([f.model]),active:0});
 run(f.db,'UPDATE users SET account_expires_at=?,package_id=?,package_expire_at=? WHERE id=?',['2001-01-01T00:00:00.000Z',pkg,'2099-12-31',f.student.id]);
 const d=data(await f.call(f.admin,'dataset=accounts&user_id='+f.student.id));assert.equal(d.total,1);assert.equal(d.service.contract_state,'active');assert.equal(d.rows[0].account_status,'active');assert.equal(d.rows[0].account_expiry_state,'expired');assert.equal(d.rows[0].package_state,'active');assert.equal(d.rows[0].package_id,pkg);
 err(await f.call(f.admin,'dataset=accounts&'+RANGE),400,'invalid_report_query');
 for(const [kind,points,balance] of [['ai_usage',-8,12],['ai_usage_refund',3,15],['package_grant',20,35]])insertRow(f.db,'point_ledger',{org_id:f.a,user_id:f.student.id,kind,points,balance_after:balance,note:'private raw data',created_at:at});
 insertRow(f.db,'point_ledger',{org_id:f.b,user_id:f.foreign.id,kind:'ai_usage',points:-900,balance_after:0,created_at:at});
 const l=data(await f.call(f.admin,'dataset=point_ledger&'+RANGE));assert.equal(l.summary.credits_points,23);assert.equal(l.summary.debits_points,8);assert.equal(l.summary.ai_debit_points,8);assert.equal(l.summary.ai_refund_points,3);assert.equal(JSON.stringify(l).includes('private raw data'),false);
 err(await f.call(f.admin,'dataset=point_ledger&'+RANGE+'&class_id='+f.c),400,'invalid_report_query');
});
test('academic report uses immutable confirmed attendance and actual posted lesson units independently of grants, AI or current class membership',async t=>{
 const f=await fixture(t),s=insertRow(f.db,'academic_sessions',{org_id:f.a,class_id:f.c,class_name:'Frozen class name',teacher_id:f.teacher.id,teacher_name:'Frozen teacher',start_at:'2026-12-15T01:00:00.000Z',end_at:'2026-12-15T02:00:00.000Z',lesson_units:2,kind:'regular',status:'scheduled',created_by:f.admin.id,created_at:iso,updated_at:iso});
 insertRow(f.db,'academic_roster',{session_id:s,org_id:f.a,student_id:f.student.id,student_name:'Frozen student',status:'present',note:'do not report private attendance note'});insertRow(f.db,'academic_roster',{session_id:s,org_id:f.a,student_id:f.peer.id,student_name:'Frozen peer',status:'absent'});
 run(f.db,"UPDATE academic_sessions SET status='attendance_confirmed',confirmed_by=?,confirmed_at=? WHERE id=?",[f.teacher.id,iso,s]);
 insertRow(f.db,'academic_lesson_ledger',{org_id:f.a,student_id:f.student.id,student_name:'Frozen student',actor_id:f.admin.id,kind:'grant',units_signed:4,balance_after:4,reason:'private grant note',created_at:iso});
 insertRow(f.db,'academic_lesson_ledger',{org_id:f.a,student_id:f.student.id,student_name:'Frozen student',actor_id:f.admin.id,kind:'consume',units_signed:-2,balance_after:2,session_id:s,reason:'private consume note',created_at:iso});
 run(f.db,"UPDATE academic_sessions SET status='settled',settled_by=?,settled_at=? WHERE id=?",[f.admin.id,iso,s]);
 const d=data(await f.call(f.admin,'dataset=attendance&'+RANGE+'&class_id='+f.c));assert.equal(d.total,2);assert.equal(d.summary.present,1);assert.equal(d.summary.absent,1);assert.equal(d.summary.consumed_units,2);assert.equal(d.rows[0].class_name,'Frozen class name');assert.equal(JSON.stringify(d).includes('private attendance note'),false);
 const ledger=data(await f.call(f.admin,'dataset=lesson_ledger&'+RANGE));assert.equal(ledger.summary.granted_units,4);assert.equal(ledger.summary.consumed_units,2);
 const classLedger=data(await f.call(f.admin,'dataset=lesson_ledger&'+RANGE+'&class_id='+f.c));assert.equal(classLedger.total,1);assert.equal(classLedger.summary.granted_units,0);assert.equal(classLedger.summary.consumed_units,2);
});
test('real private CSV/XLSX exports same filters, spreadsheet formula fields neutralized, no cross-tenant or raw fields',async t=>{
 const f=await fixture(t);run(f.db,'UPDATE users SET name=? WHERE id=?',['=Synthetic spreadsheet fixture',f.student.id]);
 f.addUsage(f.student);f.addUsage(f.foreign,{meeting_id:f.fm,points:90});
 const csv=await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&format=csv',ROOT+'/export');assert.equal(csv.statusCode,200,csv.body);assert.match(csv.headers['content-disposition'],/attachment/);assert.match(csv.headers['cache-control'],/no-store/);
 assert.ok(csv.body.includes("'=Synthetic spreadsheet fixture"));assert.doesNotMatch(csv.body,/PRIVATE RAW PROMPT|FOREIGN PRIVATE|1398820/);
 const xlsx=await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&format=xlsx',ROOT+'/export');assert.equal(xlsx.statusCode,200);assert.equal(xlsx.rawPayload.readUInt32LE(0),0x04034b50);
 assert.equal((await f.call(f.teacher,'dataset=ai_usage&'+RANGE+'&format=csv',ROOT+'/export')).statusCode,403);
 const options=data(await f.call(f.admin,'',ROOT+'/options'));assert.ok(options.classes.some(c=>c.id===f.c));assert.equal(options.classes.some(c=>c.id===f.foreignClass),false);
});

test('recorded ASR rate proof only from exact historical receipt and no implicit currency conversion or unknown dates',async t=>{
 const f=await fixture(t);
 const real=f.addUsage(f.student,{model:'kaka-asr',modality:'asr',source:'openai-compatible-asr',points:5,input_tokens:0,output_tokens:0,detail:JSON.stringify({mode:'asr-transcription',sample_count:480000,duration_ms:30000,price_per_minute:10,provider_label:'private provider details'})});
 insertRow(f.db,'asr_requests',{org_id:f.a,user_id:f.student.id,meeting_id:f.m,request_id:'synthetic-asr-proof',status:'succeeded',binding_version:'synthetic',sample_count:480000,points:5,usage_id:real,created_at:at,finished_at:at});
 f.addUsage(f.student,{model:'kaka-asr',modality:'asr',source:'openai-compatible-asr',points:5,input_tokens:0,output_tokens:0,detail:JSON.stringify({mode:'asr-transcription',sample_count:480000,price_per_minute:10})});
 run(f.db,'UPDATE asr_config SET price_per_minute=20');
 run(f.db,"DELETE FROM platform_settings WHERE key='billing.points_per_yuan'");
 const d=data(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&model=kaka-asr'));
 assert.equal(d.summary.historical_rate_known_rows,1);assert.equal(d.summary.historical_rate_unknown_rows,1);
 assert.equal(d.rows.find(x=>x.usage_id===real).current_tariff_points_estimate,10);
 assert.equal(d.summary.recorded_points,10);assert.equal(d.summary.current_points_per_yuan,null);assert.equal(d.summary.budget_estimate_fen,null);assert.equal(d.summary.vendor_actual_cost,null);
 assert.equal(JSON.stringify(d).includes('private provider details'),false);
 err(await f.call(f.admin,'dataset=ai_usage&from=2026-02-30&to=2026-03-01'),400,'invalid_report_query');
 err(await f.call(f.admin,'dataset=ai_usage&from=2026-01-01&to=2027-01-01'),400,'invalid_report_query');
});
test('explicit 10,000-row export cap is enforced; same-day pagination remains sorted by stable IDs',async t=>{
 const f=await fixture(t),insert=f.db.prepare('INSERT INTO usage_records(org_id,user_id,meeting_id,model,modality,input_tokens,output_tokens,points,source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
 f.db.exec('BEGIN');for(let i=0;i<10001;i++)insert.run(f.a,f.student.id,f.m,f.model,'chat',1,1,1,'demo',at);f.db.exec('COMMIT');
 const p=data(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&page=1&page_size=2')),q=data(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&page=2&page_size=2'));
 assert.equal(p.total,10001);assert.equal(p.summary.recorded_points,10001);assert.ok(p.rows[1].usage_id>q.rows[0].usage_id);
 err(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&format=csv',ROOT+'/export'),409,'report_limit');
});

test('voice dialogue uses the original input duration for the new tariff without changing actual usage',async t=>{
 const f=await fixture(t);
 const usage={model:'kaka-realtime',modality:'realtime',source:'custom-speech',points:3,input_tokens:0,output_tokens:0,
   detail:JSON.stringify({mode:'voice-dialogue',sample_count:16001,price_per_minute:120,voice:'private-voice'})};
 const id=f.addUsage(f.teacher,usage);
 f.addUsage(f.teacher,usage);
 insertRow(f.db,'voice_dialogue_requests',{org_id:f.a,user_id:f.teacher.id,request_id:'synthetic-receipt',
   status:'succeeded',sample_count:16001,points:3,usage_id:id,created_at:at,finished_at:at});
 run(f.db,"UPDATE ai_models SET price_per_call=60 WHERE name='kaka-realtime'");
 const d=data(await f.call(f.admin,'dataset=ai_usage&'+RANGE+'&model=kaka-realtime'));
 assert.equal(d.summary.historical_rate_known_rows,1);
 assert.equal(d.summary.estimate_unknown_rows,1);
 assert.equal(d.rows.find(x=>x.usage_id===id).current_tariff_points_estimate,2);
 assert.equal(d.summary.recorded_points,6);
 assert.equal(JSON.stringify(d).includes('private-voice'),false);
});
