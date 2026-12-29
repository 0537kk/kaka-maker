// Platform contracts shared by the Windows builder and bootstrapper.  Legacy
// macOS manifests are accepted for their original target only; new Windows
// archives use a deliberately small, bounded USTAR subset.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const zlib=require('node:zlib');
const crypto=require('node:crypto');
const {TextDecoder}=require('node:util');
const MAX_ARCHIVE_BYTES=4*1024**3,MAX_EXPANDED_BYTES=8*1024**3,MAX_ENTRIES=100000;
const HASH=/^[a-f0-9]{64}$/;
const COMMON_CHECKS=['engine/hermes_cli/web_server.py','engine/tui_gateway/server.py','engine/kaka/hermes_local_model.py','engine/kaka/kaka_engine.py','engine/kaka/extra_templates.py','engine/kaka/templates.py','engine/kaka/home/SOUL.md'];
const fail=(message)=>{throw Error(message);};
function runtimeTarget(platform=process.platform,arch=process.arch){
  const win=platform==='win32'&&arch==='x64',mac=platform==='darwin'&&arch==='arm64';
  if(!win&&!mac)fail('此桌面版本不支持当前运行环境平台或架构。');
  const engineRoot='engine',python=win?'runtime/python/python.exe':'runtime/python/bin/python3.12',
    sitePackages=win?'engine/.venv/Lib/site-packages':'engine/.venv/lib/python3.12/site-packages';
  return {platform,arch,engineRoot,python,sitePackages,criticalPaths:[...COMMON_CHECKS,sitePackages+'/fastapi/__init__.py',sitePackages+'/uvicorn/__init__.py',python,...(win?['runtime/python/python312.dll']:[])]};
}
const pathKey=v=>v.normalize('NFC').toUpperCase();
function isWindowsPathComponent(name){
  // Windows also reserves superscript 1/2/3 on COM/LPT device names.  Reject
  // possible DOS short-name aliases before path.resolve or filesystem access.
  return typeof name==='string'&&name.length>0&&name.length<=255&&Buffer.byteLength(name,'utf8')<=765&&name!=='.'&&name!=='..'&&
    !/[\x00-\x1f\x7f\\/:*?"<>|\ufffd]/.test(name)&&!/[ .]$/.test(name)&&
    !/^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(name)&&!/~\d+(?:\.|$)/i.test(name);
}
const managedName=name=>['META.JSON','CHATS.JSON'].includes(pathKey(name));
function safeProjectRelative(rel,{platform=process.platform}={}){
  const raw=String(rel??'').replace(/\\/g,'/');
  if(!raw||raw.length>200||raw.includes('\0'))fail('非法的文件名');
  if(platform==='win32'){
    const parts=raw.split('/');
    if(!parts.every(isWindowsPathComponent)||path.win32.isAbsolute(raw))fail('Windows 文件名包含不安全路径、设备名或别名');
    if(managedName(parts[0]))fail('这个文件由咔咔创客管理');
    return raw;
  }
  const norm=path.posix.normalize(raw.trim());
  if(norm==='.'||norm==='..'||norm.startsWith('/')||norm.startsWith('../')||norm.includes('/../')||!norm)fail('文件不能越出当前项目目录');
  if(managedName(norm.split('/')[0]))fail('这个文件由咔咔创客管理');
  return norm;
}
function runtimeRel(name,{windows=false}={}){
  if(typeof name!=='string'||name.length<1||Buffer.byteLength(name)>1024||name.includes('\\')||name.includes('\0'))fail('运行环境清单路径非法');
  const parts=name.split('/');
  if(!parts.length||!['engine','runtime'].includes(parts[0])||parts.some(x=>!x||x==='.'||x==='..'||(windows&&!isWindowsPathComponent(x))))fail('运行环境清单路径非法');
  return name;
}
function validateRuntimeManifest(m,{platform=process.platform,arch=process.arch}={}){
  const t=runtimeTarget(platform,arch),win=platform==='win32';
  if(!m||typeof m!=='object'||m.schema!==(win?2:1))fail('运行时清单版本或目标平台不受支持');
  if(win?(m.platform!==platform||m.arch!==arch||typeof m.pythonVersion!=='string'||!/^3\.12\.(?:0|[1-9]\d{0,3})$/.test(m.pythonVersion)):
     ((m.platform!==undefined&&m.platform!==platform)||(m.arch!==undefined&&m.arch!==arch)))fail('运行时清单平台、架构或 Python 版本不匹配');
  if(m.engineRoot!==t.engineRoot||m.python!==t.python||m.sitePackages!==t.sitePackages)fail('运行时清单布局与当前平台不匹配');
  for(const v of [m.runtimeVersion,m.engineVersion])if(typeof v!=='string'||!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).test(v))fail('运行时清单版本字段无效');
  const a=m.archive;
  if(!a||typeof a.file!=='string'||!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.tar\.gz$/).test(a.file)||(win?!a.file.endsWith('-win32-x64.tar.gz'):a.file.includes('win32'))||
     !Number.isSafeInteger(a.bytes)||a.bytes<1||a.bytes>MAX_ARCHIVE_BYTES||typeof a.sha256!=='string'||!HASH.test(a.sha256))fail('运行时清单归档信息无效');
  if(!Array.isArray(m.checks)||!m.checks.length||m.checks.length>2048)fail('运行时清单缺少完整性校验信息');
  const seen=new Set(),exact=new Set();
  for(const c of m.checks){
    if(!c||typeof c.path!=='string'||!Number.isSafeInteger(c.bytes)||c.bytes<1||c.bytes>MAX_EXPANDED_BYTES||typeof c.sha256!=='string'||!HASH.test(c.sha256))fail('运行时清单校验信息无效');
    runtimeRel(c.path,{windows:win});const key=pathKey(c.path);
    if(seen.has(key))fail('运行时清单含重复路径');seen.add(key);exact.add(c.path);
  }
  if(!t.criticalPaths.every(p=>exact.has(p)))fail('运行时清单缺少当前平台关键文件');
  return m;
}
function assertPe64(file){
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<88)fail('Windows 运行环境缺少普通 PE64 文件');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const actual=fs.fstatSync(fd),first=Buffer.alloc(64);
    if(!actual.isFile()||actual.ino!==st.ino||actual.dev!==st.dev||actual.size!==st.size||actual.nlink!==1||fs.readSync(fd,first,0,64,0)!==64||first.toString('ascii',0,2)!=='MZ')fail('Windows PE64 文件格式无效');
    const offset=first.readUInt32LE(60),header=Buffer.alloc(26);
    if(offset<64||offset>1024*1024||offset+26>st.size||fs.readSync(fd,header,0,26,offset)!==26||
       !header.subarray(0,4).equals(Buffer.from([80,69,0,0]))||header.readUInt16LE(4)!==0x8664||
       header.readUInt16LE(20)<2||offset+24+header.readUInt16LE(20)>st.size||
       !(header.readUInt16LE(22)&0x0002)||header.readUInt16LE(24)!==0x20b)fail('Windows 运行环境必须为 x64 PE32+ 文件');
    return true;
  }finally{fs.closeSync(fd);}
}
function systemTarPath({platform=process.platform,systemRoot,override,isPackaged=false}={}){
  // Developer overrides are absolute only. Packaged builds never trust KAKA_TAR.
  if(!isPackaged&&override){
    const p=platform==='win32'?path.win32:path.posix;
    if(!p.isAbsolute(override)||(platform==='win32'&&!/^[A-Za-z]:\\/.test(override)))fail('开发运行时 tar 必须为绝对本机路径');
    return override;
  }
  if(platform==='win32'){
    if(typeof systemRoot!=='string'||!(/^[A-Za-z]:\\[^/]+$/).test(systemRoot)||path.win32.normalize(systemRoot)!==systemRoot||
       !systemRoot.slice(3).split('\\').every(isWindowsPathComponent))fail('找不到可信的 Windows 系统目录');
    return path.win32.join(systemRoot,'System32','tar.exe');
  }
  return '/usr/bin/tar';
}
const completePythonAllowed=(platform=process.platform)=>platform!=='win32';
const utf8=new TextDecoder('utf-8',{fatal:true});
const allZero=b=>!b.some(x=>x!==0);
function fieldText(field){
  let i=field.indexOf(0);if(i<0)i=field.length;
  if(!allZero(field.subarray(i)))fail('USTAR 路径字段含无效尾随数据');
  try{return utf8.decode(field.subarray(0,i));}catch{fail('USTAR 路径不是有效 UTF-8');}
}
function octal(field){
  const raw=field.toString('latin1');
  if(!/^[ ]*[0-7]+[\0 ]*$/.test(raw))fail('USTAR 数字字段无效');
  const n=Number.parseInt(raw.trim().replace(/\0+.*$/,''),8);
  if(!Number.isSafeInteger(n)||n<0)fail('USTAR 数字超出上限');
  return n;
}
function preflightHeader(h){
  const expected=octal(h.subarray(148,156));let sum=0;
  for(let i=0;i<512;i++)sum+=i>=148&&i<156?32:h[i];
  if(sum!==expected||!h.subarray(257,263).equals(Buffer.from('ustar\0'))||h.toString('ascii',263,265)!=='00')fail('仅支持校验有效的 USTAR 归档');
  const type=h[156]; // NUL/ASCII 0 regular, ASCII 5 directory.
  if(type!==0&&type!==48&&type!==53)fail('Windows 运行环境归档不得包含链接、扩展头或特殊文件');
  if(!allZero(h.subarray(157,257)))fail('USTAR 普通文件不能含链接目标');
  const mode=octal(h.subarray(100,108));if(mode>0o777)fail('USTAR 文件权限位无效');
  const file=type!==53,size=octal(h.subarray(124,136));
  if(!file&&size!==0)fail('USTAR 目录不能带数据');
  const name=fieldText(h.subarray(0,100)),prefix=fieldText(h.subarray(345,500));
  const full=(prefix?prefix+'/':'')+name;
  const rel=(!file&&full.endsWith('/'))?full.slice(0,-1):full;
  runtimeRel(rel,{windows:true});
  if((rel==='engine'||rel==='runtime')&&file)fail('运行环境根必须为目录');
  return {rel,file,size};
}
// Parse the complete decompressed stream before invoking system tar.  Skip
// file payloads in chunks, validate each header and padding, and remember only
// bounded path identities. No extraction, links or unbounded buffers here.
async function preflightRuntimeArchive(archivePath,{platform=process.platform,arch=process.arch,maxEntries=MAX_ENTRIES,maxBytes=MAX_EXPANDED_BYTES,signal}={}){
  runtimeTarget(platform,arch);
  if(platform!=='win32')fail('严格 USTAR 预检仅用于新 Windows 归档');
  const st=fs.lstatSync(archivePath);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>MAX_ARCHIVE_BYTES)fail('运行环境归档文件无效或超限');
  const entryLimit=Math.min(MAX_ENTRIES,maxEntries),byteLimit=Math.min(MAX_EXPANDED_BYTES,maxBytes);
  if(!Number.isSafeInteger(entryLimit)||entryLimit<1||!Number.isSafeInteger(byteLimit)||byteLimit<1)fail('归档安全预算无效');
  let entries=0,fileCount=0,totalBytes=0,expanded=0,zeroBlocks=0,remain=0,padding=0,header=Buffer.alloc(512),headBytes=0;
  const seen=new Map();
  const track=(rel,file)=>{
    const parts=rel.split('/');
    for(let i=1;i<=parts.length;i++){
      const exact=parts.slice(0,i).join('/'),key=pathKey(exact),last=i===parts.length,old=seen.get(key);
      if(old&&(old.exact!==exact||(last&&old.explicit)||(!last&&old.file)||(last&&file)))fail('USTAR 包含重复、大小写冲突或文件/目录冲突路径');
      if(!old)seen.set(key,{exact,file:last&&file,explicit:last});
      else if(last)old.explicit=true;
      if(seen.size>entryLimit)fail('USTAR 路径条目超出上限');
    }
  };
  const input=fs.createReadStream(archivePath,{flags:fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)}),gunzip=zlib.createGunzip();
  const abort=()=>gunzip.destroy(Error('已取消运行环境归档预检'));
  input.once('error',e=>gunzip.destroy(e));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  input.pipe(gunzip);
  try{
    for await(const chunk of gunzip){
      expanded+=chunk.length;
      // Headers, individual padding and final tar block overhang are bounded.
      if(expanded>byteLimit+entryLimit*1024+1024*1024)fail('USTAR 解压内容超出安全上限');
      let at=0;
      while(at<chunk.length){
        if(remain){const n=Math.min(remain,chunk.length-at);remain-=n;at+=n;continue;}
        if(padding){const n=Math.min(padding,chunk.length-at);if(!allZero(chunk.subarray(at,at+n)))fail('USTAR 文件填充数据无效');padding-=n;at+=n;continue;}
        const n=Math.min(512-headBytes,chunk.length-at);chunk.copy(header,headBytes,at,at+n);headBytes+=n;at+=n;
        if(headBytes!==512)continue;
        headBytes=0;
        if(allZero(header)){zeroBlocks++;continue;}
        if(zeroBlocks)fail('USTAR 结束标记后含额外归档数据');
        const e=preflightHeader(header);entries++;if(entries>entryLimit)fail('USTAR 归档条目超出上限');
        track(e.rel,e.file);
        if(e.file){fileCount++;totalBytes+=e.size;if(totalBytes>byteLimit)fail('USTAR 文件内容超出安全上限');remain=e.size;padding=(512-e.size%512)%512;}
      }
    }
    if(headBytes||remain||padding||zeroBlocks<2||!fileCount||!seen.has('ENGINE')||!seen.has('RUNTIME'))fail('USTAR 归档不完整或缺少运行环境根');
    return {entries,fileCount,totalBytes,expandedBytes:expanded};
  }finally{signal?.removeEventListener('abort',abort);input.destroy();gunzip.destroy();}
}
function directoryExists(p){
  try{const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())fail('运行环境目录不是普通目录');return true;}
  catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function activateRuntimeDirectory(staging,active,{rename=fs.renameSync}={}){
  // Same-volume rename: never delete the previous usable tree before the new
  // verified tree is active. Even if rollback cannot rename (e.g. OS lock),
  // preserve the backup explicitly rather than deleting the old environment.
  if(path.dirname(path.resolve(staging))!==path.dirname(path.resolve(active))||!directoryExists(staging))fail('运行环境临时目录与正式目录应位于同一父目录');
  const old=directoryExists(active),backup=active+'.kaka-previous-'+crypto.randomBytes(8).toString('hex');
  if(old){if(directoryExists(backup))fail('运行环境备份目录已存在');rename(active,backup);}
  try{rename(staging,active);}
  catch(e){
    if(old){try{rename(backup,active);}catch{fail('新运行环境激活失败；旧环境仍保留在同目录备份，需人工恢复。');}}
    throw e;
  }
  if(old){try{fs.rmSync(backup,{recursive:true,force:true});}catch{/* locked old DLL: retain verified prior environment */}}
}
module.exports={runtimeTarget,validateRuntimeManifest,preflightRuntimeArchive,assertPe64,safeProjectRelative,isWindowsPathComponent,systemTarPath,activateRuntimeDirectory,completePythonAllowed,MAX_ARCHIVE_BYTES,MAX_EXPANDED_BYTES,MAX_ENTRIES};
