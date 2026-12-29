// Application-level signed update checking, local monotonic state and legacy
// offline metadata projection. This module never downloads an artifact or
// installs/opens anything. No account identifier/token is accepted or stored.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {TextDecoder}=require('node:util');
const {compareStableVersions,parseStrictJson,validateUpdateTrust,fetchSignedUpdate}=require('./signed-update.cjs');

const PRODUCT='cn.kakamaker.desktop',CHANNEL='stable',STATE_DIR='signed-update-state';
const CODES=Object.freeze({
  invalid_update_request:'更新检查不接受地址、文件或其他参数。',
  invalid_update_trust:'安装包中的签名更新信任配置无效，未访问更新源。',
  invalid_update_version:'当前版本或更新版本不是有效稳定版本。',
  invalid_update_metadata:'更新源返回的签名元数据格式无效。',
  update_signature_invalid:'更新签名无效，已拒绝该版本。',
  update_identity_mismatch:'签名更新元数据与当前应用或平台不匹配，已拒绝。',
  update_expired:'更新元数据已过期或有效时间异常。',
  update_replay:'更新元数据早于已核验记录或序号内容冲突，已拒绝。',
  update_transport_failed:'无法安全连接签名更新源，请稍后手动重试。',
  update_too_large:'更新元数据超出安全大小限制。',
  update_state_invalid:'本机更新核验记录损坏或不安全，暂不能继续检查；请联系管理员。',
  update_state_busy:'另一个更新检查正在保存核验记录，请稍后手动重试。',
  update_state_write_failed:'无法安全保存本机更新核验记录，未提供下载信息。',
  update_unavailable:'无法完成可信签名更新检查，请稍后手动重试。',
});
const fail=(code)=>{const e=Error(CODES[code]||CODES.update_unavailable);e.code=code;throw e;};
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function errorResult(currentVersion,error){
  const code=typeof error==='string'?error:error?.code;
  const safe=has(CODES,code)?code:'update_unavailable';
  return {status:'error',signed:false,current_version:currentVersion,code:safe,message:CODES[safe]};
}
function readFileBounded(file,max,{privateFile=false,missing=false,code='update_state_invalid'}={}){
  let st;
  try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT'&&missing)return null;fail(code);}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>max||
     (privateFile&&process.platform!=='win32'&&((st.mode&0o077)!==0||typeof process.getuid==='function'&&st.uid!==process.getuid())))fail(code);
  let fd;
  try{
    fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    const same=s=>s.isFile()&&s.nlink===1&&s.dev===st.dev&&s.ino===st.ino&&s.size===st.size&&s.mtimeMs===st.mtimeMs&&s.ctimeMs===st.ctimeMs;
    if(!same(fs.fstatSync(fd)))fail(code);
    const b=Buffer.alloc(st.size);let at=0;
    while(at<b.length){const n=fs.readSync(fd,b,at,b.length-at,at);if(n<=0)fail(code);at+=n;}
    if(!same(fs.fstatSync(fd))||!same(fs.lstatSync(file)))fail(code);
    return new TextDecoder('utf-8',{fatal:true}).decode(b);
  }catch{fail(code);}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function notesOnly(notes){
  return Array.isArray(notes)?notes.filter(n=>typeof n==='string'&&n.length>0&&n.length<=2000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(n)).slice(0,20):[];
}
function offlineUpdateInfo({files=[],currentVersion}={}){
  const base={status:'offline',signed:false,current_version:currentVersion,version:currentVersion,has_update:false,notes:[],channel:CHANNEL};
  for(const file of files){
    try{
      const text=readFileBounded(file,128*1024,{missing:true,code:'invalid_update_metadata'});if(text===null)continue;
      const info=JSON.parse(text),cmp=compareStableVersions(info?.version,currentVersion);
      if(info?.channel!==undefined&&info.channel!==CHANNEL)continue;
      return {...base,version:info.version,has_update:cmp>0,notes:notesOnly(info.notes)};
    }catch{/* invalid legacy metadata is simply not an update claim */}
  }
  return base;
}
function bundledTrust({isPackaged,resourcesPath,platform,arch,productId}){
  if(!isPackaged)return null;
  if(typeof resourcesPath!=='string'||!path.isAbsolute(resourcesPath))fail('invalid_update_trust');
  const file=path.join(resourcesPath,'update-trust.json'),text=readFileBounded(file,32*1024,{missing:true,code:'invalid_update_trust'});
  if(text===null)return null;
  try{return validateUpdateTrust(parseStrictJson(text),{platform,arch,productId,channel:CHANNEL});}
  catch{fail('invalid_update_trust');}
}
// Retain a high-water mark per product/target/channel/key ID; an origin or
// public-key edit with the same ID must not reset an already verified state.
// A deliberate key-ID rotation has its own namespace and still compares the
// installed application version. No credential or key material is persisted.
function namespace(trust){return crypto.createHash('sha256').update(JSON.stringify([trust.product_id,trust.channel,trust.platform,trust.arch,trust.key_id])).digest('hex');}
function privateDir(root,{create=true}={}){
  try{
    const rootStat=fs.lstatSync(root);if(!rootStat.isDirectory()||rootStat.isSymbolicLink())fail('update_state_invalid');
    const anchor=fs.realpathSync.native(root),dir=path.join(anchor,STATE_DIR);
    if(create)try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
    const st=fs.lstatSync(dir);
    if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(dir)!==dir||
       (process.platform!=='win32'&&((st.mode&0o077)!==0||typeof process.getuid==='function'&&st.uid!==process.getuid())))fail('update_state_invalid');
    return {dir,dev:st.dev,ino:st.ino};
  }catch{fail('update_state_invalid');}
}
function checkedPrior(p){
  try{
    if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).sort().join(',')!=='digest,sequence,version'||
       !Number.isSafeInteger(p.sequence)||p.sequence<1||typeof p.digest!=='string'||!/^[a-f0-9]{64}$/.test(p.digest))fail('update_state_invalid');
    compareStableVersions(p.version,p.version);
    return {sequence:p.sequence,version:p.version,digest:p.digest};
  }catch{fail('update_state_invalid');}
}
const encodePrior=prior=>JSON.stringify({schema:1,sequence:prior.sequence,version:prior.version,digest:prior.digest})+'\n';
function readPrior(filename){
  const text=readFileBounded(filename,1024,{privateFile:true,missing:true});
  if(text===null)return null;
  if(process.platform==='win32'&&!fs.readdirSync(path.dirname(filename)).includes(path.basename(filename)))fail('update_state_invalid');
  try{
    const p=JSON.parse(text);
    if(!p||p.schema!==1||Object.keys(p).sort().join(',')!=='digest,schema,sequence,version')fail('update_state_invalid');
    const prior=checkedPrior({sequence:p.sequence,version:p.version,digest:p.digest});
    // We write exactly this canonical record. Extra/duplicate keys, modified
    // ordering or malformed encodings are never treated as an absent pin.
    if(encodePrior(prior)!==text)fail('update_state_invalid');
    return prior;
  }catch{fail('update_state_invalid');}
}
const samePrior=(a,b)=>a&&b&&a.sequence===b.sequence&&a.version===b.version&&a.digest===b.digest;
function ensureAdvance(old,next){
  if(!old)return;
  if(!next||next.sequence<old.sequence||compareStableVersions(next.version,old.version)<0||
     next.sequence===old.sequence&&!samePrior(old,next))fail('update_replay');
}
function syncDir(dir){
  if(process.platform==='win32')return;
  const fd=fs.openSync(dir,fs.constants.O_RDONLY);
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function commitPrior(filename,observed,next){
  // Across independently launched app processes this short-lived exclusive
  // lock covers re-read, compare and atomic commit. Never automatically
  // steal an unknown/stale lock (a crash may require administrator review).
  const dir=path.dirname(filename),lock=filename+'.lock',tmp=filename+'.tmp-'+crypto.randomBytes(12).toString('hex');
  let lockFd,tmpFd,lockStat;
  try{lockFd=fs.openSync(lock,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);lockStat=fs.fstatSync(lockFd);}
  catch(e){if(lockFd!==undefined)fs.closeSync(lockFd);fail(e.code==='EEXIST'?'update_state_busy':'update_state_write_failed');}
  try{
    const current=readPrior(filename);
    if(observed){try{ensureAdvance(observed,current);}catch{fail('update_state_invalid');}}
    ensureAdvance(current,next);
    if(samePrior(current,next))return next;
    tmpFd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL,0o600);
    fs.writeFileSync(tmpFd,encodePrior(next),'utf8');fs.fsyncSync(tmpFd);fs.closeSync(tmpFd);tmpFd=undefined;
    fs.renameSync(tmp,filename);syncDir(dir);
    const actual=readPrior(filename);if(!samePrior(actual,next))fail('update_state_invalid');
    return next;
  }catch(e){if(has(CODES,e?.code))throw e;fail('update_state_write_failed');}
  finally{
    if(tmpFd!==undefined)try{fs.closeSync(tmpFd);}catch{}
    try{fs.rmSync(tmp,{force:true});}catch{}
    try{fs.closeSync(lockFd);}catch{}
    try{const now=fs.lstatSync(lock);if(now.isFile()&&!now.isSymbolicLink()&&now.ino===lockStat.ino&&now.dev===lockStat.dev)fs.unlinkSync(lock);}catch{}
  }
}
function createUpdateClient({isPackaged,userData,resourcesPath,currentVersion,platform=process.platform,arch=process.arch,productId=PRODUCT,fetchImpl,now}={}){
  let pending=null;
  const memory=new Map(); // app-global release data only, never any account state
  async function run(){
    const current=currentVersion();
    try{
      const trust=bundledTrust({isPackaged:isPackaged(),resourcesPath:resourcesPath(),platform,arch,productId});
      if(!trust)return {status:'not_configured',signed:false,current_version:current,message:'当前安装包尚未配置可信签名更新源。'};
      compareStableVersions(current,current); // reject unstable/invalid version before network
      const id=namespace(trust),storage=privateDir(userData()),file=path.join(storage.dir,id+'.json'),observed=readPrior(file);
      const held=memory.get(id);
      if(held?.persisted){try{ensureAdvance(held.persisted,observed);}catch{fail('update_state_invalid');}}
      let prior=observed;
      if(held?.verified){
        if(!prior||held.verified.sequence>prior.sequence){ensureAdvance(prior,held.verified);prior=held.verified;}
        else ensureAdvance(held.verified,prior);
      }
      const result=await fetchSignedUpdate({trust,currentVersion:current,prior,...(fetchImpl?{fetchImpl}:{}),...(now?{now:now()}: {})});
      const next=checkedPrior(result?.prior);
      if(result.version!==next.version||result.sequence!==next.sequence||
         result.product_id!==trust.product_id||result.channel!==trust.channel||result.platform!==trust.platform||result.arch!==trust.arch)fail('invalid_update_metadata');
      const cmp=compareStableVersions(next.version,current);
      if(cmp<0||result.available!==(cmp>0))fail('update_replay');
      ensureAdvance(prior,next);
      // Remember the verified high water even if persistence fails; never
      // disclose any artifact until the persistent pin succeeds.
      memory.set(id,{verified:next,persisted:observed});
      const fresh=privateDir(userData(),{create:false});
      if(fresh.dir!==storage.dir||fresh.dev!==storage.dev||fresh.ino!==storage.ino)fail('update_state_invalid');
      const committed=commitPrior(file,observed,next);
      memory.set(id,{verified:committed,persisted:committed});
      return {status:cmp>0?'update_available':'current',signed:true,current_version:current,version:next.version,channel:trust.channel,sequence:next.sequence,
        issued_at:result.issued_at,expires_at:result.expires_at,notes:result.notes,
        artifact:{name:result.artifact.name,url:result.artifact.url,bytes:result.artifact.bytes,sha256:result.artifact.sha256}};
    }catch(e){return errorResult(current,e);}
  }
  return Object.freeze({check(){
    if(pending)return pending;
    pending=run().finally(()=>{pending=null;});return pending;
  }});
}
module.exports={createUpdateClient,offlineUpdateInfo,errorResult};
