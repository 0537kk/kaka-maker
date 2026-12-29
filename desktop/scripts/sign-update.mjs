#!/usr/bin/env node
// Offline signing/verification of release metadata. This command never creates
// keys, reads signing credentials from the environment, fetches, or publishes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {TextDecoder} from 'node:util';
import policy from '../electron/signed-update.cjs';
const {parseStrictJson,validateUpdateTrust,signUpdate,verifySignedUpdate,MAX_ARTIFACT_BYTES,MAX_ENVELOPE_BYTES}=policy;
const fixedError=(code)=>{const e=new Error('Offline signed update operation failed');e.code=code;throw e;};
const controls=/[\u0000-\u001f\u007f-\u009f\p{Cs}]/u;
function absolute(p){
 if(typeof p!=='string'||p.length>4096||controls.test(p)||!path.isAbsolute(p)||p.split(/[\\/]/).includes('..')||
    (process.platform==='win32'&&! /^[A-Za-z]:[\\/]/.test(p)))fixedError('invalid_arguments');
 return p;
}
function parseArgs(argv){
 const [command,...args]=argv;
 const keys=command==='sign'?['trust','private-key','metadata','artifact','out']:
  command==='verify-artifact'?['trust','envelope','artifact','current-version']:null;
 if(!keys||args.length!==keys.length*2)fixedError('invalid_arguments');
 const out={command};
 for(let i=0;i<args.length;i+=2){
  const flag=args[i],key=flag?.startsWith('--')?flag.slice(2):null,val=args[i+1];
  if(!key||!keys.includes(key)||Object.hasOwn(out,key)||typeof val!=='string'||!val||val.startsWith('--'))fixedError('invalid_arguments');
  out[key]=key==='current-version'?val:absolute(val);
 }
 if(keys.some(k=>!Object.hasOwn(out,k)))fixedError('invalid_arguments');return out;
}
function same(a,b){return a.dev===b.dev&&a.ino===b.ino&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.mode===b.mode&&a.uid===b.uid;}
const isFile=s=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n;
function securePrivate(st){
 if(process.platform!=='win32'&&((st.mode&0o077n)!==0n||typeof process.geteuid==='function'&&st.uid!==BigInt(process.geteuid())))fixedError('private_key_permissions');
}
function readLocal(file,{limit,hashOnly=false,privateKey=false}={}){
 const before=fs.lstatSync(file,{bigint:true});
 if(!isFile(before)||before.size<=0n||before.size>BigInt(limit))fixedError(hashOnly?'artifact_mismatch':'invalid_input_file');
 if(privateKey)securePrivate(before);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(process.platform==='win32'?0:((fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0))));
 try{
  const opened=fs.fstatSync(fd,{bigint:true});
  if(!isFile(opened)||!same(before,opened))fixedError('input_changed');
  if(privateKey)securePrivate(opened);
  const size=Number(opened.size),buffer=Buffer.alloc(hashOnly?Math.min(size,1024*1024):size),h=hashOnly?crypto.createHash('sha256'):null;
  let at=0;
  while(at<size){
   const offset=hashOnly?0:at,n=fs.readSync(fd,buffer,offset,Math.min(size-at,buffer.length-offset),at);
   if(!n)fixedError('input_changed');
   if(h)h.update(buffer.subarray(0,n));at+=n;
  }
  const after=fs.fstatSync(fd,{bigint:true}),onsite=fs.lstatSync(file,{bigint:true});
  if(!isFile(after)||!isFile(onsite)||!same(before,after)||!same(before,onsite))fixedError('input_changed');
  if(privateKey)securePrivate(onsite);
  return h?{bytes:size,sha256:h.digest('hex')}:buffer;
 }finally{fs.closeSync(fd);}
}
function inputJson(file,maxBytes=MAX_ENVELOPE_BYTES){return parseStrictJson(readLocal(file,{limit:maxBytes}),{maxBytes});}
function trustConfig(file){
 const value=inputJson(file,16*1024);
 // Signing is offline and supports explicit target trust for either product
 // platform; the desktop verifier independently pins its actual host target.
 return validateUpdateTrust(value,{platform:value?.platform,arch:value?.arch,productId:value?.product_id,channel:'stable'});
}
function privateKeyFile(file){
 const bytes=readLocal(file,{limit:4096,privateKey:true});
 try{
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes).replace(/\r\n/g,'\n');
  const m=/^-----BEGIN PRIVATE KEY-----\n([A-Za-z0-9+/=\n]+)\n-----END PRIVATE KEY-----\n?$/.exec(text);
  if(!m)fixedError('invalid_private_key');
  const key=crypto.createPrivateKey({key:bytes,format:'pem',type:'pkcs8'});
  if(key.type!=='private'||key.asymmetricKeyType!=='ed25519')fixedError('invalid_private_key');
  const der=key.export({type:'pkcs8',format:'der'});
  try{if(der.toString('base64')!==m[1].replace(/\n/g,''))fixedError('invalid_private_key');}finally{der.fill(0);}
  return key;
 }catch(e){if(e?.code==='invalid_private_key')throw e;fixedError('invalid_private_key');}
 finally{bytes.fill(0);}
}
function exact(value,keys){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
function ensureNew(file){
 try{fs.lstatSync(file);fixedError('output_exists');}catch(e){if(e.code!=='ENOENT')throw e;}
}
function exclusiveWrite(file,bytes){
 let fd,identity;
 try{fd=fs.openSync(file,'wx',0o600);identity=fs.fstatSync(fd,{bigint:true});fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}
 catch(e){
  if(fd!==undefined){try{fs.closeSync(fd);}catch{}fd=undefined;}
  if(identity)try{const current=fs.lstatSync(file,{bigint:true});if(current.isFile()&&!current.isSymbolicLink()&&current.dev===identity.dev&&current.ino===identity.ino)fs.unlinkSync(file);}catch{}
  if(e.code==='EEXIST')fixedError('output_exists');fixedError('output_write_failed');
 }finally{if(fd!==undefined)fs.closeSync(fd);}
}
function summary(result,command){return {ok:true,command,version:result.version,sequence:result.sequence,artifact:{name:result.artifact.name,bytes:result.artifact.bytes,sha256:result.artifact.sha256},digest:result.prior.digest};}
function main(opts){
 const trust=trustConfig(opts.trust);
 if(opts.command==='sign'){
  ensureNew(opts.out);
  const metadata=inputJson(opts.metadata);
  if(!exact(metadata,['version','sequence','issued_at','expires_at','notes','artifact_path']))fixedError('invalid_update_metadata');
  const artifact={name:path.basename(opts.artifact),path:metadata.artifact_path,...readLocal(opts.artifact,{limit:MAX_ARTIFACT_BYTES,hashOnly:true})};
  const privateKey=privateKeyFile(opts['private-key']),now=Date.now();
  const payload={schema:1,product_id:trust.product_id,channel:trust.channel,platform:trust.platform,arch:trust.arch,
   version:metadata.version,sequence:metadata.sequence,issued_at:metadata.issued_at,expires_at:metadata.expires_at,notes:metadata.notes,artifact};
  const envelope=signUpdate({trust,privateKey,payload,now}),result=verifySignedUpdate(envelope,{trust,currentVersion:metadata.version,now});
  const bytes=Buffer.from(JSON.stringify(envelope)+'\n');
  if(bytes.length>MAX_ENVELOPE_BYTES)fixedError('update_too_large');
  exclusiveWrite(opts.out,bytes);return summary(result,opts.command);
 }
 const bytes=readLocal(opts.envelope,{limit:MAX_ENVELOPE_BYTES});
 const result=verifySignedUpdate(bytes,{trust,currentVersion:opts['current-version']});
 const actual=readLocal(opts.artifact,{limit:MAX_ARTIFACT_BYTES,hashOnly:true});
 if(path.basename(opts.artifact)!==result.artifact.name||actual.bytes!==result.artifact.bytes||actual.sha256!==result.artifact.sha256)fixedError('artifact_mismatch');
 return summary(result,opts.command);
}
try{console.log(JSON.stringify(main(parseArgs(process.argv.slice(2)))));}
catch(e){console.error(JSON.stringify({ok:false,code:typeof e?.code==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(e.code)?e.code:'update_cli_failed',message:'未完成本地签名或文件核验。未发布、未下载或安装任何更新。'}));process.exitCode=1;}
