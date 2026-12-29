
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

test('Hermes 启动端口等待和 spawn 前取消时不得启动旧子进程或覆盖配置',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-runtime-cancel-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const engine=path.join(dir,'engine'),overlay=path.join(dir,'overlay');
  fs.mkdirSync(path.join(engine,'hermes_cli'),{recursive:true});fs.mkdirSync(overlay);
  fs.writeFileSync(path.join(engine,'hermes_cli','web_server.py'),'# test fixture');
  fs.writeFileSync(path.join(overlay,'hermes_local_model.py'),'# test fixture');
  const modulePath=fileURLToPath(new URL('../electron/hermes-runtime.cjs',import.meta.url));
  const localRequire=createRequire(modulePath);
  let heldClose=null,closeCount=0;
  const spawnCalls=[];
  const netMock={createServer(){
    const srv=new EventEmitter();
    srv.unref=()=>{};srv.address=()=>({port:12345+closeCount});
    srv.listen=(_port,_host,listen)=>listen();
    srv.close=done=>{closeCount++;if(closeCount===1)heldClose=done;else done();};
    return srv;
  }};
  const spawnMock=()=>{const child=new EventEmitter();child.exitCode=null;child.kill=sig=>{child.exitCode=0;child.signalCode=sig;child.emit('exit',0,sig);};spawnCalls.push(child);return child;};
  const ctx=vm.createContext({module:{exports:{}},require:n=>n==='node:net'?netMock:n==='node:child_process'?{spawn:spawnMock}:localRequire(n),
    process:{...process,env:{}},console,Buffer,URL,setTimeout,clearTimeout,AbortSignal,fetch:async()=>({ok:true,json:async()=>({})})});
  vm.runInContext(fs.readFileSync(modulePath,'utf8'),ctx,{filename:modulePath});
  const {HermesRuntime}=ctx.module.exports;
  const create=(home,modelConfig=null)=>{
    const rt=new HermesRuntime({engineRoot:engine,overlayDir:overlay,userData:home,modelConfig});
    rt._python=()=>({cmd:'fixture-python',env:{}});
    return rt;
  };
  const firstHome=path.join(dir,'cancelled');
  const first=create(firstHome);
  const launching=first.start();
  assert.equal(typeof heldClose,'function');
  await first.shutdown();
  heldClose();const result=await launching;
  assert.equal(result.state,'stopping');assert.equal(spawnCalls.length,0);
  assert.equal(closeCount,1,'取消后不再分配第二个端口');
  assert.equal(fs.existsSync(path.join(firstHome,'hermes-home','config.yaml')),false);
  assert.equal(first.modelProcess,null);assert.equal(first.hermesProcess,null);
  // 即使同步的启动状态回调触发身份切换，也必须在 spawn 前再检查。
  const second=create(path.join(dir,'pre-spawn'),{mode:'deepseek',provider:'deepseek',id:'kaka-chat',upstreamModel:'deepseek-chat',gatewayBaseUrl:'http://127.0.0.1:8765/api/org/ai/hermes/v1',token:'fake-test-token-never-real-123456789'});
  second.onEvent=evt=>{if(evt.stage==='启动 Hermes Agent 网关')second.shutdown();};
  const prior=spawnCalls.length;
  assert.equal((await second.start()).state,'stopping');
  assert.equal(spawnCalls.length,prior);
  assert.equal(second.hermesProcess,null);
});
