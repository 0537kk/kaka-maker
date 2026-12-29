import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const startSource=fileURLToPath(new URL('../start.mjs',import.meta.url));
const serverSource=`
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
const port=Number(process.env.PORT), cwd=process.cwd(), parent=path.dirname(cwd);
fs.writeFileSync(path.join(parent,'seen.json'),JSON.stringify({
  pid:process.pid,mode:process.env.NODE_ENV,host:process.env.HOST,port,
  demo:process.env.KAKA_DEMO_ACCOUNTS_ENABLED,payment:process.env.KAKA_PAYMENT_MODE,
  sms:process.env.KAKA_SMS_MODE,refunds:process.env.KAKA_WXPAY_REFUNDS_ENABLED,
  data:process.env.KAKA_DATA_DIR,db:process.env.KAKA_DB
}));
const server=net.createServer(s=>s.end('HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\nOK'));
server.on('error',()=>process.exit(3));
server.listen(port,'127.0.0.1',()=>{
  if(process.connected)process.send({type:'kaka-cloud-listening',port:server.address().port,pid:process.pid});
});
process.on('SIGTERM',()=>server.close(()=>process.exit(0)));
`;
function fixture(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-start-test-'));
  fs.mkdirSync(path.join(root,'scripts'));
  fs.mkdirSync(path.join(root,'cloud-api','src'),{recursive:true});
  fs.mkdirSync(path.join(root,'cloud-api','node_modules','fastify'),{recursive:true});
  fs.mkdirSync(path.join(root,'admin-web','dist'),{recursive:true});
  fs.writeFileSync(path.join(root,'admin-web','dist','index.html'),'test');
  fs.copyFileSync(startSource,path.join(root,'scripts','start.mjs'));
  fs.writeFileSync(path.join(root,'cloud-api','src','server.js'),serverSource);
  fs.writeFileSync(path.join(root,'cloud-api','package.json'),'{"type":"module"}');
  t.after(async()=>{
    const seen=path.join(root,'seen.json');
    if(fs.existsSync(seen)){
      const {pid}=JSON.parse(fs.readFileSync(seen,'utf8'));
      try{process.kill(pid,'SIGTERM')}catch{}
      for(let i=0;i<30;i++){
        try{process.kill(pid,0)}catch{break}
        await new Promise(resolve=>setTimeout(resolve,20));
      }
    }
    fs.rmSync(root,{recursive:true,force:true});
  });
  return {root,run:path.join(root,'.run'),seen:path.join(root,'seen.json'),
    data:path.join(root,'cloud-api','data'),script:path.join(root,'scripts','start.mjs')};
}
async function listen(t,reply='OK'){
  let connections=0; const sockets=new Set();
  const server=net.createServer(socket=>{
    connections++; sockets.add(socket); socket.once('close',()=>sockets.delete(socket)); socket.resume();
    socket.on('error',()=>{});
    socket.end('HTTP/1.1 200 OK\r\nContent-Length: '+Buffer.byteLength(reply)+'\r\nConnection: close\r\n\r\n'+reply);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const port=server.address().port;
  const close=()=>new Promise(resolve=>{for(const socket of sockets)socket.destroy();server.close(resolve)});
  t?.after(close);
  return {port,connections:()=>connections,close};
}
async function freePort(){
  const listener=await listen(null);
  await listener.close();
  return listener.port;
}
async function run(f,env={}){
  return await new Promise((resolve,reject)=>{
    // No inherited application config or credentials, only synthetic env.
    const child=spawn(process.execPath,[f.script],{cwd:f.root,env:{PATH:process.env.PATH,HOME:f.root,...env},stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('synthetic launch timed out'))},22000);
    child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    child.once('error',error=>{clearTimeout(timer);reject(error)});
    child.once('exit',code=>{clearTimeout(timer);resolve({code,stdout,stderr})});
  });
}
function refused(f,result){
  assert.notEqual(result.code,0,'must refuse');
  assert.equal(fs.existsSync(f.run),false,'no run files before refusal');
  assert.equal(fs.existsSync(f.seen),false,'must not spawn child');
}
test('production and unsupported modes refuse before contacting a listener or writing',async t=>{
  const f=fixture(t),server=await listen(t,'TEST_SENTINEL_BODY');
  for(const mode of ['production','test','staging','Development']){
    const result=await run(f,{PORT:String(server.port),NODE_ENV:mode});
    refused(f,result);
    assert.equal(server.connections(),0);
    assert.equal((result.stdout+result.stderr).includes('TEST_SENTINEL_BODY'),false);
  }
});
test('invalid ports are rejected before creating run state',async t=>{
  const f=fixture(t);
  const result=await run(f,{PORT:'invalid-port',NODE_ENV:'development'});
  refused(f,result);
});
test('occupied loopback port refuses without probing or killing an existing service',async t=>{
  const f=fixture(t),server=await listen(t,'TEST_SENTINEL_BODY');
  const data=path.join(f.root,'must-not-create');
  const result=await run(f,{PORT:String(server.port),NODE_ENV:'development',KAKA_DATA_DIR:data});
  refused(f,result);
  assert.equal(fs.existsSync(data),false,'no development marker/data creation when occupied');
  assert.equal(server.connections(),0);
  assert.equal((result.stdout+result.stderr).includes('TEST_SENTINEL_BODY'),false);
});
test('data-root symlink, custom DB outside root, and ambiguous paths fail closed',async t=>{
  const f=fixture(t),target=path.join(f.root,'target'),port=await freePort();
  fs.mkdirSync(target,{mode:0o700});
  fs.writeFileSync(path.join(target,'production-synthetic.sqlite'),'private marker');
  fs.symlinkSync(target,f.data,'dir');
  refused(f,await run(f,{PORT:String(port)}));
  fs.unlinkSync(f.data);
  const data=path.join(f.root,'custom-data');
  fs.mkdirSync(data,{mode:0o700});
  refused(f,await run(f,{PORT:String(port),KAKA_DATA_DIR:data,KAKA_DB:path.join(target,'production-synthetic.sqlite')}));
  refused(f,await run(f,{PORT:String(port),KAKA_DATA_DIR:data+'/../custom-data'}));
  assert.equal(fs.readFileSync(path.join(target,'production-synthetic.sqlite'),'utf8'),'private marker');
});
test('linked DB sidecars, nested cloud files and run paths fail closed',async t=>{
  const f=fixture(t),port=await freePort(),target=path.join(f.root,'unrelated');
  fs.writeFileSync(target,'must remain');
  fs.mkdirSync(path.join(f.data,'cloud','sub'),{recursive:true});
  for(const name of ['kaka.sqlite','kaka.sqlite-wal','kaka.sqlite-shm','kaka.sqlite-journal','cloud/sub/asset']){
    const bad=path.join(f.data,name);
    fs.linkSync(target,bad);
    refused(f,await run(f,{PORT:String(port)}));
    fs.unlinkSync(bad);
    fs.symlinkSync(target,bad);
    refused(f,await run(f,{PORT:String(port)}));
    fs.unlinkSync(bad);
  }
  fs.symlinkSync(path.dirname(target),f.run,'dir');
  const result=await run(f,{PORT:String(port)});
  assert.notEqual(result.code,0);
  assert.equal(fs.existsSync(f.seen),false);
  assert.equal(fs.readFileSync(target,'utf8'),'must remain');
});
test('explicit nonempty external data without dev marker is never adopted',async t=>{
  const f=fixture(t),port=await freePort(),data=path.join(f.root,'external-like-data');
  fs.mkdirSync(data,{mode:0o700});fs.writeFileSync(path.join(data,'kaka.sqlite'),'synthetic existing data');
  refused(f,await run(f,{PORT:String(port),KAKA_DATA_DIR:data}));
  assert.deepEqual(fs.readdirSync(data),['kaka.sqlite']);
});
test('own listening child receives only explicit dev mode and disabled real payment/SMS',async t=>{
  const f=fixture(t),port=await freePort(),data=path.join(f.root,'fresh-dev-data');
  const result=await run(f,{PORT:String(port),KAKA_DATA_DIR:data,
    KAKA_PAYMENT_MODE:'wechat',KAKA_SMS_MODE:'tencent',KAKA_WXPAY_REFUNDS_ENABLED:'true'});
  assert.equal(result.code,0,'own synthetic IPC listener may start');
  const seen=JSON.parse(fs.readFileSync(f.seen,'utf8'));
  assert.equal(seen.mode,'development');assert.equal(seen.host,'127.0.0.1');
  assert.equal(seen.port,port);assert.equal(seen.demo,'true');assert.equal(seen.payment,'disabled');
  assert.equal(seen.sms,'disabled');assert.equal(seen.refunds,'false');
  assert.equal(seen.data,data);assert.equal(seen.db,path.join(data,'kaka.sqlite'));
  assert.equal(fs.readFileSync(path.join(f.run,'cloud.pid'),'utf8'),String(seen.pid));
  assert.equal(fs.existsSync(path.join(data,'.kaka-dev-data-identity.json')),true);
  assert.equal(/(?<!\d)1\d{10}(?!\d)|\b(?:password|密码)\s*[:：/]/i.test(result.stdout+result.stderr),false,'no plaintext credentials');
});
test('default ordinary existing developer data retains compatibility',async t=>{
  const f=fixture(t),port=await freePort();
  fs.mkdirSync(f.data,{recursive:true});
  fs.writeFileSync(path.join(f.data,'kaka.sqlite'),'synthetic existing default data');
  const result=await run(f,{PORT:String(port),NODE_ENV:'development'});
  assert.equal(result.code,0);
  assert.equal(fs.readFileSync(path.join(f.data,'kaka.sqlite'),'utf8'),'synthetic existing default data');
  assert.equal(JSON.parse(fs.readFileSync(f.seen,'utf8')).demo,'true');
});

test('a development marker from another checkout does not authorize adopting data',async t=>{
  const f=fixture(t),port=await freePort(),data=path.join(f.root,'owned-dev');
  const first=await run(f,{PORT:String(port),KAKA_DATA_DIR:data});
  assert.equal(first.code,0);
  const other=fixture(t);
  const result=await run(other,{PORT:String(await freePort()),KAKA_DATA_DIR:data});
  refused(other,result);
  assert.equal(fs.existsSync(path.join(data,'.kaka-dev-data-identity.json')),true);
});
test('readiness with another pid is not accepted even with a healthy real listener',async t=>{
  const f=fixture(t),port=await freePort();
  fs.writeFileSync(path.join(f.root,'cloud-api','src','server.js'),serverSource.replace('pid:process.pid});','pid:process.pid+1});'));
  const result=await run(f,{PORT:String(port)});
  assert.notEqual(result.code,0,'only an exact child listen message can confirm launch');
  assert.equal(fs.existsSync(path.join(f.run,'cloud.pid')),false);
});
