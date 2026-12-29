import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDb,row,rows,run,insertRow,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {hashPassword,verifyPassword,signToken} from '../src/auth.js';
import {signTencentSmsRequest} from '../src/sms-service.js';
const SEND='/api/auth/sms/send',RESET='/api/auth/password/reset',BIND='/api/auth/phone/bind',PASSWORD='Synthetic-Old-2026!',NEW='Synthetic-New-2026!';
const env={KAKA_SMS_MODE:'tencent',KAKA_SMS_SECRET_ID:'synthetic-id',KAKA_SMS_SECRET_KEY:'synthetic-secret-only',KAKA_SMS_SDK_APP_ID:'1400000000',KAKA_SMS_REGION:'ap-guangzhou',KAKA_SMS_SIGN_NAME:'Synthetic',KAKA_SMS_RESET_TEMPLATE_ID:'111111',KAKA_SMS_BIND_TEMPLATE_ID:'222222',KAKA_SMS_OTP_SECRET:'synthetic-otp-hmac-test-secret-only-32'};
const keys=[...Object.keys(env),'NODE_ENV','KAKA_JWT_SECRET'];
async function fixture(t,mode='tencent'){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-test-')),file=path.join(dir,'test.sqlite'),db=openDb(file);
 const prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]));Object.assign(process.env,env,{NODE_ENV:mode==='dev'?'test':'production',KAKA_SMS_MODE:mode,KAKA_JWT_SECRET:'synthetic-jwt-test-secret-only-32-characters'});
 const org=insertRow(db,'orgs',{name:'Synthetic',code:'SMS'}),add=(phone,role='student',status='active')=>insertRow(db,'users',{name:'Synthetic',phone,role,status,org_id:role==='platform_admin'?null:org,password_hash:hashPassword(PASSWORD)});
 const admin=add('13980000001','platform_admin'),student=add('13980000002'),other=add('13980000003'),disabled=add('13980000004','student','disabled');
 const requests=[];let behavior=null;const original=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>{
  assert.equal(String(url),'https://sms.tencentcloudapi.com/');assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
  const body=JSON.parse(opts.body);requests.push({body,headers:opts.headers});
  if(behavior)return behavior(body,opts);
  return new Response(JSON.stringify({Response:{SendStatusSet:[{Code:'Ok',PhoneNumber:body.PhoneNumberSet[0]}],RequestId:'synthetic'}}),{status:200});
 };
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 const token=id=>signToken(row(db,'SELECT * FROM users WHERE id=?',[id]));
 const call=async(method,url,payload,expected=200,auth=null,ip='127.0.0.1')=>{
  const result=await app.inject({method,url,remoteAddress:ip,headers:auth?{authorization:'Bearer '+auth}:{},...(payload===undefined?{}:{payload})});
  assert.equal(result.statusCode,expected,result.body);return {data:result.json(),headers:result.headers};
 };
 const send=(phone,extra={},auth=null,expected=200,ip='127.0.0.1')=>call('POST',SEND,{phone,purpose:'reset',...extra},expected,auth,ip);
 const poll=async(challengeId,status)=>{for(let i=0;i<100;i++){const c=row(db,'SELECT * FROM sms_challenges WHERE challenge_id=?',[challengeId]);if(c?.status===status)return c;await new Promise(r=>setTimeout(r,10));}assert.fail('challenge did not reach '+status);};
 t.after(async()=>{await app.close();globalThis.fetch=original;db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 return {db,file,org,admin,student,other,disabled,add,requests,token,call,send,poll,setBehavior:f=>{behavior=f;}};
}
test('TC3 deterministic vector matches independently calculated HMAC; SendSms 2021-01-11 headers',()=>{
 const result=signTencentSmsRequest({secretId:'synthetic-id',secretKey:'synthetic-secret-only',region:'ap-guangzhou',sdkAppId:'1400000000',signName:'Synthetic',templateId:'111111'},'13900000000','012345',1700000000);
 assert.equal(result.url,'https://sms.tencentcloudapi.com/');
 assert.equal(result.headers.Authorization,'TC3-HMAC-SHA256 Credential=synthetic-id/2023-11-14/sms/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=76d95a4b4466cf371927bc64d0d568129d854825746071820d8c2734401611bf');
 assert.equal(result.headers['X-TC-Version'],'2021-01-11');
 assert.equal(result.headers['X-TC-Action'],'SendSms');
 assert.deepEqual(JSON.parse(result.body),{PhoneNumberSet:['+8613900000000'],SmsSdkAppId:'1400000000',SignName:'Synthetic',TemplateId:'111111',TemplateParamSet:['012345']});
});
test('defaults disabled in production despite old settings, no secrets/status leakage, explicit demo only nonproduction',async t=>{
 const f=await fixture(t);delete process.env.KAKA_SMS_MODE;
 run(f.db,"INSERT OR REPLACE INTO platform_settings(key,value_json) VALUES ('sms.mode','\"tencent\"')");
 let s=(await f.call('GET','/api/auth/sms/status')).data.data;assert.equal(s.mode,'disabled');assert.equal(s.reset_available,false);
 await f.send('13980000002',{},null,503);process.env.KAKA_SMS_MODE='dev';
 await f.send('13980000002',{},null,503);
 process.env.KAKA_SMS_MODE='tencent';delete process.env.KAKA_SMS_OTP_SECRET;
 assert.equal((await f.call('GET','/api/admin/sms/status',undefined,200,f.token(f.admin))).data.data.configuration_ready,false);
 await f.call('GET','/api/admin/sms/status',undefined,403,f.token(f.student));
 await f.send('13980000002',{},null,503);
 assert.equal(f.requests.length,0);
 const text=JSON.stringify((await f.call('GET','/api/auth/sms/status')).data);
 for(const key of ['synthetic-secret-only','synthetic-id','1400000000','111111'])assert.ok(!text.includes(key));
});
test('reset production known/unknown/disabled response same; only eligible real provider mocked; OTP digest only and token revoked',async t=>{
 const f=await fixture(t);const before=f.token(f.student);
 const a=(await f.send('13980000002')).data,b=(await f.send('13980000999')).data,c=(await f.send('13980000004')).data;
 for(const value of [a,b,c]){
  assert.equal(value.ok,true);assert.equal(value.delivery,'accepted');assert.equal(value.mode,'tencent');assert.match(value.challenge_id,/^[a-f0-9]{32}$/);assert.equal(value.expires_in,300);assert.equal(value.retry_after,60);assert.equal(value.development,false);assert.ok(!('dev_code' in value));
 }
 await f.poll(a.challenge_id,'sent');assert.equal(f.requests.length,1);
 const payload=f.requests[0].body,code=payload.TemplateParamSet[0];assert.match(code,/^\d{6}$/);assert.equal(payload.TemplateId,'111111');
 assert.deepEqual(payload.PhoneNumberSet,['+8613980000002']);
 const rec=row(f.db,'SELECT * FROM sms_challenges WHERE challenge_id=?',[a.challenge_id]);
 assert.match(rec.code_digest,/^[a-f0-9]{64}$/);assert.notEqual(rec.code_digest,code);assert.notEqual(rec.phone_digest,'13980000002');
 await f.call('POST',RESET,{phone:'13980000999',challenge_id:b.challenge_id,code,new_password:NEW},400);
 await f.call('POST',RESET,{phone:'13980000002',challenge_id:a.challenge_id,code,new_password:NEW},200);
 assert.equal(verifyPassword(NEW,row(f.db,'SELECT password_hash FROM users WHERE id=?',[f.student]).password_hash),true);
 await f.call('GET','/api/auth/me',undefined,401,before);
 await f.call('POST',RESET,{phone:'13980000002',challenge_id:a.challenge_id,code,new_password:PASSWORD},400);
 assert.equal(row(f.db,'SELECT status FROM sms_challenges WHERE challenge_id=?',[a.challenge_id]).status,'used');
 assert.ok(rows(f.db,'SELECT * FROM permission_audit_logs').every(r=>!r.detail_json.includes(code)));
});
test('provider failure/redirect/unknown does not issue usable OTP, pending not consumable and no public enumeration',async t=>{
 const f=await fixture(t);
 let resolve;const delay=new Promise(r=>resolve=r);
 f.setBehavior(async(body)=>{await delay;return new Response(JSON.stringify({Response:{Error:{Code:'Failed',Message:'private provider details'}}}),{status:200});});
 const a=(await f.send('13980000002')).data;
 for(let i=0;i<50&&!f.requests.length;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(f.requests.length,1);const code=f.requests[0].body.TemplateParamSet[0];
 await f.call('POST',RESET,{phone:'13980000002',challenge_id:a.challenge_id,code,new_password:NEW},400);
 resolve();await f.poll(a.challenge_id,'failed');
 await f.call('POST',RESET,{phone:'13980000002',challenge_id:a.challenge_id,code,new_password:NEW},400);
 assert.equal(verifyPassword(PASSWORD,row(f.db,'SELECT password_hash FROM users WHERE id=?',[f.student]).password_hash),true);
});
test('persistent wrong-code attempts, expiry and resend invalidate previous OTP; send limit counts failures',async t=>{
 const f=await fixture(t,'dev');
 const a=(await f.send('13980000002')).data;assert.equal(a.delivery,'dev');assert.equal(a.development,true);assert.match(a.dev_code,/^\d{6}$/);
 const throttle=await f.send('13980000002',{},null,429);assert.match(throttle.headers['retry-after'],/^\d+$/);
 const wrong=a.dev_code==='000000'?'111111':'000000';
 for(let i=0;i<5;i++)await f.call('POST',RESET,{phone:'13980000002',challenge_id:a.challenge_id,code:wrong,new_password:NEW},400);
 assert.equal(row(f.db,'SELECT attempts FROM sms_challenges WHERE challenge_id=?',[a.challenge_id]).attempts,5);
 await f.call('POST',RESET,{phone:'13980000002',challenge_id:a.challenge_id,code:a.dev_code,new_password:NEW},400);
 run(f.db,'UPDATE sms_challenges SET created_ms=created_ms-61000 WHERE challenge_id=?',[a.challenge_id]);
 const b=(await f.send('13980000002')).data;
 run(f.db,'UPDATE sms_challenges SET expires_ms=? WHERE challenge_id=?',[Date.now()-1,b.challenge_id]);
 await f.call('POST',RESET,{phone:'13980000002',challenge_id:b.challenge_id,code:b.dev_code,new_password:NEW},400);
 run(f.db,'UPDATE sms_challenges SET created_ms=created_ms-61000 WHERE challenge_id=?',[b.challenge_id]);
 const c=(await f.send('13980000002')).data;
 await f.call('POST',RESET,{phone:'13980000002',code:c.dev_code,new_password:NEW},200); // legacy reset no explicit id uses latest only
 assert.equal(f.requests.length,0);
 await f.send('13980000009',{purpose:'login'},null,400);
});
test('bind request and consume require normal same account/current password; stolen code and target phone races fail',async t=>{
 const f=await fixture(t,'dev'),a=f.token(f.student),b=f.token(f.other),target='13980000008';
 await f.send(target,{purpose:'bind',current_password:PASSWORD},null,401);
 await f.send(target,{purpose:'bind',current_password:'wrong'},a,400);
 run(f.db,'UPDATE sms_challenges SET created_ms=created_ms-61000');
 const result=(await f.send(target,{purpose:'bind',current_password:PASSWORD},a)).data;
 await f.call('POST',BIND,{phone:target,code:result.dev_code,current_password:PASSWORD,challenge_id:result.challenge_id},400,b);
 await f.call('POST',BIND,{phone:target,code:result.dev_code,current_password:'wrong',challenge_id:result.challenge_id},400,a);
 const occupied=f.add(target);
 await f.call('POST',BIND,{phone:target,code:result.dev_code,current_password:PASSWORD,challenge_id:result.challenge_id},409,a);
 assert.equal(row(f.db,'SELECT phone FROM users WHERE id=?',[f.student]).phone,'13980000002');
 run(f.db,'DELETE FROM users WHERE id=?',[occupied]);
 run(f.db,'UPDATE sms_challenges SET created_ms=created_ms-61000');
 const fresh=(await f.send(target,{purpose:'bind',current_password:PASSWORD},a)).data;
 await f.call('POST',BIND,{phone:target,code:fresh.dev_code,current_password:PASSWORD,challenge_id:fresh.challenge_id},200,a);
 assert.equal(row(f.db,'SELECT phone FROM users WHERE id=?',[f.student]).phone,target);
 await f.call('GET','/api/auth/me',undefined,401,a);
});
test('reset challenge never transfers to a different account/phone after issuance',async t=>{
 const f=await fixture(t,'dev');
 const a=(await f.send('13980000002')).data;
 run(f.db,"UPDATE users SET phone='13980000007',token_version=token_version+1 WHERE id=?",[f.student]);
 run(f.db,"UPDATE users SET phone='13980000002',token_version=token_version+1 WHERE id=?",[f.other]);
 await f.call('POST',RESET,{phone:'13980000002',challenge_id:a.challenge_id,code:a.dev_code,new_password:NEW},400);
 assert.equal(verifyPassword(PASSWORD,row(f.db,'SELECT password_hash FROM users WHERE id=?',[f.other]).password_hash),true);
});
test('v7 migration retires old plaintext codes and preserves user rows; v8 new schema is idempotent',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sms-migrate-')),file=path.join(dir,'db.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file);const id=insertRow(db,'orgs',{name:'Preserved',code:'OLD'});
 insertRow(db,'sms_codes',{phone:'13980000099',code:'123456',purpose:'reset',expires_at:'2099-01-01',used:0});
 db.exec('PRAGMA user_version=7');db.close();db=openDb(file);
 assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT name FROM orgs WHERE id=?',[id]).name,'Preserved');
 assert.deepEqual([row(db,'SELECT code FROM sms_codes').code,row(db,'SELECT used FROM sms_codes').used],[null,1]);
 db.close();db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);db.close();
});

