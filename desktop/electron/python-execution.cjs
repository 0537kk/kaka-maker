// Local Python launch policy, exact source pinning and process supervision.
// The teaching runner is a restricted interpreter, not an OS sandbox.
// Native mode is deliberately unrestricted Python for explicitly confirmed
// adult-role use; process-group/timeout/output limits do not sandbox it.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const {TextDecoder}=require('node:util');
const EDUCATION_LIMITS=Object.freeze({sourceLimitBytes:16*1024,timeoutMs:30_000,outputLimitBytes:64*1024});
const NATIVE_LIMITS=Object.freeze({sourceLimitBytes:2*1024*1024,timeoutMs:120_000,outputLimitBytes:256*1024});
const MAX_INPUT_BYTES=4096,MAX_INPUT_LINES=256,MAX_TOTAL_INPUT_BYTES=256*MAX_INPUT_BYTES;
const runError=(message,code='run_invalid')=>Object.assign(new Error(message),{code});
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
function readBoundedSource(filename,maxBytes){
  const before=fs.lstatSync(filename);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw runError('仅允许普通文件，不支持软链接、硬链接或特殊文件。','source_unsafe');
  if(!Number.isSafeInteger(before.size)||before.size<0||before.size>maxBytes)throw runError('文件超过当前运行或编辑模式的源码大小限制。','source_too_large');
  const fd=fs.openSync(filename,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const same=st=>st.isFile()&&st.nlink===1&&st.dev===before.dev&&st.ino===before.ino&&st.size===before.size&&st.mtimeMs===before.mtimeMs&&st.ctimeMs===before.ctimeMs;
    if(!same(fs.fstatSync(fd)))throw runError('源码文件已发生变化，请重新打开。','source_changed');
    const bytes=Buffer.alloc(before.size);
    let offset=0;
    while(offset<bytes.length){const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(n<=0)throw runError('源码文件已发生变化，请重新打开。','source_changed');offset+=n;}
    if(!same(fs.fstatSync(fd))||!same(fs.lstatSync(filename)))throw runError('源码文件已发生变化，请重新打开。','source_changed');
    return {bytes,hash:hash(bytes),size:bytes.length};
  }finally{fs.closeSync(fd);}
}
// Only adult-mode confirmation may use this launcher. The selected source
// bytes, rather than whatever might replace the saved pathname before Python
// opens it, are compiled. Normal __file__, argv, cwd and project imports work.
// It intentionally does not restrict imported modules or OS access.
const NATIVE_LAUNCHER=[
  'import sys, os, json, types',
  'filename = sys.argv[1]',
  'frame = json.loads(sys.stdin.readline())',
  'source = frame["source"]',
  'sys.argv = [filename]',
  'sys.path.insert(0, os.path.dirname(filename))',
  'main = types.ModuleType("__main__")',
  'main.__file__ = filename',
  'main.__package__ = None',
  'main.__spec__ = None',
  'sys.modules["__main__"] = main',
  'exec(compile(source, filename, "exec"), main.__dict__, main.__dict__)',
].join('\n');
function buildPythonLaunch({mode,source,runner,filename}){
  if(!Buffer.isBuffer(source)||source.length<1)throw runError('当前 Python 文件为空。','source_invalid');
  let decoded;try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(source);}catch{throw runError('Python 仅支持编辑器可核对的 UTF-8 文本源码。','source_invalid');}
  if(mode==='education'){
    if(source.length>EDUCATION_LIMITS.sourceLimitBytes)throw runError('教学 Python 源码最多 16 KiB。','source_too_large');
    if(typeof runner!=='string'||!runner.trim()||Buffer.byteLength(runner,'utf8')>128*1024)throw runError('内置教学解释器不可用，不会改为完整 Python。','runner_unavailable');
    if(process.platform==='win32'&&runner.length+(runner.match(/[\\"]/g)||[]).length+1024>32767)throw runError('内置教学解释器超出此平台安全启动长度，不会改为完整 Python。','runner_unavailable');
    const frame=JSON.stringify({source:decoded})+'\n';
    if(Buffer.byteLength(frame,'utf8')>128*1024)throw runError('教学 Python 源码帧超出限制。','source_too_large');
    return {args:['-I','-S','-B','-u','-c',runner],frame,limits:EDUCATION_LIMITS};
  }
  if(mode==='native'){
    if(source.length>NATIVE_LIMITS.sourceLimitBytes||typeof filename!=='string'||!path.isAbsolute(filename))throw runError('完整 Python 源码或文件路径超出限制。','source_invalid');
    return {args:['-P','-B','-u','-c',NATIVE_LAUNCHER,filename],frame:JSON.stringify({source:decoded})+'\n',limits:NATIVE_LIMITS};
  }
  throw runError('不支持该 Python 运行模式。');
}
function minimalPythonEnv({mode,home,tmp,sitePaths=[],platform=process.platform,systemRoot}){
  const win=platform==='win32',sys=win&&typeof systemRoot==='string'&&path.win32.isAbsolute(systemRoot)?systemRoot:null;
  const env={PATH:win?(sys?path.win32.join(sys,'System32')+';'+sys:''):'/usr/bin:/bin:/usr/sbin:/sbin',
    HOME:home,TMPDIR:tmp,TMP:tmp,TEMP:tmp,LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8',TERM:'dumb',NO_COLOR:'1'};
  if(win){env.USERPROFILE=home;if(sys){env.SystemRoot=sys;env.WINDIR=sys;}}
  if(mode==='native'){
    env.PYTHONIOENCODING='utf-8';env.PYTHONUTF8='1';env.PYTHONUNBUFFERED='1';env.PYTHONDONTWRITEBYTECODE='1';env.PYTHONNOUSERSITE='1';
    // Only the verified installed runtime's package paths, never the ambient
    // PYTHONPATH. Education mode receives neither these nor any credentials.
    if(sitePaths.length&&sitePaths.every(p=>typeof p==='string'&&path.isAbsolute(p)&&!p.includes(path.delimiter)))env.PYTHONPATH=sitePaths.join(path.delimiter);
  }
  return env;
}
function boundedText(text,left){
  if(left<=0)return '';
  if(Buffer.byteLength(text,'utf8')<=left)return text;
  let bytes=0,result='';for(const ch of text){const n=Buffer.byteLength(ch,'utf8');if(bytes+n>left)break;result+=ch;bytes+=n;}return result;
}
class ManagedPythonRun{
  constructor({child,group=false,limits,onEvent=()=>{},onFinish=()=>{}}){
    this.child=child;this.group=Boolean(group&&process.platform!=='win32'&&Number.isSafeInteger(child.pid)&&child.pid>1);
    this.limits=limits;this.onEvent=onEvent;this.onFinish=onFinish;
    this.startedAt=Date.now();this.reason=null;this.final=false;this.closed=false;this.stopping=false;
    this.outputBytes=0;this.emittedBytes=0;this.inputs=0;this.inputBytes=0;this.inputBusy=false;
    this.decoders={stdout:new StringDecoder('utf8'),stderr:new StringDecoder('utf8')};
    this.done=new Promise(resolve=>{this.resolveDone=resolve;});
    child.stdout.on('data',buffer=>this._output('stdout',buffer));
    child.stderr.on('data',buffer=>this._output('stderr',buffer));
    child.stdin.on('error',()=>{}); // early script exits can legitimately close the pipe
    child.on('error',()=>{this.spawnError=true;});
    child.once('exit',()=>{
      // A normal native child may leave descendants sharing its group.
      // Stop this owned group before waiting for stdio close.
      if(this.group&&this._groupAlive())this._terminateSignals();
    });
    child.once('close',(code,signal)=>{this.closed=true;this.exitCode=code;this.signal=signal;this._completeWhenDrained();});
  }
  _event(e){try{this.onEvent(e);}catch{}}
  _groupAlive(){
    if(!this.group)return false;
    try{process.kill(-this.child.pid,0);return true;}
    catch(e){return e.code!=='ESRCH';}
  }
  _signal(signal){
    if(this.group){
      try{process.kill(-this.child.pid,signal);return;}catch{/* direct owned child, if still alive */}
    }
    if(this.child.exitCode==null&&this.child.signalCode==null)try{this.child.kill(signal);}catch{/* must await real exit */}
  }
  _terminateSignals(){
    this._signal('SIGTERM');
    if(!this.forceTimer){this.forceTimer=setTimeout(()=>{this.forceTimer=null;if(!this.final)this._signal('SIGKILL');},900);}
  }
  _emitText(stream,text){
    const out=boundedText(text,this.limits.outputLimitBytes-this.emittedBytes);
    if(out){this.emittedBytes+=Buffer.byteLength(out,'utf8');this._event({type:'output',stream,text:out});}
  }
  _output(stream,buffer){
    if(this.final||this.stopping)return;
    if(!Buffer.isBuffer(buffer))buffer=Buffer.from(buffer);
    const n=Math.max(0,Math.min(buffer.length,this.limits.outputLimitBytes-this.outputBytes));
    this.outputBytes+=n;
    if(n)this._emitText(stream,this.decoders[stream].write(buffer.subarray(0,n)));
    if(n<buffer.length||this.outputBytes>=this.limits.outputLimitBytes||this.emittedBytes>=this.limits.outputLimitBytes){
      // Kill, not just hide extra terminal text.
      void this.stop('output_limit');
    }
  }
  start(frame){
    this.wallTimer=setTimeout(()=>void this.stop('timeout'),this.limits.timeoutMs);
    if(frame)try{this.child.stdin.write(frame,'utf8',()=>{});}catch{/* child close gives truthful exit */}
  }
  async writeInput(text){
    if(this.final||this.stopping||this.inputBusy||this.child.stdin.destroyed)return {ok:false,code:'run_not_accepting_input',error:'程序已停止或暂时无法接收输入。'};
    if(typeof text!=='string'||/[\r\n\0]/.test(text)||Buffer.byteLength(text,'utf8')>MAX_INPUT_BYTES)
      return {ok:false,code:'input_limit',error:'每次只输入一行（最多 4096 字节）。'};
    const bytes=Buffer.byteLength(text,'utf8');
    if(this.inputs>=MAX_INPUT_LINES||this.inputBytes+bytes>MAX_TOTAL_INPUT_BYTES)return {ok:false,code:'input_limit',error:'本次运行输入次数或总量已达上限。'};
    this.inputs++;this.inputBytes+=bytes;this.inputBusy=true;
    const write=new Promise(resolve=>{
      try{this.child.stdin.write(text+'\n','utf8',error=>resolve(!error));}catch{resolve(false);}
    });
    let accepted=false;
    try{accepted=await Promise.race([write,this.done.then(()=>false)]);}
    finally{this.inputBusy=false;}
    return accepted&&!this.stopping&&!this.final?{ok:true}:{ok:false,code:'run_not_accepting_input',error:'程序已停止或未接收输入。'};
  }
  _completeWhenDrained(){
    if(this.final||!this.closed)return;
    if(this._groupAlive()){
      // Do not release the project's execution/write lock while a normal
      // descendant in the owned POSIX process group can still modify files.
      this._terminateSignals();
      if(!this.pollTimer){this.pollTimer=setTimeout(()=>{this.pollTimer=null;this._completeWhenDrained();},80);this.pollTimer.unref?.();}
      return;
    }
    this.final=true;
    clearTimeout(this.wallTimer);clearTimeout(this.forceTimer);clearTimeout(this.pollTimer);
    if(!this.stopping)for(const [stream,decoder] of Object.entries(this.decoders))this._emitText(stream,decoder.end());
    const reason=this.reason||'exit';
    const evt={type:this.spawnError?'error':'exit',...(this.spawnError?{message:'无法启动本机 Python 解释器。'}:{}),
      code:Number.isInteger(this.exitCode)?this.exitCode:null,signal:this.signal||null,reason,
      stopped:reason!=='exit',timedOut:reason==='timeout',limitExceeded:reason==='output_limit',durationMs:Date.now()-this.startedAt,outputBytes:this.emittedBytes};
    try{this.onFinish(evt);}finally{this.resolveDone(evt);}
  }
  async stop(reason='stopped'){
    if(this.final)return {ok:true,alreadyExited:true};
    if(!this.stopping){this.stopping=true;this.reason=reason;clearTimeout(this.wallTimer);}
    this._terminateSignals();
    // A failed/timeout kill is not proof of exit. Keep the controller and
    // process record until OS close and group drain are confirmed.
    let deadline;
    const result=await Promise.race([this.done.then(()=>({ok:true})),new Promise(resolve=>{deadline=setTimeout(()=>resolve({ok:false,code:'run_exit_unconfirmed',error:'尚无法确认 Python 进程退出，请稍后再停止；其他写入暂不可进行。'}),5000);})]);
    clearTimeout(deadline);
    if(!result.ok)this._event({type:'warning',code:result.code,message:result.error});
    return result;
  }
}
module.exports={EDUCATION_LIMITS,NATIVE_LIMITS,MAX_INPUT_BYTES,readBoundedSource,buildPythonLaunch,minimalPythonEnv,ManagedPythonRun};
