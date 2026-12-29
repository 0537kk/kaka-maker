// Shared build decisions from a deliberately generated brand identity.
// Reads only the local public config and optional fixed-name icon files.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import identity from '../electron/brand-identity.cjs';
import signedUpdate from '../electron/signed-update.cjs';
import {validateBrandIcon} from '../../scripts/rebrand-policy.mjs';

const {validateBrandConfig,isDefaultBrand}=identity,{parseStrictJson}=signedUpdate;
const invalid=(code='invalid_pack_brand')=>{const e=new Error('The local brand configuration or build input could not be verified.');e.code=code;throw e;};
const same=(a,b)=>process.platform==='win32'?a.toUpperCase()===b.toUpperCase():a===b;
const stamp=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function stableBytes(file,limit){
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>limit||!same(fs.realpathSync(file),file))invalid();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(process.platform==='win32'?0:(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0)));
 try{
  const first=fs.fstatSync(fd);if(!first.isFile()||!stamp(before,first))invalid();
  const bytes=Buffer.alloc(before.size);let at=0;
  while(at<bytes.length){const n=fs.readSync(fd,bytes,at,bytes.length-at,at);if(!n)invalid();at+=n;}
  if(fs.readSync(fd,Buffer.alloc(1),0,1,at)!==0||!stamp(before,fs.fstatSync(fd))||!stamp(before,fs.lstatSync(file))||!same(fs.realpathSync(file),file))invalid();
  return bytes;
 }finally{fs.closeSync(fd);}
}
function physicalDir(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir))invalid();
 const absolute=path.resolve(dir),st=fs.lstatSync(absolute);
 if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync(absolute),absolute))invalid();
 return absolute;
}
export function readPackBrand(desktopRoot){
 try{return validateBrandConfig(parseStrictJson(stableBytes(path.join(physicalDir(desktopRoot),'brand.json'),8192),{maxBytes:8192}));}
 catch{invalid();}
}
export function brandPackPlan(raw,appVersion,target){
 const brand=validateBrandConfig(raw);
 if(typeof appVersion!=='string'||!/^\d+\.\d+\.\d+$/.test(appVersion)||!target||!((target.platform==='darwin'&&target.arch==='arm64')||(target.platform==='win32'&&target.arch==='x64')))invalid();
 return Object.freeze({
  appName:brand.product_name,appBundleId:brand.product_id,asciiName:brand.ascii_name,
  packageName:isDefaultBrand(brand)?'kaka-maker-desktop':brand.slug+'-maker-desktop',
  winExecutable:brand.ascii_name+'.exe',winFolder:brand.ascii_name+'-win32-x64',
  macZip:brand.ascii_name+'-'+appVersion+'-mac-arm64.zip',
  trustTarget:Object.freeze({platform:target.platform,arch:target.arch,productId:brand.product_id}),
 });
}
export function packRuntimeVersion(actualEngineVersion,raw){
 const brand=validateBrandConfig(raw);
 if(typeof actualEngineVersion!=='string'||! /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(actualEngineVersion)||actualEngineVersion.includes('..'))invalid('invalid_engine_metadata');
 if(isDefaultBrand(brand))return actualEngineVersion;
 // Keep actual engine fork metadata unchanged. The cache/archive stamp is
 // distinct per brand, without trusting slug text as a platform suffix.
 return actualEngineVersion+'-brand-'+crypto.createHash('sha256').update(brand.slug+'\0'+brand.product_id).digest('hex').slice(0,16);
}
export function assertEngineBrand(engine,raw){
 const brand=validateBrandConfig(raw);
 if(!engine||engine.brand!==brand.product_name||engine.brand_en!==brand.name_en||engine.persona!==brand.persona)invalid('engine_brand_mismatch');
 for(const [key,value] of Object.entries(brand)){
  if(key==='persona')continue;
  if(!Object.hasOwn(engine,key)&&isDefaultBrand(brand))continue;
  if(engine[key]!==value)invalid('engine_brand_mismatch');
 }
 return true;
}
export function readPackIcon(desktopRoot,raw,target){
 const brand=validateBrandConfig(raw);
 if(!target||!((target.platform==='darwin'&&target.arch==='arm64')||(target.platform==='win32'&&target.arch==='x64')))invalid();
 const kind=target.platform==='darwin'?'icns':'ico',filename='icon.'+kind;
 try{
  const file=path.join(physicalDir(desktopRoot),'build',filename);
  try{fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  const bytes=stableBytes(file,16*1024*1024),info=validateBrandIcon(bytes,kind,{isDefault:isDefaultBrand(brand)});
  return Object.freeze({filename,bytes,sha256:info.sha256});
 }catch{invalid('invalid_pack_icon');}
}
export function stagePackIcon(output,icon){
 if(icon==null)return null;
 if(!['icon.ico','icon.icns'].includes(icon.filename)||!Buffer.isBuffer(icon.bytes)||crypto.createHash('sha256').update(icon.bytes).digest('hex')!==icon.sha256)invalid('invalid_pack_icon');
 const destination=path.join(physicalDir(output),icon.filename);
 fs.writeFileSync(destination,icon.bytes,{flag:'wx',mode:0o600});return destination;
}
export function assertIndependentGitRoot(expected,reported){
 try{
  if(typeof reported!=='string'||!reported.trim()||!path.isAbsolute(reported.trim()))invalid('git_index_unavailable');
  if(!same(fs.realpathSync(path.resolve(reported.trim())),physicalDir(expected)))invalid('git_index_unavailable');
  return true;
 }catch{invalid('git_index_unavailable');}
}

// Mac runtime bundles retain the existing engine source exclusions and
// separately supplied CPython/site-packages. Never fold mistakenly placed
// local credentials or account state, or link targets, into the engine tree.
const MAC_TOP_SKIP=new Set(['.git','.venv','__pycache__','tests','apps','website','ui-tui','infographic','optional-skills','docs','nix','docker','.github','hermes_agent.egg-info']);
const MAC_LOCAL_SKIP=new Set(['.git','.hg','.svn','.venv','node_modules','__pycache__','.pytest_cache','.mypy_cache','.ruff_cache','.cache','.run','.ssh','.aws','.gnupg','.kube','.azure','.config','.docker','.kaka','.kaka-creator','.hermes','credentials','secrets','logs','.ds_store','thumbs.db','.npmrc','.pypirc','.netrc','.git-credentials']);
const PRIVATE_NAME=/^(?:(?:id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|credentials?|secrets?|tokens?|api[-_]?keys?|auth|private[-_]?key|update[-_]?trust|appsecret)(?:\.(?:json|ya?ml|toml|txt))?)$/i;
const PRIVATE_EXT=/\.(?:key|pem|pfx|p12|jks|kdbx|sqlite(?:3|[-.].*)?|db(?:[-.].*)?|log|pid|pyc|pyo)$/i;
export function macEngineSourceEntry(relative,stat){
 if(typeof relative!=='string'||relative.includes('\\')||relative.includes('\0')||path.posix.isAbsolute(relative)||relative&&relative.split('/').some(p=>!p||p==='.'||p==='..'))invalid('unsafe_mac_engine_source');
 const parts=relative?relative.split('/'):[];
 if(parts.length){
  const lower=parts.map(p=>p.toLowerCase()),name=parts.at(-1);
  if(MAC_TOP_SKIP.has(parts[0])||lower.some(p=>MAC_LOCAL_SKIP.has(p)||p.startsWith('.env'))||PRIVATE_NAME.test(name)||PRIVATE_EXT.test(name))return false;
 }
 const st=typeof stat==='function'?stat():stat;
 if(!st||st.isSymbolicLink()||!(st.isDirectory()||st.isFile())||st.isFile()&&st.nlink!==1||!relative&&!st.isDirectory())invalid('unsafe_mac_engine_source');
 return true;
}
export function auditMacEngineTree(root){
 const base=physicalDir(root);
 const walk=(dir,prefix)=>{
  for(const name of fs.readdirSync(dir)){
   const rel=prefix?prefix+'/'+name:name,full=path.join(dir,name),st=fs.lstatSync(full);
   if(!macEngineSourceEntry(rel,st))invalid('unsafe_mac_engine_source');
   if(st.isDirectory())walk(full,rel);
  }
 };
 walk(base,'');return true;
}
