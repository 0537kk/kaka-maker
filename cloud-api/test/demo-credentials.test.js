import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync,fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {openDb,row,insertRow,run} from '../src/db.js';
import {seedDatabase} from '../src/seed.js';
import {prepareInitialUsers} from '../src/bootstrap.js';
import {hashPassword,verifyPassword,validNewPassword,isUnsafeProductionPassword,signToken} from '../src/auth.js';
import {buildApp} from '../src/app.js';

const stock='KakaDevOnlyFixture!2026',white='WhiteLabelDemoOnly123',phone='13800000099';
const seedCli=fileURLToPath(new URL('../src/seed.js',import.meta.url));
const serverCli=fileURLToPath(new URL('../src/server.js',import.meta.url));
const temp=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-demo-security-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function envFor(t,values){
 const prior=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));
 for(const [k,v] of Object.entries(values)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
 t.after(()=>{for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
}
function childEnv(dir,mode){
 const env={...process.env,KAKA_DATA_DIR:dir,KAKA_DB:path.join(dir,'fixture.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),
  KAKA_TRUST_PROXY:'false',KAKA_SMS_MODE:'disabled',KAKA_PAYMENT_MODE:'disabled',KAKA_WXPAY_REFUNDS_ENABLED:'false',KAKA_GUARDIAN_ENABLED:'false',KAKA_DEMO_ACCOUNTS_ENABLED:'false'};
 if(mode===undefined)delete env.NODE_ENV;else env.NODE_ENV=mode;delete env.KAKA_TRUSTED_PROXY_CIDRS;return env;
}
const runSeed=(dir,mode,args=['--force'])=>spawnSync(process.execPath,[seedCli,...args],{encoding:'utf8',env:childEnv(dir,mode),timeout:15000});
const productionGuard=e=>e?.code==='seed_production_forbidden';

test('production seedDatabase fails before any database call or cloud write even for existing database',t=>{
 const root=temp(t),cloud=path.join(root,'cloud'),db=openDb(path.join(root,'db.sqlite'));t.after(()=>db.close());
 envFor(t,{NODE_ENV:'production'});
 assert.throws(()=>seedDatabase(db,cloud),productionGuard);
 assert.equal(row(db,'SELECT COUNT(*) n FROM users').n,0);assert.equal(fs.existsSync(cloud),false);
 insertRow(db,'users',{phone:'13911112222',name:'Synthetic admin',role:'platform_admin',org_id:null,password_hash:hashPassword('fixture'),status:'active'});
 assert.throws(()=>seedDatabase(db,cloud),productionGuard);
 let touched=0;const sentinel={prepare(){touched++;throw new Error('database must not be touched');}};
 assert.throws(()=>seedDatabase(sentinel,cloud),productionGuard);assert.equal(touched,0);
});
test('production and unset/non-development seed --force refuse before deleting, writing or opening any database/cloud file',async t=>{
 for(const mode of ['production',undefined,'staging'])await t.test(String(mode),sub=>{
  const dir=temp(sub),dbFile=path.join(dir,'fixture.sqlite'),cloud=path.join(dir,'cloud'),sentinel=path.join(cloud,'private-fixture.txt');
  const db=new DatabaseSync(dbFile);db.exec("CREATE TABLE fixture(v TEXT); INSERT INTO fixture VALUES('Synthetic untouched');");db.close();
  fs.mkdirSync(cloud);fs.writeFileSync(sentinel,'synthetic cloud bytes');fs.writeFileSync(dbFile+'-wal','synthetic WAL bytes');fs.writeFileSync(dbFile+'-shm','synthetic SHM bytes');
  const paths=[dbFile,dbFile+'-wal',dbFile+'-shm',sentinel],before=paths.map(p=>[sha(p),fs.statSync(p).ino,fs.statSync(p).mtimeMs]);const r=runSeed(dir,mode);
  assert.notEqual(r.status,0,'CLI must reject unapproved mode');
  assert.deepEqual(paths.map(p=>[sha(p),fs.statSync(p).ino,fs.statSync(p).mtimeMs]),before);
  assert.equal(fs.readdirSync(cloud).length,1);
  const parent=temp(sub),missing=path.join(parent,'not-created');const missingRun=runSeed(missing,mode);
  assert.notEqual(missingRun.status,0);assert.equal(fs.existsSync(missing),false);
 });
});
test('explicit development/test seed CLI creates only temporary synthetic demo DB, no account/password log; unknown args refuse',async t=>{
 for(const mode of ['development','test'])await t.test(mode,sub=>{
  const dir=temp(sub),r=runSeed(dir,mode);assert.equal(r.status,0,'explicit development seeding should work');
  const output=(r.stdout||'')+(r.stderr||'');assert.ok(!output.includes(stock)&&!output.includes(phone)&&!output.includes('teacher123'),'seed logs must not contain demo credentials');
  const db=new DatabaseSync(path.join(dir,'fixture.sqlite'));sub.after(()=>db.close());
  const u=db.prepare('SELECT * FROM users WHERE phone=?').get(phone);assert.ok(u,'new synthetic special demo account exists');assert.equal(u.role,'platform_admin');assert.ok(verifyPassword(stock,u.password_hash));
  const before=sha(path.join(dir,'fixture.sqlite')),unknown=runSeed(dir,mode,['--force','--unknown']);assert.notEqual(unknown.status,0);assert.equal(sha(path.join(dir,'fixture.sqlite')),before);
 });
});
test('demo-status is public fixed minimal boolean, only explicit development/test flag enables it, production and unset never disclose accounts',async t=>{
 const dir=temp(t),db=openDb(path.join(dir,'fixture.sqlite'));envFor(t,{NODE_ENV:'test',KAKA_DEMO_ACCOUNTS_ENABLED:undefined,KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});t.after(async()=>{await app.close();db.close();});
 for(const [mode,flag,enabled] of [['development','true',true],['test','true',true],['development','false',false],['test',undefined,false],['production','true',false],[undefined,'true',false],['staging','true',false],['test','1',false]]){
  if(mode===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=mode;if(flag===undefined)delete process.env.KAKA_DEMO_ACCOUNTS_ENABLED;else process.env.KAKA_DEMO_ACCOUNTS_ENABLED=flag;
  const r=await app.inject({method:'GET',url:'/api/auth/demo-status'});assert.equal(r.statusCode,200);assert.deepEqual(r.json(),{data:{enabled}});assert.match(r.headers['cache-control'],/no-store/i);
 }
});
test('new stock and white-label synthetic demo passwords case-insensitively denied for production new passwords, verified login, and first admin bootstrap',async t=>{
 const dir=temp(t),db=openDb(path.join(dir,'fixture.sqlite'));envFor(t,{NODE_ENV:'test',KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex')});
 const userId=insertRow(db,'users',{phone:'13955558888',name:'Synthetic demo',role:'platform_admin',org_id:null,password_hash:hashPassword(stock),status:'active'});
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});t.after(async()=>{await app.close();db.close();});
 const login=password=>app.inject({method:'POST',url:'/api/auth/login',payload:{account:'13955558888',password}});
 assert.equal((await login(stock)).statusCode,200);
 process.env.NODE_ENV='production';
 for(const password of [stock,stock.toUpperCase(),white,white.toLowerCase()]){
  assert.equal(isUnsafeProductionPassword(password),true);assert.equal(validNewPassword(password),false);
  run(db,'UPDATE users SET password_hash=? WHERE id=?',[hashPassword(password),userId]);
  const r=await login(password);assert.equal(r.statusCode,403);assert.equal(r.json().error.code,'unsafe_password');
  const malformed=await login([password]);assert.notEqual(malformed.statusCode,200);
 }
 assert.equal(validNewPassword('Strong-Synthetic-NotDemo!42'),true);
 const fresh=openDb(path.join(dir,'new.sqlite'));t.after(()=>fresh.close());
 for(const password of [stock,stock.toUpperCase(),white]){
  assert.throws(()=>prepareInitialUsers(fresh,path.join(dir,'newcloud'),{env:{NODE_ENV:'production',KAKA_BOOTSTRAP_ADMIN_PHONE:'13955559999',KAKA_BOOTSTRAP_ADMIN_PASSWORD:password}}),/密码/);
  assert.equal(row(fresh,'SELECT COUNT(*) n FROM users').n,0);
 }
 assert.equal(prepareInitialUsers(fresh,path.join(dir,'newcloud'),{env:{NODE_ENV:'production',KAKA_BOOTSTRAP_ADMIN_PHONE:'13955559999',KAKA_BOOTSTRAP_ADMIN_PASSWORD:'Strong-Synthetic-NotDemo!42'}}).bootstrapped,true);
});
test('known legacy weak digest remains on denylist without plaintext historical credentials',async()=>{
 const p=await import('../src/demo-credentials.js');
 assert.equal(p.isDeniedLegacyPasswordDigest('d3e31e7335be40406e745368b8920debed91fef97ef5b0e3bd3790da29c39405'),true);assert.equal(p.isDeniedLegacyPasswordDigest('f'.repeat(64)),false);
 assert.equal(p.isDeniedLegacyPasswordDigest(''),false);
});
test('real isolated server initial demo startup emits no account/password and IPC only after its own successful listen',async t=>{
 const dir=temp(t),env={...childEnv(dir,'development'),PORT:'0',HOST:'127.0.0.1'};
 const child=fork(serverCli,[],{env,stdio:['ignore','pipe','pipe','ipc']});let output='';
 child.stdout.on('data',b=>{output+=b.toString()});child.stderr.on('data',b=>{output+=b.toString()});
 const closed=new Promise(resolve=>child.once('exit',resolve));t.after(async()=>{if(child.exitCode===null&&!child.killed)child.kill('SIGTERM');await closed;});
 const msg=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('missing listening IPC acknowledgement')),5000);
  child.once('message',value=>{clearTimeout(timer);resolve(value);});child.once('exit',()=>{clearTimeout(timer);reject(new Error('server exited before listen'))});
 });
 assert.equal(msg.type,'kaka-cloud-listening');assert.ok(Number.isSafeInteger(msg.port)&&msg.port>0);assert.equal(msg.pid,child.pid);
 child.kill('SIGTERM');await closed;
 assert.ok(!output.includes(stock)&&!output.includes(phone)&&!output.includes('teacher123'),'startup logs must not disclose demo credentials');
});

test('direct server without explicit production/development/test rejects before creating database or listening',async t=>{
 for(const mode of [undefined,'staging'])await t.test(String(mode),sub=>{
  const parent=temp(sub),never=path.join(parent,'must-not-exist');
  const env={...childEnv(never,mode),PORT:'0',HOST:'127.0.0.1'};
  const r=spawnSync(process.execPath,[serverCli],{env,encoding:'utf8',timeout:2000});
  assert.notEqual(r.status,0);assert.equal(r.error?.code,undefined,'invalid mode must exit without waiting for a server');
  assert.match(r.stderr,/server_environment_forbidden/);assert.equal(fs.existsSync(never),false);
 });
});
