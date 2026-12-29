import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {checkProductionConfig} from '../scripts/production-check.mjs';
const script=fileURLToPath(new URL('../scripts/production-check.mjs',import.meta.url));
const secret=()=>crypto.randomBytes(32).toString('hex');
const codes=r=>new Set(r.checks.map(x=>x.code));
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function fixture(t,{existing=true}={}){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'kaka-prod-check-'))),data=path.join(root,'private-data'),repo=path.join(root,'synthetic-checkout');
 fs.mkdirSync(data,{mode:0o700});fs.mkdirSync(path.join(repo,'admin-web','dist'),{recursive:true});fs.writeFileSync(path.join(repo,'admin-web','dist','index.html'),'<html>synthetic bundle</html>');
 const db=path.join(data,'kaka.sqlite');
 if(existing){const d=new DatabaseSync(db);try{d.exec("CREATE TABLE fixture(id INTEGER); PRAGMA user_version=3; INSERT INTO fixture VALUES(5)");}finally{d.close();}fs.chmodSync(db,0o600);}
 const env={NODE_ENV:'production',KAKA_DATA_DIR:data,KAKA_JWT_SECRET:secret(),KAKA_AI_ENC_KEY:secret(),HOST:'127.0.0.1',PORT:'8787',KAKA_TRUSTED_PROXY_CIDRS:'127.0.0.1/32',KAKA_SMS_MODE:'disabled',KAKA_PAYMENT_MODE:'disabled',KAKA_GUARDIAN_ENABLED:'false'};
 const check=(over={},options={})=>checkProductionConfig({env:{...env,...over},repoRoot:repo,platform:process.platform,nodeVersion:'22.17.1',sqliteBuiltin:true,...options});
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,data,repo,db,env,check};
}
function assertNoSensitive(r,values){const serialized=typeof r==='string'?r:JSON.stringify(r);for(const v of values)assert.ok(!serialized.includes(v),'Configuration value leaked');}
test('real header-only check on stopped synthetic database; no migrations, seed, WAL side effects, secret values or paths',t=>{
 const f=fixture(t),before=sha(f.db),files=fs.readdirSync(f.data).sort();
 const r=f.check();assert.equal(r.ok,true);assert.equal(r.integrations.ai_key,'configured_unverified');assert.equal(r.integrations.sms,'disabled');assert.equal(r.integrations.wechat_payment,'disabled');assert.equal(r.integrations.guardian,'disabled');assert.ok(codes(r).has('db_header_ok'));assert.ok(codes(r).has('trusted_proxy_explicit'));
 assertNoSensitive(r,[f.data,f.db,f.repo,f.env.KAKA_AI_ENC_KEY,f.env.KAKA_JWT_SECRET]);
 assert.equal(sha(f.db),before);assert.deepEqual(fs.readdirSync(f.data).sort(),files);
 const d=new DatabaseSync(f.db,{readOnly:true});try{assert.equal(d.prepare('PRAGMA user_version').get().user_version,3);assert.equal(d.prepare('SELECT COUNT(*) n FROM fixture').get().n,1);assert.equal(d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='users'").get().n,0);}finally{d.close();}
});
test('fails production mode, old runtime, weak/default JWT, wildcard binds, invalid port and unsafe trusted proxy without echoing values',t=>{
 const f=fixture(t),weak='kaka-dev-secret-change-in-production',invalidCidr='synthetic-invalid-private-input';
 const r=f.check({NODE_ENV:'development',KAKA_JWT_SECRET:weak,HOST:'0.0.0.0',PORT:'65536',KAKA_TRUST_PROXY:'true',KAKA_TRUSTED_PROXY_CIDRS:invalidCidr},{nodeVersion:'22.16.0'});
 assert.equal(r.ok,false);for(const code of ['production_mode_required','node_unsupported','jwt_secret_invalid','listen_host_unsafe','listen_port_invalid','invalid_trusted_proxy_config'])assert.ok(codes(r).has(code),code);
 assertNoSensitive(r,[weak,invalidCidr,'0.0.0.0','65536',f.root]);
 const legacy=f.check({KAKA_TRUSTED_PROXY_CIDRS:'',KAKA_TRUST_PROXY:'true'});assert.equal(legacy.ok,false);assert.ok(codes(legacy).has('invalid_trusted_proxy_config'));
 assert.equal(f.check({KAKA_TRUSTED_PROXY_CIDRS:'',KAKA_TRUST_PROXY:'false'}).ok,true);
 assert.equal(f.check({KAKA_TRUST_PROXY:'false'}).ok,false);
 assert.equal(f.check({}, {sqliteBuiltin:false}).ok,false);
});
test('absolute private data directory, no symlinks or hard links, database header is bounded and invalid DB never opened',t=>{
 const f=fixture(t),link=path.join(f.root,'alias'),bad=path.join(f.data,'invalid.sqlite'),hard=path.join(f.data,'hard.sqlite');
 fs.symlinkSync(f.data,link);assert.equal(f.check({KAKA_DATA_DIR:link}).ok,false);
 assert.equal(f.check({KAKA_DATA_DIR:'relative'}).ok,false);
 fs.chmodSync(f.data,0o755);assert.ok(codes(f.check()).has('data_dir_permissions'));fs.chmodSync(f.data,0o700);
 fs.writeFileSync(bad,'not SQLite',{mode:0o600});assert.ok(codes(f.check({KAKA_DB:bad})).has('db_header_invalid'));assert.equal(fs.readFileSync(bad,'utf8'),'not SQLite');
 fs.linkSync(f.db,hard);assert.equal(f.check({KAKA_DB:hard}).ok,false);assert.equal(f.check().ok,false);fs.unlinkSync(hard);
 fs.symlinkSync(f.db,hard);assert.equal(f.check({KAKA_DB:hard}).ok,false);fs.unlinkSync(hard);
 assert.equal(f.check({KAKA_DB:'relative.sqlite'}).ok,false);
 const ext=path.join(f.root,'dbexternal');fs.mkdirSync(ext,{mode:0o700});const extDb=path.join(ext,'custom.sqlite');fs.copyFileSync(f.db,extDb);fs.chmodSync(extDb,0o600);
 assert.equal(f.check({KAKA_DB:extDb}).ok,true);
 fs.chmodSync(ext,0o755);assert.equal(f.check({KAKA_DB:extDb}).ok,false);
});
test('only a distinct explicit new deployment flag and valid strong bootstrap inputs allow a missing database; no files created',t=>{
 const f=fixture(t,{existing:false}),phone='13999850777',password='Temp-Fixture-'+secret();
 assert.equal(f.check().ok,false);assert.ok(codes(f.check()).has('db_missing'));
 assert.equal(f.check({KAKA_BOOTSTRAP_ADMIN_PHONE:phone,KAKA_BOOTSTRAP_ADMIN_PASSWORD:password}).ok,false);
 for(const over of [{},{KAKA_BOOTSTRAP_ADMIN_PHONE:phone,KAKA_BOOTSTRAP_ADMIN_PASSWORD:'weak-password-1'},{KAKA_BOOTSTRAP_ADMIN_PHONE:'invalid',KAKA_BOOTSTRAP_ADMIN_PASSWORD:password},{KAKA_BOOTSTRAP_ADMIN_PHONE:phone,KAKA_BOOTSTRAP_ADMIN_PASSWORD:'123456789012'},{KAKA_BOOTSTRAP_ADMIN_PHONE:phone,KAKA_BOOTSTRAP_ADMIN_PASSWORD:'Password123!'}])
   assert.equal(f.check(over,{allowInitialBootstrap:true}).ok,false);
 for(const demo of ['KakaDevOnlyFixture!2026','KAKADEVONLYFIXTURE!2026','WhiteLabelDemoOnly123','whitelabeldemoonly123']){
  const rejected=f.check({KAKA_BOOTSTRAP_ADMIN_PHONE:phone,KAKA_BOOTSTRAP_ADMIN_PASSWORD:demo},{allowInitialBootstrap:true});
  assert.equal(rejected.ok,false);assert.ok(codes(rejected).has('bootstrap_invalid'));assertNoSensitive(rejected,[phone,demo]);
 }
 const good=f.check({KAKA_BOOTSTRAP_ADMIN_PHONE:phone,KAKA_BOOTSTRAP_ADMIN_PASSWORD:password},{allowInitialBootstrap:true});assert.equal(good.ok,true);assert.ok(codes(good).has('initial_bootstrap_confirmed'));assertNoSensitive(good,[phone,password,f.data]);
 assert.equal(fs.existsSync(f.db),false);assert.deepEqual(fs.readdirSync(f.data),[]);
 fs.writeFileSync(f.db,Buffer.alloc(0),{mode:0o600});assert.equal(f.check({KAKA_BOOTSTRAP_ADMIN_PHONE:phone,KAKA_BOOTSTRAP_ADMIN_PASSWORD:password},{allowInitialBootstrap:true}).ok,false);
});
test('AI key environment/file advice is fail closed for invalid configured keys and never creates a missing default key; data and log values stay private',t=>{
 const f=fixture(t),key=secret(),keyFile=path.join(f.data,'.ai-secret.key');
 const missing=f.check({KAKA_AI_ENC_KEY:undefined});assert.equal(missing.ok,true);assert.equal(missing.integrations.ai_key,'not_ready');assert.equal(fs.existsSync(keyFile),false);
 fs.writeFileSync(keyFile,key+'\n',{mode:0o600});const valid=f.check({KAKA_AI_ENC_KEY:undefined});assert.equal(valid.ok,true);assert.equal(valid.integrations.ai_key,'configured_unverified');assertNoSensitive(valid,[key,keyFile]);
 fs.chmodSync(keyFile,0o644);assert.equal(f.check({KAKA_AI_ENC_KEY:undefined}).ok,false);fs.chmodSync(keyFile,0o600);fs.writeFileSync(keyFile,'invalid-key-file-content');assert.equal(f.check({KAKA_AI_ENC_KEY:undefined}).ok,false);
 assert.equal(f.check({KAKA_AI_ENC_KEY:undefined,KAKA_AI_ENC_KEY_FILE:path.join(f.data,'does-not-exist')}).ok,false);
 assert.equal(f.check({KAKA_AI_ENC_KEY_FILE:keyFile}).ok,false);
 assert.equal(f.check({KAKA_AI_ENC_KEY:f.env.KAKA_JWT_SECRET}).ok,false);
});
test('optional providers are disabled/not_ready rather than pretending live verification; demo mode denied for production',t=>{
 const f=fixture(t),r=f.check({KAKA_SMS_MODE:'tencent',KAKA_PAYMENT_MODE:'wechat',KAKA_GUARDIAN_ENABLED:'true'});
 assert.equal(r.ok,false);for(const code of ['sms_not_ready','payment_not_ready','guardian_not_ready'])assert.equal(r.checks.find(x=>x.code===code)?.status,'error');assert.equal(r.integrations.sms,'not_ready');assert.equal(r.integrations.wechat_payment,'not_ready');assert.equal(r.integrations.guardian,'not_ready');
 assert.equal(f.check({KAKA_SMS_MODE:'dev'}).ok,false);assert.equal(f.check({KAKA_PAYMENT_MODE:'dev'}).ok,false);
 const configured=f.check({KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:secret()});assert.equal(configured.integrations.guardian,'configured_unverified');
 assert.equal(f.check({KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:f.env.KAKA_JWT_SECRET}).integrations.guardian,'not_ready');assert.equal(f.check({KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:f.env.KAKA_JWT_SECRET}).ok,false);const refund=f.check({KAKA_WXPAY_REFUNDS_ENABLED:'true'});assert.equal(refund.ok,false);assert.equal(refund.integrations.wechat_refunds,'not_ready');
 // Synthetic complete format only; neither real key exchange nor network.
 const merchant=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),provider=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 const privateFile=path.join(f.data,'merchant-test.pem'),publicFile=path.join(f.data,'platform-test.pem');
 fs.writeFileSync(privateFile,merchant.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 fs.writeFileSync(publicFile,provider.publicKey.export({type:'spki',format:'pem'}),{mode:0o600});
 const staticConfig={KAKA_SMS_MODE:'tencent',KAKA_SMS_SECRET_ID:secret(),KAKA_SMS_SECRET_KEY:secret(),KAKA_SMS_SDK_APP_ID:'1234567890',KAKA_SMS_REGION:'ap-guangzhou',KAKA_SMS_SIGN_NAME:'Synthetic fixture',KAKA_SMS_RESET_TEMPLATE_ID:'123456',KAKA_SMS_BIND_TEMPLATE_ID:'123457',KAKA_SMS_OTP_SECRET:secret(),
 KAKA_PAYMENT_MODE:'wechat',KAKA_WXPAY_APPID:'wx0123456789abcdef',KAKA_WXPAY_MCHID:'1234567890',KAKA_WXPAY_MERCHANT_SERIAL:secret(),KAKA_WXPAY_PLATFORM_KEY_ID:'PUB_KEY_ID_12345',KAKA_WXPAY_API_V3_KEY:crypto.randomBytes(16).toString('hex'),KAKA_WXPAY_NOTIFY_URL:'https://fixture.invalid/api/payments/wechat/notify',KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE:privateFile,KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE:publicFile,KAKA_WXPAY_REFUNDS_ENABLED:'true',KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:secret()};
 const full=f.check(staticConfig);assert.equal(full.ok,true);
 for(const key of ['sms','wechat_payment','wechat_refunds','guardian'])assert.equal(full.integrations[key],'configured_unverified',key);
 for(const code of ['sms_configured_unverified','payment_configured_unverified','refunds_configured_unverified','guardian_configured_unverified'])assert.equal(full.checks.find(x=>x.code===code)?.status,'warn');
 assertNoSensitive(full,[privateFile,publicFile,staticConfig.KAKA_SMS_SECRET_ID,staticConfig.KAKA_WXPAY_API_V3_KEY,staticConfig.KAKA_WXPAY_MERCHANT_SERIAL]);
 fs.rmSync(path.join(f.repo,'admin-web','dist','index.html'));assert.equal(f.check().ok,false);
});
test('CLI uses only explicit process environment, stable JSON/exit status and never echoes passed arguments or sensitive configuration',t=>{
 const f=fixture(t),marker='secret-cli-argument-do-not-echo-'+secret();
 const invoke=(args,env={})=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:f.root,...f.env,...env},timeout:10000});
 const usage=invoke([marker]);assert.equal(usage.status,2);assertNoSensitive(usage.stdout+usage.stderr,[marker,f.root,f.env.KAKA_JWT_SECRET]);assert.ok(codes(JSON.parse(usage.stdout)).has('invalid_arguments'));
 const fail=invoke([],{NODE_ENV:'development',KAKA_JWT_SECRET:marker});assert.equal(fail.status,1);assertNoSensitive(fail.stdout+fail.stderr,[marker,f.root,f.env.KAKA_AI_ENC_KEY]);assert.equal(JSON.parse(fail.stdout).ok,false);
 assert.equal(fs.existsSync(f.db+'-wal'),false);assert.equal(fs.existsSync(f.db+'-shm'),false);
});
