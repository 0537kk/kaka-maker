import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawn,spawnSync} from 'node:child_process';
const require=createRequire(import.meta.url);
const py=spawnSync('which',['python3'],{encoding:'utf8'}).stdout?.trim();
const fixtureDir=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-python-runner-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
test('受限启动只信任内置runner+隔离flags+stdin源码，环境无继承凭据、PYTHONPATH或用户文件路径',()=>{
 const {buildPythonLaunch,minimalPythonEnv,EDUCATION_LIMITS}=require('../electron/python-execution.cjs');
 const source=Buffer.from('print("合成")'),runner='print("trusted fixture")';
 const launch=buildPythonLaunch({mode:'education',source,runner,filename:'/private/user/test.py'});
 assert.deepEqual(launch.args,['-I','-S','-B','-u','-c',runner]);assert.deepEqual(JSON.parse(launch.frame),{source:source.toString('utf8')});
 const env=minimalPythonEnv({mode:'education',home:'/account/empty-home',tmp:'/account/tmp',sitePaths:['/unsafe/site'],platform:'darwin'});
 for(const secret of ['PYTHONPATH','OPENAI_API_KEY','KAKA_GATEWAY_TOKEN','HOME_ORIGINAL','HTTP_PROXY','SSH_AUTH_SOCK','AWS_ACCESS_KEY_ID'])assert.equal(Object.hasOwn(env,secret),false);
 assert.equal(env.HOME,'/account/empty-home');assert.equal(env.TMPDIR,'/account/tmp');assert.equal(EDUCATION_LIMITS.timeoutMs,30000);assert.equal(EDUCATION_LIMITS.outputLimitBytes,65536);
 assert.throws(()=>buildPythonLaunch({mode:'education',source:Buffer.alloc(16385),runner,filename:'ignored'}));
 assert.throws(()=>buildPythonLaunch({mode:'education',source:Buffer.from([0xff,0xfe]),runner,filename:'ignored'}),/UTF-8/);
});
test('源文件必须是稳定普通文件，限制尺寸、hash，禁止软/硬链接',t=>{
 const {readBoundedSource}=require('../electron/python-execution.cjs');
 const dir=fixtureDir(t),file=path.join(dir,'example.py');fs.writeFileSync(file,'print(1)');
 const one=readBoundedSource(file,16);assert.equal(one.bytes.toString(),'print(1)');assert.match(one.hash,/^[a-f0-9]{64}$/);
 fs.writeFileSync(file,'print(2)');assert.notEqual(readBoundedSource(file,16).hash,one.hash);assert.throws(()=>readBoundedSource(file,3));
 const linked=path.join(dir,'symlink.py');fs.symlinkSync(file,linked);assert.throws(()=>readBoundedSource(linked,16));
 const hard=path.join(dir,'hard.py');fs.linkSync(file,hard);assert.throws(()=>readBoundedSource(file,16));
});
test('完整Python明确使用固定源字节，文件被替换也不会执行不同代码，保持文件名/参数与项目cwd',{skip:!py},t=>{
 const {buildPythonLaunch,minimalPythonEnv}=require('../electron/python-execution.cjs');
 const dir=fixtureDir(t),file=path.join(dir,'example.py');
 const source=Buffer.from('import os,sys\nprint("approved source")\nprint(__file__)\nprint(sys.argv[0])\nprint(os.getcwd())\nprint(os.environ.get("KAKA_GATEWAY_TOKEN"))');
 fs.writeFileSync(file,'print("WRONG SOURCE")');
 const launch=buildPythonLaunch({mode:'native',source,filename:file});
 const r=spawnSync(py,launch.args,{input:launch.frame,cwd:dir,env:minimalPythonEnv({mode:'native',home:dir,tmp:dir,sitePaths:[],platform:'darwin'}),encoding:'utf8',timeout:5000});
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/approved source/);assert.doesNotMatch(r.stdout,/WRONG SOURCE/);assert.ok(r.stdout.includes(file));assert.ok(r.stdout.includes(dir));assert.match(r.stdout,/None/);
});
test('真实子进程独立超时和输出上限：不截断后任其继续，而是确认停止后才释放执行',async t=>{
 const {ManagedPythonRun}=require('../electron/python-execution.cjs');
 const dir=fixtureDir(t);
 async function exercise(script,limits){
   const child=spawn(process.execPath,['-e',script],{cwd:dir,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});
   t.after(()=>{if(child.exitCode===null&&child.signalCode===null)try{child.kill('SIGKILL');}catch{}});
   const output=[],events=[];let complete;
   const done=new Promise(r=>complete=r);
   const controller=new ManagedPythonRun({child,group:process.platform!=='win32',limits,onEvent:e=>{events.push(e);if(e.type==='output')output.push(e.text);},onFinish:complete});
   controller.start('');
   const final=await done;
   assert.ok(child.exitCode!==null||child.signalCode!==null,'真实子进程必须已退出');
   assert.ok(Buffer.byteLength(output.join(''),'utf8')<=limits.outputLimitBytes);
   assert.equal(controller.final,true);
   return final;
 }
 const timeout=await exercise('setInterval(()=>{},1000)',{timeoutMs:120,outputLimitBytes:4096});assert.equal(timeout.reason,'timeout');assert.equal(timeout.timedOut,true);
 const output=await exercise('setInterval(()=>process.stdout.write("界".repeat(4096)),0)',{timeoutMs:2000,outputLimitBytes:8192});assert.equal(output.reason,'output_limit');assert.equal(output.limitExceeded,true);
});
