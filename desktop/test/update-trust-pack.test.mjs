import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {parsePackWinArgs} from '../scripts/pack-win-policy.mjs';

const win={platform:'win32',arch:'x64'},mac={platform:'darwin',arch:'arm64'};
const params=['--development-unsigned','--python-root','C:\\Trusted\\Python312','--site-packages','D:\\build\\engine\\.venv\\Lib\\site-packages','--electron-zip-dir','D:\\verified-zips','--electron-sha256','a'.repeat(64),'--mirror-base','https://mirror.example.invalid/runtime','--out','D:\\out\\win-x64'];
const pub=crypto.generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'}).toString();
const trust=target=>({schema:1,product_id:'cn.kakamaker.desktop',channel:'stable',platform:target.platform,arch:target.arch,origin:'https://updates.example.invalid',feed_path:'updates/stable.json',key_id:'fixture-release-key',public_key:pub});
const temp=t=>{const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-update-trust-pack-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const load=()=>import('../scripts/update-trust-pack.mjs');

test('Windows --update-trust is an optional explicit local absolute JSON file; duplicates and unsafe path forms rejected',()=>{
 assert.equal(parsePackWinArgs(params,win).updateTrustPath,undefined);
 assert.equal(parsePackWinArgs([...params,'--update-trust','D:\\private\\release-public.json'],win).updateTrustPath,'D:\\private\\release-public.json');
 for(const file of ['relative.json','C:relative.json','\\\\server\\share\\trust.json','C:\\folder\\..\\trust.json','C:\\folder\\trust.json:stream','C:\\folder\\trust.pem'])assert.throws(()=>parsePackWinArgs([...params,'--update-trust',file],win));
 assert.throws(()=>parsePackWinArgs([...params,'--update-trust','D:\\private\\a.json','--update-trust','D:\\private\\b.json'],win));
 for(const alias of ['constructor','__proto__','toString'])assert.throws(()=>parsePackWinArgs([...params,alias,'D:\\private\\release-public.json'],win));
 assert.throws(()=>parsePackWinArgs([...params,'--update-trust','D:\\trust.json'],mac),e=>e.code==='windows_x64_required');
});

test('trust file is optional, bounded regular UTF-8 JSON, explicit product and target only; reject unknown fields, remote HTTP and private keys',async t=>{
 const {readPackUpdateTrust}=await load(),dir=temp(t),file=path.join(dir,'operator-public.json');
 assert.equal(readPackUpdateTrust(undefined,mac),null);
 assert.equal(readPackUpdateTrust('',win),null);
 fs.writeFileSync(file,JSON.stringify(trust(mac),null,4));
 assert.deepEqual(readPackUpdateTrust(file,mac),trust(mac));
 assert.throws(()=>readPackUpdateTrust(file,win));
 fs.writeFileSync(file,JSON.stringify(trust(win)));
 assert.deepEqual(readPackUpdateTrust(file,win),trust(win));
 for(const patch of [{product_id:'cn.other.brand'},{platform:'darwin'},{arch:'arm64'},{channel:'beta'},{origin:'http://updates.example.invalid'},{origin:'https://user:password@updates.example.invalid'},{origin:'https://updates.example.invalid/path'},{feed_path:'../evil.json'},{feed_path:'//evil.invalid/feed.json'},{public_key:'-----BEGIN PRIVATE KEY-----\nDUMMY-PRIVATE\n-----END PRIVATE KEY-----'},{private_key:'DO-NOT-EMBED'},{token:'DO-NOT-EMBED'}]){
  fs.writeFileSync(file,JSON.stringify({...trust(win),...patch}));
  assert.throws(()=>readPackUpdateTrust(file,win),e=>!e.message.includes('DO-NOT-EMBED')&&!e.message.includes('DUMMY-PRIVATE')&&!e.message.includes(file));
 }
 fs.writeFileSync(file,'{"schema":1,"schema":1,'+JSON.stringify(trust(win)).slice(1));
 assert.throws(()=>readPackUpdateTrust(file,win));
 fs.writeFileSync(file,Buffer.alloc(128*1024,32));assert.throws(()=>readPackUpdateTrust(file,win));
 fs.writeFileSync(file,Buffer.from([0x7b,0xff,0x7d]));assert.throws(()=>readPackUpdateTrust(file,win));
 fs.writeFileSync(file,JSON.stringify(trust(win)));assert.throws(()=>readPackUpdateTrust(path.basename(file),win));
});

test('trust root must be a regular physical local JSON file, no symlink/hardlink or directory',async t=>{
 const {readPackUpdateTrust}=await load(),dir=temp(t),file=path.join(dir,'trust.json'),hard=path.join(dir,'hard.json'),alias=path.join(dir,'alias.json');
 fs.writeFileSync(file,JSON.stringify(trust(win)));fs.linkSync(file,hard);assert.throws(()=>readPackUpdateTrust(file,win));assert.throws(()=>readPackUpdateTrust(hard,win));fs.unlinkSync(hard);
 try{fs.symlinkSync(file,alias);}catch(e){if(process.platform==='win32'&&['EPERM','EACCES','ENOSYS','UNKNOWN'].includes(e.code))t.diagnostic('Windows fixture cannot create symlink; hardlink rejection exercised separately');else throw e;}
 if(fs.existsSync(alias))assert.throws(()=>readPackUpdateTrust(alias,win));
 assert.throws(()=>readPackUpdateTrust(dir,win));assert.throws(()=>readPackUpdateTrust(path.join(dir,'missing.json'),win));
});

test('fixed packaged public resource only; no config means no resource, stale or modified package data refused',async t=>{
 const {readPackUpdateTrust,stagePackUpdateTrust,verifyPackUpdateTrust}=await load(),dir=temp(t);
 for(const [name,target] of [['mac',mac],['win',win]]){
  const stage=path.join(dir,name),source=path.join(dir,name+'-public.json');fs.mkdirSync(stage);
  assert.equal(stagePackUpdateTrust(stage,null,target),null);assert.deepEqual(fs.readdirSync(stage),[]);assert.equal(verifyPackUpdateTrust(stage,null,target),true);
  fs.writeFileSync(source,JSON.stringify(trust(target),null,4));
  const validated=readPackUpdateTrust(source,target),resource=stagePackUpdateTrust(stage,validated,target);
  assert.equal(resource,path.join(stage,'update-trust.json'));assert.deepEqual(fs.readdirSync(stage),['update-trust.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(resource,'utf8')),trust(target));assert.equal(verifyPackUpdateTrust(stage,validated,target),true);
  assert.notEqual(fs.readFileSync(resource,'utf8'),fs.readFileSync(source,'utf8')); // only normalized validated public fields are embedded
  assert.throws(()=>stagePackUpdateTrust(stage,validated,target));assert.throws(()=>verifyPackUpdateTrust(stage,null,target));
  fs.writeFileSync(resource,JSON.stringify({...trust(target),feed_path:'updates/other.json'}));assert.throws(()=>verifyPackUpdateTrust(stage,validated,target));
  fs.unlinkSync(resource);assert.throws(()=>verifyPackUpdateTrust(stage,validated,target));
 }
});
