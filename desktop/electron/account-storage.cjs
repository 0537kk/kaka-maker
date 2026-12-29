
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {desktopAllowed}=require('./session-policy.cjs');
const {isWindowsPathComponent}=require('./runtime-platform.cjs');
const verifiedAccountStorages=new WeakSet();

function serverIdentity(apiBase){
  let u;
  try{u=new URL(String(apiBase));}catch{throw new Error('云端服务地址无效');}
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw new Error('云端服务地址无效');
  return crypto.createHash('sha256').update(u.origin+u.pathname.replace(/\/+$/,'')).digest('hex');
}
function positiveId(value){
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>0?n:null;
}
function inside(base,target){
  return target===base||target.startsWith(base+path.sep);
}
function statNoLink(file){
  let st;
  try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(st.isSymbolicLink()||(st.isFile()&&st.nlink>1))throw new Error('本机账号目录不允许软链接或硬链接');
  if(!st.isDirectory()&&!st.isFile())throw new Error('本机账号目录不允许特殊文件');
  return st;
}
function checkPath(anchor,target,{mustExist=false}={}){
  anchor=path.resolve(anchor);target=path.resolve(target);
  if(!inside(anchor,target))throw new Error('路径不能越出当前账户目录');
  const root=statNoLink(anchor);
  if(!root?.isDirectory())throw new Error('本机账号目录不存在');
  if(process.platform==='win32'&&fs.realpathSync.native(anchor)!==anchor)throw new Error('应用数据目录别名已变化');
  const parts=path.relative(anchor,target).split(path.sep).filter(Boolean);
  const windows=process.platform==='win32';
  if(windows&&!parts.every(isWindowsPathComponent))throw new Error('Windows 账号目录包含不安全的文件名');
  let cursor=anchor;
  for(let i=0;i<parts.length;i++){
    const parent=cursor;cursor=path.join(cursor,parts[i]);
    const st=statNoLink(cursor);
    if(!st){if(mustExist)throw new Error('本机账号目录或文件不存在');return target;}
    if(windows){
      // NTFS may resolve short names, case aliases or reparse points even
      // when lexical confinement succeeds. Require the exact entry name and
      // native resolved path inside the trusted account anchor.
      if(!fs.readdirSync(parent).includes(parts[i])||fs.realpathSync.native(cursor)!==cursor)throw new Error('Windows 账号目录禁止路径别名或重解析跳转');
    }
    if(i<parts.length-1&&!st.isDirectory())throw new Error('账号目录中间路径不是目录');
  }
  return target;
}
function ensureDirectory(anchor,target){
  const dest=checkPath(anchor,target);
  let cursor=anchor;
  for(const part of path.relative(anchor,dest).split(path.sep).filter(Boolean)){
    cursor=path.join(cursor,part);
    if(!statNoLink(cursor))fs.mkdirSync(cursor,{mode:0o700});
    if(!statNoLink(cursor)?.isDirectory())throw new Error('本机账号目录不是目录');
  }
  return dest;
}
function trustedAnchor(userData){
  const st=fs.lstatSync(userData);
  if(!st.isDirectory()||st.isSymbolicLink())throw new Error('应用数据目录无效');
  return process.platform==='win32'?fs.realpathSync.native(userData):fs.realpathSync(userData);
}
function accountStorage(userData,apiBase,user,org){
  if(!desktopAllowed(user,org))return null;
  const uid=positiveId(user.id),oid=positiveId(user.org_id);
  if(!uid||!oid||oid!==positiveId(org.id))return null;
  const anchor=trustedAnchor(userData);
  const root=ensureDirectory(anchor,path.join(anchor,'accounts',serverIdentity(apiBase),'org-'+oid,'user-'+uid));
  const projects=ensureDirectory(anchor,path.join(root,'projects'));
  const trash=ensureDirectory(anchor,path.join(root,'trash'));
  const runtime=ensureDirectory(anchor,path.join(root,'hermes-runtime'));
  const storage=Object.freeze({anchor,root,projects,trash,runtime});
  verifiedAccountStorages.add(storage);
  return storage;
}
function safeAccountPath(storage,target,{mustExist=false}={}){
  if(!storage)throw new Error('当前无已验证的本机账号目录');
  if(!inside(storage.root,path.resolve(target)))throw new Error('路径不能越出当前账户目录');
  checkPath(storage.anchor,storage.root,{mustExist:true});
  return checkPath(storage.anchor,target,{mustExist});
}
function assertCleanTree(storage,target){
  const start=safeAccountPath(storage,target,{mustExist:true}),stack=[start];
  while(stack.length){
    const file=safeAccountPath(storage,stack.pop(),{mustExist:true});
    if(fs.lstatSync(file).isDirectory())for(const name of fs.readdirSync(file))stack.push(path.join(file,name));
  }
  return start;
}
function anonymousRuntime(userData){
  const anchor=trustedAnchor(userData);
  const root=ensureDirectory(anchor,path.join(anchor,'anonymous-runtime'));
  return Object.freeze({anchor,root,runtime:root});
}
function legacyProjectsPresent(userData){
  try {
    const old=path.join(userData,'projects');
    const st=fs.lstatSync(old);
    return !st.isDirectory()||st.isSymbolicLink()||fs.readdirSync(old).length>0;
  }catch(e){return e.code!=='ENOENT';}
}
function isVerifiedAccountStorage(storage){return !!storage&&verifiedAccountStorages.has(storage);}
module.exports={serverIdentity,accountStorage,isVerifiedAccountStorage,safeAccountPath,assertCleanTree,anonymousRuntime,legacyProjectsPresent};
