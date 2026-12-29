import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once,EventEmitter} from 'node:events';
const require=createRequire(import.meta.url);
const {HermesRuntime}=require('../electron/hermes-runtime.cjs');

test('恢复所需 runtime shutdown 真等待子进程退出，忽略TERM时仍先回收再完成',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-checkpoint-drain-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const child=spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});console.log("ready");setInterval(()=>{},1000)'],{cwd:dir,stdio:['ignore','pipe','pipe']});
 t.after(()=>{if(child.exitCode===null&&child.signalCode===null)try{child.kill('SIGKILL');}catch{}});
 await once(child.stdout,'data');
 const runtime=new HermesRuntime({engineRoot:dir,overlayDir:dir,userData:dir});
 runtime.hermesProcess=child;
 await runtime.shutdown();
 assert.ok(child.exitCode!==null||child.signalCode!==null,'shutdown完成前必须已观察实际子进程退出');
 assert.equal(child.signalCode,'SIGKILL');
 assert.equal(runtime.hermesProcess,null);
});
test('无法确认退出时 shutdown 拒绝，保留待回收子进程供后续重试',async()=>{
 const runtime=new HermesRuntime({engineRoot:'/fixture',overlayDir:'/fixture',userData:'/fixture'});
 const child=new EventEmitter();child.exitCode=null;child.signalCode=null;child.kill=()=>false;
 runtime.hermesProcess=child;
 await assert.rejects(runtime.shutdown({exitTimeoutMs:80}),/退出/);
 child.signalCode='SIGKILL';child.emit('exit',null,'SIGKILL');
 await runtime.shutdown({exitTimeoutMs:80});
});
