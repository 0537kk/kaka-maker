import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {selectTrackedDesktopFiles} from '../scripts/pack-win-policy.mjs';
import {readPackUpdateTrust,stagePackUpdateTrust,verifyPackUpdateTrust} from '../scripts/update-trust-pack.mjs';

const kaka={schema:1,slug:'kaka',product_name:'咔咔创客',name_en:'KAKA MAKER',short_name:'咔咔',persona:'阿飞',ascii_name:'KakaMaker',product_id:'cn.kakamaker.desktop',api_base:'http://127.0.0.1:8787',accent_color:null,mark:'K'};
const clone={schema:1,slug:'sprout',product_name:'星芽创客',name_en:'SPROUT MAKER',short_name:'星芽',persona:'小芽',ascii_name:'SproutMaker',product_id:'cn.example.sproutmaker',api_base:'https://sprout.example.invalid',accent_color:'#357B8C',mark:'S'};
const mac={platform:'darwin',arch:'arm64'},win={platform:'win32',arch:'x64'};
const temp=t=>{const d=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-brand-pack-test-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
const idx=(name,mode='100644',stage=0)=>mode+' '+('a'.repeat(40))+' '+stage+'\t'+name+'\0';
const load=()=>import('../scripts/brand-pack.mjs');

test('Windows private tracked renderer and app sources include explicit root brand.json, not secrets or unrelated untracked assets',()=>{
 const records=idx('desktop/index.html')+idx('desktop/src/main.jsx')+idx('desktop/electron/main.cjs')+idx('desktop/brand.json')+idx('desktop/build/icon.ico')+idx('desktop/.env')+idx('desktop/update-trust.json');
 assert.deepEqual(selectTrackedDesktopFiles(records),['brand.json','electron/main.cjs','index.html','src/main.jsx']);
 assert.throws(()=>selectTrackedDesktopFiles(idx('desktop/brand.json','120000')+idx('desktop/index.html')));
});

test('white-label trust explicit target product identity differs from original and is never inferred from untrusted file',t=>{
 const dir=temp(t),file=path.join(dir,'public.json'),pub=crypto.generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'}).toString();
 const trust={schema:1,product_id:clone.product_id,channel:'stable',platform:'win32',arch:'x64',origin:'https://sprout.example.invalid',feed_path:'updates/win.json',key_id:'fixture-key',public_key:pub};
 fs.writeFileSync(file,JSON.stringify(trust));assert.throws(()=>readPackUpdateTrust(file,win));
 const branded={...win,productId:clone.product_id},validated=readPackUpdateTrust(file,branded);
 assert.deepEqual(validated,trust);const stage=path.join(dir,'resource');fs.mkdirSync(stage);
 stagePackUpdateTrust(stage,validated,branded);assert.equal(verifyPackUpdateTrust(stage,validated,branded),true);
 assert.throws(()=>verifyPackUpdateTrust(stage,validated,win));
 fs.writeFileSync(file,JSON.stringify({...trust,product_id:kaka.product_id}));assert.throws(()=>readPackUpdateTrust(file,branded));
});

test('pack plans preserve original Kaka artifact names but use cloned actual App/bundle/EXE/portable identity and isolated runtime names',async()=>{
 const {brandPackPlan,packRuntimeVersion}=await load();
 const old=brandPackPlan(kaka,'1.0.0',mac);
 assert.equal(old.appName,'咔咔创客');assert.equal(old.appBundleId,'cn.kakamaker.desktop');assert.equal(old.macZip,'KakaMaker-1.0.0-mac-arm64.zip');
 assert.deepEqual(old.trustTarget,{...mac,productId:'cn.kakamaker.desktop'});assert.equal(packRuntimeVersion('0.18.21-kaka.2',kaka),'0.18.21-kaka.2');
 const other=brandPackPlan(clone,'1.0.0',win);
 assert.equal(other.appName,'星芽创客');assert.equal(other.packageName,'sprout-maker-desktop');assert.equal(other.appBundleId,clone.product_id);assert.equal(other.winExecutable,'SproutMaker.exe');assert.equal(other.winFolder,'SproutMaker-win32-x64');assert.equal(other.macZip,'SproutMaker-1.0.0-mac-arm64.zip');
 assert.deepEqual(other.trustTarget,{...win,productId:clone.product_id});
 const ver=packRuntimeVersion('0.18.21-kaka.2',clone);assert.notEqual(ver,'0.18.21-kaka.2');assert.equal(ver,packRuntimeVersion('0.18.21-kaka.2',clone));assert(!ver.includes('win32'));assert.notEqual(ver,packRuntimeVersion('0.18.21-kaka.2',{...clone,product_id:'cn.example.another'}));
 assert.throws(()=>brandPackPlan({...clone,ascii_name:'../escape'},'1.0.0',win));assert.throws(()=>brandPackPlan(clone,'1.0.0/evil',win));
});

test('pack must read explicit validated physical brand config and ensure matching engine branding before staging',async t=>{
 const {readPackBrand,assertEngineBrand}=await load(),dir=temp(t),file=path.join(dir,'brand.json');
 assert.throws(()=>readPackBrand(dir));fs.writeFileSync(file,JSON.stringify(clone));assert.deepEqual(readPackBrand(dir),clone);
 fs.writeFileSync(file,JSON.stringify({...clone,extra:'not a brand field'}));assert.throws(()=>readPackBrand(dir));fs.writeFileSync(file,JSON.stringify(clone));
 const hard=path.join(dir,'hard.json');fs.linkSync(file,hard);assert.throws(()=>readPackBrand(dir));fs.unlinkSync(hard);
 const legacy={brand:kaka.product_name,brand_en:kaka.name_en,persona:kaka.persona,engine_version:'0.18.21-kaka.2'};
 assert.equal(assertEngineBrand(legacy,kaka),true);assert.throws(()=>assertEngineBrand(legacy,clone));
 assert.equal(assertEngineBrand({...legacy,...clone,brand:clone.product_name,brand_en:clone.name_en,persona:clone.persona},clone),true);
 assert.throws(()=>assertEngineBrand({...legacy,...clone,product_id:kaka.product_id},clone));
});

function icns(){const b=Buffer.alloc(17);b.write('icns');b.writeUInt32BE(b.length,4);b.write('ic07',8);b.writeUInt32BE(9,12);return b;}
function ico(){const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XtmQAAAAASUVORK5CYII=','base64'),b=Buffer.alloc(22+png.length);b.writeUInt16LE(1,2);b.writeUInt16LE(1,4);b[6]=1;b[7]=1;b.writeUInt16LE(1,10);b.writeUInt16LE(32,12);b.writeUInt32LE(png.length,14);b.writeUInt32LE(22,18);png.copy(b,22);return b;}
test('new brand OS icon is never inherited; only explicit platform-specific ordinary bounded icon containers are used',async t=>{
 const {readPackIcon}=await load(),dir=temp(t),build=path.join(dir,'build');fs.mkdirSync(build);
 assert.equal(readPackIcon(dir,clone,mac),null);assert.equal(readPackIcon(dir,clone,win),null);
 const m=path.join(build,'icon.icns'),w=path.join(build,'icon.ico');
 fs.writeFileSync(m,icns());assert.deepEqual(readPackIcon(dir,clone,mac).bytes,icns());assert.equal(readPackIcon(dir,clone,win),null);
 fs.writeFileSync(m,Buffer.from('icns'));assert.throws(()=>readPackIcon(dir,clone,mac));fs.writeFileSync(m,icns());
 fs.writeFileSync(w,ico());assert.deepEqual(readPackIcon(dir,clone,win).bytes,ico());const wrong=ico();wrong.writeUInt32LE(100,18);fs.writeFileSync(w,wrong);assert.throws(()=>readPackIcon(dir,clone,win));
 const current=JSON.parse(fs.readFileSync(new URL('../brand.json',import.meta.url)));
 if(current.product_id===kaka.product_id){
  for(const [file,target] of [[m,mac],[w,win]]){
   const original=fs.readFileSync(new URL('../build/'+path.basename(file),import.meta.url));
   fs.writeFileSync(file,original);
   assert.deepEqual(readPackIcon(dir,kaka,target).bytes,original);
   assert.throws(()=>readPackIcon(dir,clone,target),{code:'invalid_pack_icon'});
  }
 }
});

test('nested clone cannot silently use a parent Git index',async t=>{
 const {assertIndependentGitRoot}=await load(),dir=temp(t),child=path.join(dir,'clone');
 fs.mkdirSync(child);assert.equal(assertIndependentGitRoot(child,child),true);assert.throws(()=>assertIndependentGitRoot(child,dir));assert.throws(()=>assertIndependentGitRoot(child,''));
});

test('Mac engine source filter excludes explicit private state, credentials and caches before inspecting them; valid modules stay',async()=>{
 const {macEngineSourceEntry}=await load(),ordinary={isSymbolicLink:()=>false,isDirectory:()=>false,isFile:()=>true,nlink:1};
 let inspected=0;
 for(const rel of ['.env','.env.example','kaka/home/.env.prod','kaka/home/.hermes/state.json','kaka/home/.kaka/session.json','kaka/home/.ssh/id_ed25519','agent/.aws/config','agent/.gnupg/private','agent/.config/settings','engine-cache/credentials/token.json','kaka/home/api_key.json','kaka/home/auth.yaml','agent/private.pem','state.sqlite-wal','db.db','agent/run.log','tests/test.py','.venv/lib/site-packages/test.py','agent/__pycache__/code.pyc'])assert.equal(macEngineSourceEntry(rel,()=>{inspected++;return ordinary;}),false,rel);
 assert.equal(inspected,0);
 for(const rel of ['hermes_cli/auth.py','agent/tokenizer.py','agent/secret_scope.py','kaka/home/config.yaml','kaka/home/SOUL.md','LICENSE'])assert.equal(macEngineSourceEntry(rel,()=>{inspected++;return ordinary;}),true,rel);
 assert.equal(inspected,6);
 assert.throws(()=>macEngineSourceEntry('normal.py',()=>({...ordinary,isSymbolicLink:()=>true})));
 assert.throws(()=>macEngineSourceEntry('socket',()=>({...ordinary,isFile:()=>false})));
 assert.throws(()=>macEngineSourceEntry('hardlinked.py',()=>({...ordinary,nlink:2})));
 assert.throws(()=>macEngineSourceEntry('../escape',()=>ordinary));
});

test('Mac staged engine tree audit rejects an unexpected linked or private copied file without traversing its content',async t=>{
 const {auditMacEngineTree}=await load(),dir=temp(t);
 fs.mkdirSync(path.join(dir,'agent'));fs.writeFileSync(path.join(dir,'agent','auth.py'),'ordinary source');
 assert.equal(auditMacEngineTree(dir),true);
 const secret=path.join(dir,'agent','.env');fs.writeFileSync(secret,'synthetic-not-a-real-secret');assert.throws(()=>auditMacEngineTree(dir));fs.unlinkSync(secret);
 const link=path.join(dir,'agent','hard.py');fs.linkSync(path.join(dir,'agent','auth.py'),link);assert.throws(()=>auditMacEngineTree(dir));fs.unlinkSync(link);
 if(process.platform!=='win32'){fs.symlinkSync(path.join(dir,'agent','auth.py'),link);assert.throws(()=>auditMacEngineTree(dir));fs.unlinkSync(link);}
 assert.equal(auditMacEngineTree(dir),true);
});
