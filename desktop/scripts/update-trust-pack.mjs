// Embed public update trust only from an explicitly selected, bounded local
// file. The packaged resource name and product identity are not caller URLs
// or environment-controlled values. No private key is accepted by this path.
import fs from 'node:fs';
import path from 'node:path';
import signedUpdate from '../electron/signed-update.cjs';

const {validateUpdateTrust,parseStrictJson}=signedUpdate;
const RESOURCE='update-trust.json',MAX_BYTES=16*1024,PRODUCT_ID='cn.kakamaker.desktop';
const FIELDS=['schema','product_id','channel','platform','arch','origin','feed_path','key_id','public_key'];
const fail=(code='invalid_update_trust')=>{const e=new Error('Update trust resource could not be verified for this build.');e.code=code;throw e;};
const samePath=(a,b)=>process.platform==='win32'?a.toUpperCase()===b.toUpperCase():a===b;
const fingerprint=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function physical(p,directory=false){
 if(typeof p!=='string'||p.length>4096||!path.isAbsolute(p)||p.includes('\0'))fail();
 const absolute=path.resolve(p);
 if(!samePath(p,absolute)||process.platform==='win32'&&!/^[A-Za-z]:\\/.test(absolute))fail();
 const info=fs.lstatSync(absolute);
 if(info.isSymbolicLink()||!(directory?info.isDirectory():info.isFile()&&info.nlink===1)||!samePath(fs.realpathSync(absolute),absolute))fail();
 return {absolute,info};
}
function readBounded(file){
 if(typeof file!=='string'||!/\.json$/i.test(file))fail();
 const {absolute,info}=physical(file);
 if(!Number.isSafeInteger(info.size)||info.size<1||info.size>MAX_BYTES)fail();
 const flags=fs.constants.O_RDONLY|(process.platform==='win32'?0:(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
 const fd=fs.openSync(absolute,flags);
 try{
  const first=fs.fstatSync(fd);if(!first.isFile()||!fingerprint(first,info))fail();
  const bytes=Buffer.alloc(info.size);let at=0;
  while(at<bytes.length){const n=fs.readSync(fd,bytes,at,bytes.length-at,at);if(!n)fail();at+=n;}
  if(fs.readSync(fd,Buffer.alloc(1),0,1,at)!==0||!fingerprint(info,fs.fstatSync(fd))||!fingerprint(info,physical(absolute).info))fail();
  return bytes;
 }finally{fs.closeSync(fd);}
}
function parsePublicTrust(bytes){
 // One shared strict JSON parser rejects duplicate names and malformed input.
 return parseStrictJson(bytes,{maxBytes:MAX_BYTES});
}
function validate(raw,target){
 if(!target||!((target.platform==='win32'&&target.arch==='x64')||(target.platform==='darwin'&&target.arch==='arm64')))fail();
 const normalized=validateUpdateTrust(raw,{platform:target.platform,arch:target.arch,productId:target.productId===undefined?PRODUCT_ID:target.productId,channel:'stable'});
 if(!normalized||FIELDS.some(k=>!Object.hasOwn(normalized,k)))fail();
 // Select the canonical public trust DTO only; never embed raw input bytes
 // or implementation-only properties such as a parsed crypto KeyObject.
 return Object.freeze(Object.fromEntries(FIELDS.map(k=>[k,normalized[k]])));
}
const encoded=(raw,target)=>Buffer.from(JSON.stringify(validate(raw,target),null,2)+'\n','utf8');

export function readPackUpdateTrust(source,target){
 // No path is the deliberate default. Never look in release mirrors,
 // current directories, environment URLs, or package trees for fallback.
 if(source===undefined||source===null||source==='')return null;
 try{return validate(parsePublicTrust(readBounded(source)),target);}catch{fail();}
}
export function stagePackUpdateTrust(resourcesDir,trust,target){
 try{
  const {absolute}=physical(resourcesDir,true);
  if(trust==null)return null;
  const dest=path.join(absolute,RESOURCE),bytes=encoded(trust,target);
  fs.writeFileSync(dest,bytes,{flag:'wx',mode:0o600});
  return dest;
 }catch{fail();}
}
export function verifyPackUpdateTrust(resourcesDir,trust,target){
 try{
  const {absolute}=physical(resourcesDir,true),dest=path.join(absolute,RESOURCE);
  if(trust==null){
   try{fs.lstatSync(dest);}catch(e){if(e.code==='ENOENT')return true;throw e;}fail('unexpected_update_trust');
  }
  const actual=readBounded(dest),expected=encoded(trust,target);
  if(!actual.equals(expected))fail('update_trust_mismatch');
  return true;
 }catch{fail();}
}
