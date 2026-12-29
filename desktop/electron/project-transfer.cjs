// Deliberately simple, bounded, data-only portable project format. No ZIP extraction, shell, token, chat or account metadata.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {TextDecoder}=require('node:util');
const {safeProjectRelative}=require('./runtime-platform.cjs');
const MAX_FILES=80,MAX_FILE=8*1024*1024,MAX_TOTAL=24*1024*1024,MAX_ARCHIVE=34*1024*1024;
const err=(message,code='invalid_project_archive')=>Object.assign(new Error(message),{code,status:400});
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const key=s=>s.normalize('NFC').toUpperCase();
function portablePath(p){
 if(typeof p!=='string'||!p||p.length>200||p.includes('\\')||p!==p.trim()||p.split('/').length>7)throw err('文件路径不适用于安全的跨平台项目。');
 const parts=p.split('/');if(parts.some(x=>x.startsWith('.')||/^(?:id_rsa|id_ed25519|credentials\.json|secrets\.json)$/i.test(x)||/\.(?:pem|key|p12|pfx|exe|dll|dylib|so|bat|cmd|ps1|app)$/i.test(x)))throw err('项目包含隐藏、私密凭据或本机可执行文件；请先移除后再导出或恢复。');
 try{if(safeProjectRelative(p,{platform:'win32'})!==p)throw Error();}catch{throw err('文件路径不适用于安全的跨平台项目。');}return p;
}
function normalizedTitle(title){if(typeof title!=='string'||/[\x00-\x1f\x7f]/.test(title))throw err('项目名称不合法。');return title.trim().slice(0,40)||'恢复的作品';}
function normalizeFiles(files,{allowEmpty=false}={}){
 if(!Array.isArray(files)||(!allowEmpty&&!files.length)||files.length>MAX_FILES)throw err(`项目需包含 1 至 ${MAX_FILES} 个可携带文件。`);
 let total=0;const seen=new Map(),out=[];
 for(const f of files){
  if(!f||typeof f!=='object'||Array.isArray(f))throw err('项目文件记录格式不合法。');const rel=portablePath(f.path);const parts=rel.split('/');
  for(let i=1;i<=parts.length;i++){const name=parts.slice(0,i).join('/'),k=key(name),type=i===parts.length?'file':'dir',old=seen.get(k);if(old&&(old.name!==name||old.type!==type||type==='file'))throw err('项目含重复、同名大小写、Unicode 或文件夹冲突。');seen.set(k,{name,type});}
  if(!Number.isSafeInteger(f.size)||f.size<0||f.size>MAX_FILE||typeof f.content!=='string'||f.encoding!=='base64'||f.content.length>Math.ceil(MAX_FILE/3)*4||!(/^[a-f0-9]{64}$/).test(f.sha256||''))throw err('文件体积、编码或完整性字段不合法。');
  const buf=Buffer.from(f.content,'base64');if(buf.toString('base64')!==f.content||buf.length!==f.size||hash(buf)!==f.sha256)throw err('文件完整性检查失败，未创建本机副本。','snapshot_integrity_failed');
  total+=buf.length;if(total>MAX_TOTAL)throw err('项目文件总大小超过 24 MiB。','snapshot_too_large');out.push({path:rel,size:buf.length,sha256:f.sha256,encoding:'base64',content:f.content});
 }return out;
}
function portableBundle(title,files){return{format:'kaka-project',version:1,title:normalizedTitle(title),files:normalizeFiles(files)};}
function readPortable(bytes){if(!Buffer.isBuffer(bytes)||bytes.length>MAX_ARCHIVE||!bytes.length)throw err('便携项目文件太大或为空。');let parsed;try{parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw err('便携项目文件不是有效的 UTF-8 JSON。');}if(!parsed||parsed.format!=='kaka-project'||parsed.version!==1||Object.keys(parsed).sort().join(',')!=='files,format,title,version')throw err('项目格式或版本不受支持。');return portableBundle(parsed.title,parsed.files);}
function collectProject(base,{allowEmpty=false}={}){
 const real=fs.realpathSync(base),lst=fs.lstatSync(base);if(lst.isSymbolicLink()||!lst.isDirectory())throw err('项目目录不可用。');let total=0;const out=[];
 function walk(dir,rel=''){
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   if(e.name.startsWith('.')||e.name.includes('.kaka-tmp-')||(!rel&&['meta.json','chats.json'].includes(e.name.toLowerCase())))continue;
   const r=rel?rel+'/'+e.name:e.name;portablePath(r);const full=path.join(dir,e.name),st=fs.lstatSync(full);
   if(st.isSymbolicLink()||fs.realpathSync(full)!==path.join(real,...r.split('/')))throw err('作品含链接或无效路径，未导出。');
   if(st.isDirectory()){walk(full,r);continue;}if(!st.isFile()||st.nlink!==1||st.size>MAX_FILE)throw err('作品包含不支持的文件、硬链接或单文件超过 8 MiB。');
   total+=st.size;if(total>MAX_TOTAL||out.length>=MAX_FILES)throw err('作品超过 80 个文件或 24 MiB，未生成不完整的备份。');
   const fd=fs.openSync(full,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let b;try{const actual=fs.fstatSync(fd);if(actual.dev!==st.dev||actual.ino!==st.ino||actual.size!==st.size||actual.nlink!==1)throw err('文件在读取前发生变化，请重新尝试。');b=fs.readFileSync(fd);}finally{fs.closeSync(fd);}if(b.length!==st.size)throw err('文件在读取时发生变化，请重新尝试。');out.push({path:r,size:b.length,sha256:hash(b),encoding:'base64',content:b.toString('base64')});
  }
 }walk(base);return normalizeFiles(out,{allowEmpty});
}
function installProject(root,{title,files,source,classroom}={}){
 const clean=normalizedTitle(title),valid=normalizeFiles(files),rootStat=fs.lstatSync(root);if(rootStat.isSymbolicLink()||!rootStat.isDirectory())throw err('当前账号项目目录不可用。');
 let id,dir;for(let i=0;i<8;i++){id='p-'+Date.now().toString(36)+'-'+crypto.randomBytes(12).toString('hex');dir=path.join(root,id);try{fs.mkdirSync(dir,{mode:0o700});break;}catch(e){if(e.code!=='EEXIST')throw e;dir=null;}}
 if(!dir)throw err('暂时不能创建独立作品副本。');const now=new Date().toISOString();const meta={id,title:clean,createdAt:now,updatedAt:now,cloudWorkId:null,cloudRevision:0,cloudStatus:'local',...(source?{restoredFrom:source}:{}),...(classroom?{classroom}:{})};
 try{for(const f of valid){const dest=path.join(dir,...f.path.split('/'));fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});fs.writeFileSync(dest,Buffer.from(f.content,'base64'),{flag:'wx',mode:0o600});}fs.writeFileSync(path.join(dir,'chats.json'),'[]',{flag:'wx',mode:0o600});/* meta last; project listing cannot expose an incomplete project. */fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify(meta,null,2),{flag:'wx',mode:0o600});return{meta,file_count:valid.length};}catch(e){try{fs.rmSync(dir,{recursive:true,force:true});}catch{}throw e;}
}
module.exports={MAX_FILES,MAX_FILE,MAX_TOTAL,MAX_ARCHIVE,portablePath,normalizeFiles,portableBundle,readPortable,collectProject,installProject};
