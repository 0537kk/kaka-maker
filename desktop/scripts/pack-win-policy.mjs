// Offline Windows packaging policy. No dependency installation, network or
// packaging side effects occur when importing this module.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import runtimePolicy from '../electron/runtime-platform.cjs';

const {isWindowsPathComponent,assertPe64}=runtimePolicy;
const MAX_COUNT=100000,MAX_BYTES=8*1024**3,MAX_ZIP_BYTES=4*1024**3;
export function fail(code,message='Windows package input is invalid'){
 const e=new Error(message);e.code=code;throw e;
}
const invalid=()=>fail('invalid_pack_input');
const own=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
const comparePath=(a,b)=>process.platform==='win32'?a.toUpperCase()===b.toUpperCase():a===b;
const key=s=>s.normalize('NFC').toUpperCase();
const normalizedPart=s=>isWindowsPathComponent(s)&&s===s.normalize('NFC')&&!/[\u0080-\u009f\p{Cs}]/u.test(s);
export function validateWindowsAbsolute(value){
 if(typeof value!=='string'||value.length>4096||! /^[A-Za-z]:[\\/]/.test(value))invalid();
 const s=value.replace(/\//g,'\\').replace(/\\$/,'');
 const parts=s.slice(3).split('\\');
 if(!parts.length||!parts.every(normalizedPart)||s.length<4)invalid();
 return s;
}
function mirror(value){
 if(typeof value!=='string'||value.length>512||/[\s\\%?#]/.test(value)||! /^https?:\/\//.test(value))invalid();
 const slash=value.indexOf('/',value.indexOf('://')+3);
 const raw=slash===-1?'':value.slice(slash);
 if(raw&&!raw.split('/').slice(1).every((p,i,a)=>p===''&&i===a.length-1||/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(p)&&p!=='.'&&p!=='..'))invalid();
 let u;try{u=new URL(value);}catch{invalid();}
 if(u.username||u.password||!u.hostname||u.host.includes('*')||u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','[::1]'].includes(u.hostname)&&u.port))invalid();
 return u.origin+u.pathname.replace(/\/+$/,'');
}
export function parsePackWinArgs(argv,{platform=process.platform,arch=process.arch}={}){
 if(platform!=='win32'||arch!=='x64')fail('windows_x64_required','Windows x64 packaging must run on an actual Windows x64 host');
 const flags={'--python-root':'pythonRoot','--site-packages':'sitePackages','--electron-zip-dir':'electronZipDir','--electron-sha256':'electronSha256','--mirror-base':'mirrorBase','--out':'out','--update-trust':'updateTrustPath'},opts={};
 for(let i=0;i<argv.length;i++){
  const arg=argv[i];if(arg==='--development-unsigned'){
   if(opts.developmentUnsigned)invalid();opts.developmentUnsigned=true;continue;
  }
  const k=Object.hasOwn(flags,arg)?flags[arg]:null;if(!k||Object.hasOwn(opts,k)||typeof argv[i+1]!=='string'||argv[i+1].startsWith('--'))invalid();
  opts[k]=argv[++i];
 }
 if(!opts.developmentUnsigned)fail('development_unsigned_required','Explicit development-only unsigned build acknowledgement is required');
 if(Object.values(flags).some(k=>k!=='updateTrustPath'&&typeof opts[k]!=='string'))invalid();
 for(const k of ['pythonRoot','sitePackages','electronZipDir','out'])opts[k]=validateWindowsAbsolute(opts[k]);
 if(opts.updateTrustPath!==undefined){opts.updateTrustPath=validateWindowsAbsolute(opts.updateTrustPath);if(!/\.json$/i.test(opts.updateTrustPath))invalid();}
 if(!/\\\.venv\\Lib\\site-packages$/i.test(opts.sitePackages)||!/^[a-f0-9]{64}$/i.test(opts.electronSha256))invalid();
 opts.electronSha256=opts.electronSha256.toLowerCase();opts.mirrorBase=mirror(opts.mirrorBase);
 return Object.freeze(opts);
}
export function validatePortablePath(rel,{archive=false,directory=false}={}){
 if(typeof rel!=='string'||rel.length>1024||!rel.split('/').every(normalizedPart))fail('unsafe_pack_path');
 if(archive){
  // USTAR: path must fit the name field (100 bytes), or split on a slash
  // into prefix ≤155 bytes and name ≤100 bytes. Include directory slash.
  const name=rel+(directory?'/':'');
  if(Buffer.byteLength(name)>100){
   const fits=rel.split('/').slice(0,-1).some((_,i,a)=>{
    const p=a.slice(0,i+1).join('/');return Buffer.byteLength(p)<=155&&Buffer.byteLength(name.slice(p.length+1))<=100;
   });
   if(!fits)fail('ustar_path_too_long','A runtime path cannot be represented in USTAR without extensions');
  }
 }
 return rel;
}
export function createPathRegistry(maxEntries=MAX_COUNT){
 const paths=new Map();
 function add(rel,directory){
  validatePortablePath(rel);const parts=rel.split('/');
  for(let i=1;i<=parts.length;i++){
   const exact=parts.slice(0,i).join('/'),id=key(exact),last=i===parts.length,old=paths.get(id);
   if(old&&(old.exact!==exact||!last&&!old.directory||last&&(old.explicit||!directory)))fail('pack_path_collision');
   if(!old)paths.set(id,{exact,directory:last?directory:true,explicit:last});
   else if(last)old.explicit=true;
   if(paths.size>maxEntries)fail('pack_tree_too_large');
  }
 }
 return {add};
}
export function physicalDirectory(dir){
 const absolute=path.resolve(dir),st=fs.lstatSync(absolute);
 if(!st.isDirectory()||st.isSymbolicLink())fail('unsafe_pack_path');
 // On Windows, reject reparse/alias components all the way to the drive.
 if(process.platform==='win32'){
  validateWindowsAbsolute(absolute);const drive=path.parse(absolute).root;let p=drive;
  for(const component of absolute.slice(drive.length).split(path.sep)){
   if(!component)continue;p=path.join(p,component);const s=fs.lstatSync(p);
   if(!s.isDirectory()||s.isSymbolicLink()||!comparePath(fs.realpathSync(p),p))fail('unsafe_pack_path');
  }
 }
 return fs.realpathSync(absolute);
}
function regularFile(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!comparePath(fs.realpathSync(file),file))fail('unsafe_pack_file');
 return s;
}
function stableFile(file,{destination,maxBytes=MAX_BYTES,expectedHash,recordAlgorithm=null}={}){
 const st=regularFile(file);
 if(!Number.isSafeInteger(st.size)||st.size<0||st.size>maxBytes)fail('pack_file_too_large');
 let fd,out,created=false;
 try{
  fd=fs.openSync(file,fs.constants.O_RDONLY|(process.platform==='win32'?0:((fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0))));
  const first=fs.fstatSync(fd);
  if(!first.isFile()||first.nlink!==1||!own(first,st))fail('pack_source_changed');
  if(destination){out=fs.openSync(destination,'wx',0o600);created=true;}
  const h=crypto.createHash('sha256'),recordHash=recordAlgorithm?crypto.createHash(recordAlgorithm):null,buffer=Buffer.allocUnsafe(1024*1024);let total=0;
  while(total<st.size){
   const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,st.size-total),total);if(!n)fail('pack_source_changed');
   const bytes=buffer.subarray(0,n);h.update(bytes);recordHash?.update(bytes);
   if(out!==undefined){let at=0;while(at<n)at+=fs.writeSync(out,bytes,at,n-at);}
   total+=n;
  }
  if(!own(st,fs.fstatSync(fd))||!own(st,regularFile(file)))fail('pack_source_changed');
  const sha256=h.digest('hex');
  if(expectedHash!==undefined&&sha256!==expectedHash)fail('pack_hash_mismatch','The supplied checksum does not match the local artifact');
  if(out!==undefined)fs.fsyncSync(out);
  return {bytes:total,sha256,...(recordHash?{recordDigest:recordHash.digest('base64url')}:{})};
 }catch(e){if(out!==undefined){try{fs.closeSync(out);}catch{}out=undefined;}if(created)try{fs.unlinkSync(destination);}catch{}throw e;}
 finally{if(fd!==undefined)fs.closeSync(fd);if(out!==undefined)fs.closeSync(out);}
}
export const hashPackFile=(file,options={})=>stableFile(file,options);

const cacheNames=new Set(['.git','.hg','.svn','.cache','.pytest_cache','.mypy_cache','.ruff_cache','__pycache__','.DS_Store','Thumbs.db','.hermes','.kaka','.venv','node_modules','logs']);
const privateNames=new Set(['credentials.json','secrets.json','auth.json','token.json','tokens.json','.npmrc','.pypirc','id_rsa','id_ed25519']);
function skipPrivate(rel){
 const parts=rel.split('/'),name=parts.at(-1),lower=name.toLowerCase();
 if(parts.some(p=>cacheNames.has(p)||cacheNames.has(p.toLowerCase())||/^\.env(?:[._-].*|rc)?$/i.test(p)))return true;
 if(privateNames.has(lower)||/^(?:credentials?|secrets?|tokens?|api[-_]?keys?|auth)\.(?:txt|json|ya?ml|toml)$/i.test(name)||/\.(?:key|pfx|p12|sqlite(?:3|[-.].*)?|db(?:[-.].*)?|pyc|pyo|log)$/i.test(name))return true;
 if(/\.pem$/i.test(name)&&rel.toLowerCase()!=='certifi/cacert.pem')return true;
 return false;
}
export function skipDependencyPath(rel){
 const name=rel.split('/').at(-1).toLowerCase();
 return skipPrivate(rel)||name.endsWith('.pth')||name.endsWith('._pth')||name==='direct_url.json'||name.startsWith('__editable__')||/^hermes_agent[-.].*\.dist-info$/i.test(rel.split('/')[0]);
}
export function skipPythonPath(rel){
 const lower=rel.toLowerCase();
 return skipPrivate(rel)||/\._?pth$/i.test(rel)||lower==='lib/site-packages'||lower.startsWith('lib/site-packages/')||
  lower==='scripts'||lower.startsWith('scripts/')||lower==='pyvenv.cfg';
}
export function scanPackTree(root,{prefix='',archive=false,skip=()=>false,maxEntries=MAX_COUNT,maxBytes=MAX_BYTES}={}){
 const source=physicalDirectory(root),registry=createPathRegistry(maxEntries),entries=[];let total=0;
 const walk=(abs,relative)=>{
  for(const name of fs.readdirSync(abs).sort()){
   const rel=relative?relative+'/'+name:name;if(skip(rel))continue;
   const full=path.join(abs,name),s=fs.lstatSync(full),directory=s.isDirectory();
   if(s.isSymbolicLink()||(!directory&&!s.isFile())||!directory&&s.nlink!==1||!comparePath(fs.realpathSync(full),full))fail('unsafe_pack_file');
   validatePortablePath(prefix?prefix+'/'+rel:rel,{archive,directory});registry.add(rel,directory);
   if(!directory){total+=s.size;if(!Number.isSafeInteger(total)||total>maxBytes)fail('pack_tree_too_large');}
   entries.push({relative:rel,directory,full,size_bytes:directory?0:s.size});
   if(directory)walk(full,rel);
  }
 };
 walk(source,'');return entries;
}
export function copyPackTree(source,destination,options={}){
 const entries=scanPackTree(source,options);
 fs.mkdirSync(destination,{recursive:false,mode:0o700});
 for(const entry of entries){
  const dest=path.join(destination,...entry.relative.split('/'));
  if(entry.directory)fs.mkdirSync(dest,{mode:0o700});else stableFile(entry.full,{destination:dest});
 }
 return entries.length;
}
const topSkip=new Set(['.git','.venv','.github','.plans','tests','apps','website','ui-tui','infographic','optional-skills','docs','nix','docker','hermes_agent.egg-info']);
function parseIndex(records){
 if(typeof records!=='string'||!records.endsWith('\0'))fail('invalid_git_index');
 return records.slice(0,-1).split('\0').map(record=>{
  const m=/^(\d{6}) ([a-f0-9]{40}|[a-f0-9]{64}) ([0-3])\t(.+)$/.exec(record);
  if(!m)fail('invalid_git_index');return {mode:m[1],stage:m[3],name:m[4]};
 });
}
export function selectTrackedEngineFiles(records){
 const reg=createPathRegistry(),result=[];
 for(const f of parseIndex(records)){
  if(!f.name.startsWith('engine/'))fail('invalid_git_index');
  const rel=f.name.slice(7);
  if(topSkip.has(rel.split('/')[0])||skipPrivate(rel))continue;
  if(f.stage!=='0'||!['100644','100755'].includes(f.mode))fail('unsafe_tracked_file');
  validatePortablePath('engine/'+rel,{archive:true});reg.add(rel,false);result.push(rel);
 }
 if(!result.length)fail('empty_engine_source');return result.sort();
}
export function selectTrackedDesktopFiles(records){
 const reg=createPathRegistry(),result=[];
 for(const f of parseIndex(records)){
  if(!f.name.startsWith('desktop/'))fail('invalid_git_index');
  const rel=f.name.slice(8);
  if(!(rel==='index.html'||rel==='brand.json'||rel==='public/local-speech-processor.js'||rel.startsWith('src/')||rel.startsWith('electron/'))||skipPrivate(rel))continue;
  if(f.stage!=='0'||!['100644','100755'].includes(f.mode))fail('unsafe_tracked_file');
  validatePortablePath(rel);reg.add(rel,false);result.push(rel);
 }
 if(!result.length)fail('empty_desktop_source');return result.sort();
}
export function copyTrackedFile(sourceRoot,relative,dest){
 validatePortablePath(relative);
 const source=physicalDirectory(sourceRoot);const full=path.join(source,...relative.split('/'));
 // realpath verifies each included parent and prevents an escaped tracked path.
 if(!comparePath(fs.realpathSync(full),full))fail('unsafe_tracked_file');
 fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
 return stableFile(full,{destination:dest});
}
export function verifyWindowsPythonFiles(root){
 const source=physicalDirectory(root);
 for(const n of ['python312._pth','python._pth','pyvenv.cfg'])if(fs.existsSync(path.join(source,n)))fail('unsupported_python_layout','Use a standalone portable CPython root, not the embeddable _pth or a virtualenv interpreter');
 assertPe64(path.join(source,'python.exe'));assertPe64(path.join(source,'python312.dll'));return true;
}
export function stageElectronZip({zipDir,stageDir,electronVersion,expectedSha256}){
 if(!/^\d+\.\d+\.\d+$/.test(electronVersion)||! /^[a-f0-9]{64}$/.test(expectedSha256))invalid();
 const filename='electron-v'+electronVersion+'-win32-x64.zip',file=path.join(physicalDirectory(zipDir),filename),destination=path.join(physicalDirectory(stageDir),filename);
 const copied=stableFile(file,{destination,maxBytes:MAX_ZIP_BYTES,expectedHash:expectedSha256});
 if(!copied.bytes){fs.unlinkSync(destination);fail('invalid_electron_zip');}
 return {filename,...copied};
}
// An immutable mirror URL identifies archive bytes, not a source revision.
// Repacking the same engine version can produce different compressed bytes.
export function publishRuntimeArchive(source,mirrorDir,{platform,arch}={}){
 const target=platform==='darwin'&&arch==='arm64'?'darwin-arm64':platform==='win32'&&arch==='x64'?'win32-x64':null;
 if(!target)fail('invalid_engine_metadata');
 fs.mkdirSync(mirrorDir,{recursive:true});
 const root=physicalDirectory(mirrorDir),src=path.join(physicalDirectory(path.dirname(source)),path.basename(source));
 const work=fs.mkdtempSync(path.join(root,'.archive-publish-'));
 try{
  const staged=path.join(work,'archive'),proof=hashPackFile(src,{destination:staged,maxBytes:4*1024**3});
  if(!proof.bytes)fail('invalid_engine_metadata');
  fs.chmodSync(staged,0o644); // this verified runtime is a public mirror artifact
  const file='kaka-hermes-runtime-sha256-'+proof.sha256+'-'+target+'.tar.gz';
  if(file.length+'.sha256'.length>128)fail('runtime_archive_name_too_long');
  const dest=path.join(root,file),sum=path.join(work,'sha256');
  fs.writeFileSync(sum,proof.sha256+'  '+file+'\n',{flag:'wx'});
  fs.chmodSync(sum,0o644);
  // Hard-linking a complete staged file is an exclusive, atomic publish.
  // Unlink staging immediately; the public mirror rejects multi-link files.
  const publish=(from,to,expected)=>{
   try{fs.linkSync(from,to);}catch(e){
    if(e.code!=='EEXIST')throw e;
    const actual=hashPackFile(to,{maxBytes:4*1024**3,expectedHash:expected.sha256});
    if(actual.bytes!==expected.bytes)fail('pack_hash_mismatch');
   }
   fs.unlinkSync(from);
  };
  publish(staged,dest,proof);
  publish(sum,dest+'.sha256',hashPackFile(sum));
  return {file,...proof};
 }finally{fs.rmSync(work,{recursive:true,force:true});}
}

const recordLimit=8*1024*1024,recordTotalLimit=64*1024*1024;
function readRecord(file){
 let fd;
 try{
  const st=regularFile(file);if(st.size<1||st.size>recordLimit)fail('invalid_dependency_record');
  fd=fs.openSync(file,fs.constants.O_RDONLY|(process.platform==='win32'?0:(fs.constants.O_NOFOLLOW||0)));
  if(!own(st,fs.fstatSync(fd)))fail('pack_source_changed');
  const buffer=Buffer.alloc(st.size);let at=0;
  while(at<buffer.length){const n=fs.readSync(fd,buffer,at,buffer.length-at,at);if(!n)fail('pack_source_changed');at+=n;}
  if(!own(st,fs.fstatSync(fd))||!own(st,regularFile(file)))fail('pack_source_changed');
  try{return new TextDecoder('utf-8',{fatal:true}).decode(buffer);}catch{fail('invalid_dependency_record');}
 }catch{fail('invalid_dependency_record','A wheel RECORD is missing, unreadable, or malformed; prepare a clean frozen Windows wheel environment');}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
function recordRows(text){
 // Wheel RECORD is RFC 4180 CSV with three fields. Newline-bearing path
 // fields are not representable on Windows and deliberately refused.
 const normalized=text.replace(/\r\n/g,'\n');
 if(/[\r\0]/.test(normalized))fail('invalid_dependency_record');
 const lines=normalized.endsWith('\n')?normalized.slice(0,-1).split('\n'):normalized.split('\n');
 if(!lines.length||lines.length>MAX_COUNT)fail('invalid_dependency_record');
 const decode=value=>value.startsWith('"')?value.slice(1,-1).replace(/""/g,'"'):value;
 return lines.map(line=>{
  const m=/^("(?:[^"]|"")*"|[^",]*),("(?:[^"]|"")*"|[^",]*),("(?:[^"]|"")*"|[^",]*)$/.exec(line);
  if(!m)fail('invalid_dependency_record','Wheel RECORD must contain valid three-field CSV rows');
  const [rel,hash,size]=m.slice(1).map(decode);let algorithm=null,digest=null,bytes=null;
  if(hash){
   const h=/^(sha256|sha384|sha512)=([A-Za-z0-9_-]+)$/.exec(hash);
   if(!h)fail('invalid_dependency_record');
   const decoded=Buffer.from(h[2],'base64url'),expected={sha256:32,sha384:48,sha512:64}[h[1]];
   if(decoded.length!==expected||decoded.toString('base64url')!==h[2])fail('invalid_dependency_record');
   [algorithm,digest]=h.slice(1);
  }
  if(size!==''){
   if(!/^(?:0|[1-9]\d{0,15})$/.test(size))fail('invalid_dependency_record');
   bytes=Number(size);if(!Number.isSafeInteger(bytes)||bytes>MAX_BYTES)fail('invalid_dependency_record');
  }
  return {rel,algorithm,digest,bytes};
 });
}
export function planDependencyRecords(sitePackages){
 const root=physicalDirectory(sitePackages),names=fs.readdirSync(root).sort();
 if(names.length>MAX_COUNT)fail('pack_tree_too_large');
 const registry=createPathRegistry(),files=new Map(),allowed=new Set();
 let recordBytes=0,distributions=0,totalSize=0;
 for(const name of names){
  if(skipDependencyPath(name))continue;
  if(/\.egg-info$/i.test(name))fail('invalid_dependency_record','Non-wheel metadata is unsupported; prepare a clean frozen Windows wheel environment');
  if(!/\.dist-info$/i.test(name))continue;
  validatePortablePath(name);
  const folder=path.join(root,name);
  if(!comparePath(physicalDirectory(folder),folder))fail('unsafe_pack_path');
  const data=readRecord(path.join(folder,'RECORD'));recordBytes+=Buffer.byteLength(data);if(recordBytes>recordTotalLimit)fail('pack_tree_too_large');
  const recordPaths=new Set();
  for(const row of recordRows(data)){
   const {rel}=row;
   // A wheel installer may register entrypoint launchers under the venv's
   // Scripts directory. They are not part of PYTHONPATH and are never read.
   const script=/^(?:\.\.\/){1,4}Scripts\/(.+)$/i.exec(rel);
   if(script){validatePortablePath(script[1]);continue;}
   validatePortablePath(rel,{archive:true});
   registry.add(rel,false);recordPaths.add(rel);
   if(skipDependencyPath(rel))continue;
   const full=path.join(root,...rel.split('/'));let st;
   try{st=regularFile(full);}catch{fail('dependency_record_file_missing','A declared wheel file is missing or unsafe; prepare a clean frozen Windows wheel environment');}
   totalSize+=st.size;if(totalSize>MAX_BYTES||files.size>=MAX_COUNT)fail('pack_tree_too_large');
   if(row.bytes!==null&&row.bytes!==st.size)fail('dependency_record_size_mismatch');
   files.set(rel,Object.freeze({...row}));
   const parts=rel.split('/');for(let i=1;i<=parts.length;i++)allowed.add(parts.slice(0,i).join('/'));
  }
  for(const required of ['RECORD','METADATA','WHEEL'])if(!recordPaths.has(name+'/'+required)||!files.has(name+'/'+required))fail('invalid_dependency_record','Wheel RECORD is missing required metadata entries');
  distributions++;
 }
 if(!distributions||!files.size)fail('invalid_dependency_record','No valid installed wheel RECORD metadata found');
 return Object.freeze({files:Object.freeze([...files.values()]),distributions,skip:rel=>!allowed.has(rel)});
}
export function verifyDependencyRecords(staged,plan){
 const actual=scanPackTree(staged).filter(e=>!e.directory);
 if(actual.length!==plan.files.length)fail('dependency_record_tree_mismatch');
 const expected=new Map(plan.files.map(e=>[e.rel,e]));
 for(const item of actual){
  const row=expected.get(item.relative);if(!row)fail('dependency_record_tree_mismatch');
  const verified=stableFile(item.full,{recordAlgorithm:row.algorithm});
  if(row.bytes!==null&&row.bytes!==verified.bytes||row.digest!==null&&row.digest!==verified.recordDigest)fail('dependency_record_hash_mismatch','Staged wheel contents do not match the installed RECORD');
 }
 return actual.length;
}
