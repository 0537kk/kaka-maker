// Public runtime archives are served only from a trusted, configured mirror,
// not from paths reached through a symlink or another inode selected after stat.
import fs from 'node:fs';
import path from 'node:path';
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
export function openRuntimeFile(runtimeDir,rel){
  if(typeof rel!=='string'||rel!==path.basename(rel)||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(rel)||rel.includes('..'))return null;
  let fd;
  try{
    const root=fs.lstatSync(runtimeDir);
    if(!root.isDirectory()||root.isSymbolicLink())return null;
    const realRoot=fs.realpathSync(runtimeDir),abs=path.join(realRoot,rel),st=fs.lstatSync(abs);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||fs.realpathSync(abs)!==abs)return null;
    // On Windows these POSIX open flags may not be supported; the pre/post
    // lstat, realpath and descriptor identity checks still apply.
    const flags=fs.constants.O_RDONLY|(process.platform==='win32'?0:((fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0)));
    fd=fs.openSync(abs,flags);
    const opened=fs.fstatSync(fd),after=fs.lstatSync(abs);
    if(!opened.isFile()||opened.nlink!==1||!after.isFile()||after.nlink!==1||!sameFile(st,opened)||!sameFile(opened,after)||
       fs.realpathSync(abs)!==abs||fs.realpathSync(runtimeDir)!==realRoot||!sameFile(root,fs.lstatSync(runtimeDir)))return null;
    const result={stat:opened,stream:fs.createReadStream(abs,{fd,autoClose:true})};
    fd=undefined;return result;
  }catch{return null;}
  finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{}}
}