test('IP/global send quotas are persistent across arbitrary phone numbers; failures count and Retry-After is numeric',async t=>{
 const f=await fixture(t,'dev');
 const a=(await f.send('13980000002')).data;
 const original=row(f.db,'SELECT * FROM sms_challenges WHERE challenge_id=?',[a.challenge_id]);
 const synthetic=(i,patch={})=>insertRow(f.db,'sms_challenges',{challenge_id:i.toString(16).padStart(32,'0'),phone_digest:i.toString(16).padStart(64,'a'),ip_digest:original.ip_digest,purpose:'reset',account_id:null,account_tv:null,account_phone_digest:null,mode:'dev',code_digest:null,status:'suppressed',attempts:0,expires_ms:Date.now()+300000,created_ms:Date.now(),updated_ms:Date.now(),...patch});
 for(let i=1;i<=9;i++)synthetic(i);
 const limited=await f.send('13980000101',{},null,429);
 assert.match(limited.headers['retry-after'],/^\d+$/);
 for(let i=10;i<30;i++)synthetic(i,{ip_digest:i.toString(16).padStart(64,'b')});
 await f.send('13980000102',{},null,429,'127.0.0.2');
 run(f.db,'UPDATE sms_challenges SET created_ms=created_ms-1200000');
 for(let i=30;i<500;i++)synthetic(i,{ip_digest:i.toString(16).padStart(64,'b'),created_ms:Date.now()-1200000});
 await f.send('13980000103',{},null,429,'127.0.0.3');
 assert.equal(f.requests.length,0);
});
test('late provider success after resend cannot reactivate superseded pending challenge',async t=>{
 const f=await fixture(t);
 let release;const gate=new Promise(resolve=>release=resolve);
 f.setBehavior(async body=>{
  if(f.requests.length===1)await gate;
  return new Response(JSON.stringify({Response:{SendStatusSet:[{Code:'Ok',PhoneNumber:body.PhoneNumberSet[0]}]}}),{status:200});
 });
 const a=(await f.send('13980000002')).data;
 for(let i=0;i<100&&!f.requests.length;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(f.requests.length,1);const oldCode=f.requests[0].body.TemplateParamSet[0];
 run(f.db,'UPDATE sms_challenges SET created_ms=created_ms-61000 WHERE challenge_id=?',[a.challenge_id]);
 const b=(await f.send('13980000002')).data;await f.poll(b.challenge_id,'sent');release();
 await f.poll(a.challenge_id,'superseded');
 await f.call('POST',RESET,{phone:'13980000002',code:oldCode,challenge_id:a.challenge_id,new_password:NEW},400);
 await f.call('POST',RESET,{phone:'13980000002',code:f.requests[1].body.TemplateParamSet[0],challenge_id:b.challenge_id,new_password:NEW},200);
});
test('legacy SMS DB settings never disclose historic credentials or enable runtime, and OTP secret must be dedicated',async t=>{
 const f=await fixture(t);
 run(f.db,"INSERT INTO platform_settings(key,value_json) VALUES ('sms.secret_id','\"legacy-private-id\"')");
 const creds=f.token(f.admin),get=(await f.call('GET','/api/admin/settings',undefined,200,creds)).data;
 assert.ok(!JSON.stringify(get).includes('legacy-private-id'));
 const put=(await f.call('PUT','/api/admin/settings',{'sms.mode':'dev','sms.secret_id':'arbitrary'},200,creds)).data;
 assert.ok(!JSON.stringify(put).includes('legacy-private-id')&&!JSON.stringify(put).includes('arbitrary'));
 assert.equal((await f.call('GET','/api/auth/sms/status')).data.data.mode,'tencent');
 process.env.KAKA_SMS_OTP_SECRET=process.env.KAKA_JWT_SECRET;
 assert.equal((await f.call('GET','/api/auth/sms/status')).data.data.mode,'disabled');
});
