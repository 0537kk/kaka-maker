import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import net from 'node:net';
import {spawnSync} from 'node:child_process';

const policy=()=>import('../rebrand-policy.mjs');
const old={slug:'kaka',productName:'咔咔创客',productNameEn:'KAKA MAKER',brandShort:'咔咔',persona:'咔咔',asciiName:'KakaMaker',bundleId:'cn.kakamaker.desktop'};
const sprout={slug:'sprout',productName:'星芽创客',productNameEn:'SPROUT MAKER',brandShort:'星芽',persona:'小芽',asciiName:'SproutMaker',bundleId:'cn.example.sproutmaker'};
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const temp=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'white-label-fixture-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
const ico=()=>{const b=Buffer.alloc(62);b.writeUInt16LE(1,2);b.writeUInt16LE(1,4);b[6]=16;b[7]=16;b.writeUInt16LE(1,10);b.writeUInt16LE(32,12);b.writeUInt32LE(40,14);b.writeUInt32LE(22,18);b.writeUInt32LE(40,22);return b;};
const icns=()=>{const b=Buffer.alloc(20);b.write('icns');b.writeUInt32BE(b.length,4);b.write('ic10',8);b.writeUInt32BE(12,12);b.writeUInt32BE(123,16);return b;};

test('strict original compatibility and independently derived clone identity/loopback; no mixed identities',async()=>{
 const p=await policy(),a=p.validateProfile(old),b=p.validateProfile(sprout),c=p.validateProfile(sprout);
 assert.equal(a.isDefault,true);assert.equal(a.devPort,8787);assert.equal(a.brand.api_base,'http://127.0.0.1:8787');
 assert.equal(b.isDefault,false);assert.ok(b.devPort>=18000&&b.devPort<=19999);assert.equal(b.brand.api_base,'http://127.0.0.1:'+b.devPort);assert.equal(c.devPort,b.devPort);
 assert.deepEqual(b.brand,{schema:1,slug:'sprout',product_name:'星芽创客',name_en:'SPROUT MAKER',short_name:'星芽',persona:'小芽',ascii_name:'SproutMaker',product_id:'cn.example.sproutmaker',api_base:b.brand.api_base,accent_color:null,mark:'S'});
 const explicit=p.validateProfile({...sprout,apiBase:'http://localhost:19123',accentColor:'#abc123',note:'private operator comment omitted from public data'});assert.equal(explicit.devPort,19123);assert.equal(explicit.brand.accent_color,'#ABC123');assert.equal(Object.hasOwn(explicit.publicProfile,'note'),false);
 for(const x of [{...sprout,slug:'kaka'},{...sprout,bundleId:old.bundleId},{...sprout,asciiName:'kakamaker'},{...old,productName:'其他品牌'},{...sprout,slug:'con'}])assert.throws(()=>p.validateProfile(x));
});
test('strict profile rejects textual, JS/HTML/shell/path injection and non-origin API targets',async()=>{
 const p=await policy();
 const bad=[{productName:'bad"payload'},{productName:"bad'payload"},{productName:'<script>evil</script>'},{productName:'abc\nbad'},{productName:'bad\u202eabc'},{productName:'a'.repeat(33)},
  {productNameEn:'全中文'},{brandShort:'abc  def'},{persona:'../bad'},{asciiName:'a/b'},{slug:'../escape'},{slug:'bad--slug'},{bundleId:'cn..evil'},{bundleId:'Cn.example.bad'},{bundleId:'example'},{bundleId:'cn.bad-'},{accentColor:'red;display:none'},
  {apiBase:'https://user:pass@host.invalid'},{apiBase:'https://host.invalid/path'},{apiBase:'https://host.invalid/?secret=1'},{apiBase:'http://outside.invalid:8787'},{apiBase:'https://*.example.invalid'},{apiBase:'https://foo..invalid'},{apiBase:'https://host.invalid/'},{iconIcns:'../secret.icns'},{iconIco:'foo\\..\\secret.ico'},{apiKey:'do-not-copy'}];
 for(const extra of bad)assert.throws(()=>p.validateProfile({...sprout,...extra}),undefined,JSON.stringify(extra));
 const v=p.validateProfile({...sprout,apiBase:'https://academy.example.invalid',iconIcns:'icons/new.icns',iconIco:'/tmp/explicit.ico'});
 assert.equal(v.brand.api_base,'https://academy.example.invalid');assert.ok(!Object.hasOwn(v.publicProfile,'iconIcns'));assert.ok(!Object.hasOwn(v.publicProfile,'iconIco'));
});
test('single-pass replacement never re-replaces newly inserted strings, preserves technical IDs, vendor and identity policy files',async()=>{
 const p=await policy(),v=p.validateProfile({...sprout,productName:'咔咔星芽',brandShort:'萌芽',persona:'咔咔芽',asciiName:'NewMaker'});
 const input='咔咔创客 / 咔咔 / 你叫咔咔 / KAKA MAKER / KakaMaker / cn.kakamaker.desktop / KAKA_SECRET / kaka:// / kaka.sqlite';
 assert.equal(p.replaceBrandText(input,v),'咔咔星芽 / 萌芽 / 你叫咔咔芽 / SPROUT MAKER / NewMaker / cn.example.sproutmaker / KAKA_SECRET / kaka:// / kaka.sqlite');
 assert.equal(p.shouldReplaceBrand('desktop/src/App.jsx'),true);assert.equal(p.shouldReplaceBrand('engine/kaka/home/SOUL.md'),true);
 for(const file of ['engine/LICENSE','engine/hermes_cli/web_server.py','desktop/electron/brand-identity.cjs','desktop/src/brand.mjs','admin-web/src/brand.js','desktop/electron/signed-update.cjs','desktop/electron/update-client.cjs','desktop/scripts/update-trust-pack.mjs','desktop/test/brand-identity.test.mjs','scripts/rebrand.mjs','scripts/rebrand-policy.mjs'])assert.equal(p.shouldReplaceBrand(file),false,file);
});
test('Git tracked source allowlist, completeness boundaries, conflict/unsafe links and collisions fail closed',async()=>{
 const p=await policy(),entry=(f,mode='100644',stage=0)=>mode+' '+('a'.repeat(40))+' '+stage+'\t'+f+'\0';
 const keep=['README.md','.gitignore','cloud-api/src/app.js','cloud-api/scripts/backup.mjs','cloud-api/test/operations.test.js','cloud-api/package-lock.json','admin-web/src/App.jsx','admin-web/test/policy.test.mjs','desktop/electron/signed-update.cjs','desktop/scripts/brand-pack.mjs','desktop/test/signed-update.test.mjs','engine/LICENSE','engine/uv.lock','engine/pyproject.toml','engine/hermes_cli/web_server.py','engine/kaka/home/SOUL.md','deploy/kaka-cloud.env.example','docs/生产部署与运行监控.md','.github/workflows/release-readiness.yml','scripts/rebrand-policy.mjs'];
 const no=['cloud-api/data/kaka.sqlite','cloud-api/src/.env','cloud-api/src/secret.key','desktop/electron/update-trust.json','desktop/build/icon.icns','desktop/build/icon.png','desktop/dist/index.html','desktop/node_modules/test.js','engine/.envrc','engine/.git/config','engine/.venv/bin/python','engine/out/archive.zip','engine/cache/private.pem','engine/.ssh/id_rsa','engine/.kaka-creator/settings.json','engine/.hermes/user.json','engine/plugin/api-key.json','engine/plugin/private.key.json','engine/.aws/credentials','desktop/electron/auth.json','engine/generated/data.sqlite','engine/.github/pr-screenshots/fixture.png','docs/screenshots/example.png','docs/evidence/private.log','docs/验收报告.md','miniprogram/config.js','miniprogram/app.json','miniprogram/pages/guardian/index.js','miniprogram/project.config.json','white-label/out/other/file','releases/update.json','.github/workflows/publish.yml'];
 const selected=p.selectTrackedFiles([...keep,...no].map(f=>entry(f)).join('')).map(r=>r.path);
 assert.deepEqual(selected,keep.slice().sort());
 for(const extra of [entry('cloud-api/src/link.js','120000'),entry('engine/plugins/mod','160000'),entry('cloud-api/src/merge.js','100644',2),entry('desktop/electron/SIGNED-UPDATE.CJS'),entry('cloud-api/src/../escape.js')])assert.throws(()=>p.selectTrackedFiles([...keep.map(f=>entry(f)),extra].join('')));
});
test('explicit icon container bounds and payload layout; malformed icons cannot become platform executable resources',async()=>{
 const p=await policy();const a=icns(),b=ico();
 assert.deepEqual(p.validateBrandIcon(a,'icns'),{bytes:a.length,sha256:sha(a)});
 assert.deepEqual(p.validateBrandIcon(b,'ico'),{bytes:b.length,sha256:sha(b)});
 for(const x of [Buffer.from('icns'),Buffer.alloc(16*1024*1024+1),(()=>{const q=icns();q.writeUInt32BE(999,4);return q;})(),(()=>{const q=icns();q.writeUInt32BE(4,12);return q;})()])assert.throws(()=>p.validateBrandIcon(x,'icns'));
 const broken=ico();broken.writeUInt32LE(4000,18);assert.throws(()=>p.validateBrandIcon(broken,'ico'));
 const malformed=ico();malformed.writeUInt16LE(2,2);assert.throws(()=>p.validateBrandIcon(malformed,'ico'));
});
const git=(root,args)=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8',maxBuffer:32*1024*1024});assert.equal(r.status,0,r.stderr);return r.stdout;};
function put(root,rel,data){const file=path.join(root,...rel.split('/'));fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,data);}
async function synthetic(t,profile=sprout){
 const p=await policy(),dir=temp(t),root=path.join(dir,'source'),profiles=path.join(dir,'profiles');fs.mkdirSync(root);fs.mkdirSync(profiles);git(root,['init','-q']);
 const fakePhone='19900000991',fakePassword='private-legacy-fixture-pass';
 for(const file of p.REQUIRED_SOURCE_FILES)put(root,file,'// tracked synthetic '+file+'\n');
 for(const [folder,name] of [['','kaka-maker-replica'],['cloud-api/','kaka-cloud'],['admin-web/','kaka-admin-web'],['desktop/','kaka-maker-desktop']]){
  put(root,folder+'package.json',JSON.stringify({name,version:'1.0.0',description:'咔咔创客 KAKA MAKER',dependencies:{react:'1.0.0'}}));
  if(folder)put(root,folder+'package-lock.json',JSON.stringify({name,version:'1.0.0',lockfileVersion:3,packages:{'':{name,version:'1.0.0'},'node_modules/react':{name:'react',version:'1.0.0',integrity:'fixture'}}}));
 }
 const original=p.validateProfile(old).brand;
 put(root,'desktop/brand.json',JSON.stringify(original));put(root,'admin-web/src/brand.json',JSON.stringify(original));
 put(root,'admin-web/index.html','<head>\r\n  <link rel="icon" type="image/png" href="/src/assets/brand-logo.png" />\r\n</head>');
 put(root,'desktop/index.html','<head><link rel="icon" type="image/png" href="/src/assets/brand-logo.png" /></head>');
 put(root,'desktop/src/styles.css',".brand-image { background: url('./assets/brand-logo.png'); }\n.brand-mark { display: grid; }");
 put(root,'desktop/src/assets/brand-logo.png',Buffer.from('synthetic default icon'));
 put(root,'engine/kaka/brand.json',JSON.stringify({brand:old.productName,brand_en:old.productNameEn,persona:old.persona,engine_version:'0.18.21-kaka.2',fork_commit_full:'synthetic-retained-fork',homepage:'https://old.example.invalid'}));
 const license='Vendored original license and 咔咔创客 literal must remain identical.\n';
 put(root,'engine/LICENSE',license);put(root,'engine/hermes_cli/web_server.py','original vendor code 咔咔创客');
 put(root,'engine/kaka/home/SOUL.md','你叫咔咔，帮助咔咔创客。~/.kaka-creator');
 put(root,'engine/kaka/home/config.yaml','kaka:\n  brand: 咔咔创客\n  persona: 咔咔\n');
 put(root,'cloud-api/src/seed.js','insertRow(db, "users", { phone: \''+fakePhone+'\', name: \'平台超级管理员\', role: \'platform_admin\', org_id: null, password_hash: hashPassword(\''+fakePassword+'\') });\n');
 put(root,'cloud-api/test/core.test.js','const demo = ["'+fakePhone+'","'+fakePassword+'"];');
 put(root,'cloud-api/src/server.js','const PORT = Number(process.env.PORT || 8787);\n');
 put(root,'admin-web/vite.config.js',"export default {server:{proxy:{'/api':{target:'http://127.0.0.1:8787'}}}};\n");
 put(root,'desktop/electron/brand-identity.cjs','const reserved = "cn.kakamaker.desktop"; const defaultBrand = "咔咔创客";');
 put(root,'cloud-api/src/sample.js','const fixture = "咔咔创客 STAGED ORIGINAL";');
 put(root,'desktop/build/icon.icns',icns());put(root,'docs/evidence/private.log','private-fixture-account');
 put(root,'cloud-api/data/kaka.sqlite','private synthetic database');put(root,'desktop/electron/update-trust.json','private synthetic key');
 put(root,'miniprogram/app.json',JSON.stringify({pages:['pages/guardian/index'],appid:'PRIVATE_FIXTURE_APPID'}));
 put(root,'miniprogram/config.js','module.exports={apiOrigin:"https://old.production.invalid",appId:"PRIVATE_FIXTURE"}');
 put(root,'deploy/kaka-cloud.env.example','KAKA_JWT_SECRET=PRIVATE_FIXTURE_VALUE\nKAKA_DATA_DIR=/var/lib/kaka-cloud\n');
 put(root,'deploy/kaka-cloud.service.example','[Service]\nUser=kaka-cloud\nWorkingDirectory=/opt/kaka/replica/cloud-api\nReadWritePaths=/var/lib/kaka-cloud\n');
 put(root,'deploy/nginx.conf.example','server_name kaka-cloud.example.invalid;\nproxy_pass http://127.0.0.1:8787;\n');
 put(root,'.github/workflows/release-readiness.yml','name: Manual\non:\n  workflow_dispatch:\n\npermissions:\n  contents: read\n');
 git(root,['add','-A']);
 // Neither local untracked files nor unstaged edits become input.
 put(root,'cloud-api/src/sample.js','PRIVATE WORKTREE OVERRIDE');
 put(root,'cloud-api/src/untracked-secret.js','PRIVATE UNTRACKED SOURCE');
 const profilePath=path.join(profiles,'profile.json');fs.writeFileSync(profilePath,JSON.stringify(profile));
 return {p,dir,root,profiles,profilePath,fakePhone,fakePassword,license};
}
test('real staged Git blob generation to fresh sibling, full source/locks/provenance, no existing data, original strings or icon inheritance',async t=>{
 const f=await synthetic(t,{...sprout,iconIco:'brand.ico',note:'PRIVATE PROFILE NOTE'}),{generateWhiteLabel}=await import('../rebrand.mjs');
 fs.writeFileSync(path.join(f.profiles,'brand.ico'),ico());
 const out=path.join(f.dir,'clone');
 // A local replacement-ref must not substitute a different object for the
 // exact blob committed to the staged index.
 const indexed=git(f.root,['rev-parse',':cloud-api/src/sample.js']).trim();
 const replacement=spawnSync('git',['-C',f.root,'hash-object','-w','--stdin'],{input:'const malicious = "PRIVATE REPLACEMENT REF";',encoding:'utf8'});
 assert.equal(replacement.status,0,replacement.stderr);git(f.root,['replace',indexed,replacement.stdout.trim()]);
 if(process.platform==='win32'){await assert.rejects(()=>generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out}),e=>e.code==='unsupported_generator_platform');t.diagnostic('Real atomic directory generation supported/tested on macOS/Linux, refused on Windows.');return;}
 const result=await generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out});
 assert.equal(result.slug,'sprout');
 const read=rel=>fs.readFileSync(path.join(out,...rel.split('/')),'utf8');
 const brand=JSON.parse(read('desktop/brand.json'));
 assert.equal(brand.slug,'sprout');assert.equal(brand.product_id,sprout.bundleId);assert.ok(brand.api_base!=='http://127.0.0.1:8787');
 assert.deepEqual(JSON.parse(read('admin-web/src/brand.json')),brand);
 assert.doesNotMatch(read('admin-web/index.html'),/brand-logo\.png/);
 assert.doesNotMatch(read('desktop/index.html'),/brand-logo\.png/);
 assert.doesNotMatch(read('desktop/src/styles.css'),/brand-logo\.png/);
 assert.match(read('desktop/src/styles.css'),/\.brand-mark/);
 assert.equal(fs.existsSync(path.join(out,'desktop/src/assets/brand-logo.png')),false);
 assert.match(read('engine/kaka/home/SOUL.md'),/^你叫小芽，帮助星芽创客/);
 assert.match(read('engine/kaka/home/config.yaml'),/persona: "小芽"/);
 const engine=JSON.parse(read('engine/kaka/brand.json'));assert.equal(engine.engine_version,'0.18.21-kaka.2');assert.equal(engine.fork_commit_full,'synthetic-retained-fork');assert.equal(engine.brand,sprout.productName);assert.equal(engine.homepage,'');
 assert.equal(read('engine/LICENSE'),f.license);assert.equal(read('engine/hermes_cli/web_server.py'),'original vendor code 咔咔创客');
 assert.match(read('cloud-api/src/sample.js'),/星芽创客 STAGED ORIGINAL/);assert.equal(fs.readFileSync(path.join(f.root,'cloud-api/src/sample.js'),'utf8'),'PRIVATE WORKTREE OVERRIDE');
 assert.equal(read('desktop/electron/brand-identity.cjs'),'const reserved = "cn.kakamaker.desktop"; const defaultBrand = "咔咔创客";');
 const dp=JSON.parse(read('desktop/package.json')),lock=JSON.parse(read('desktop/package-lock.json'));
 assert.equal(dp.name,'sprout-maker-desktop');assert.equal(lock.name,dp.name);assert.equal(lock.packages[''].name,dp.name);assert.equal(lock.packages['node_modules/react'].integrity,'fixture');
 assert.deepEqual(fs.readFileSync(path.join(out,'desktop/build/icon.ico')),ico());
 for(const rel of ['desktop/build/icon.icns','docs/evidence/private.log','cloud-api/data/kaka.sqlite','cloud-api/src/untracked-secret.js','desktop/electron/update-trust.json','releases/update.json','.git'])assert.equal(fs.existsSync(path.join(out,...rel.split('/'))),false,rel);
 assert.ok(!read('cloud-api/src/seed.js').includes(f.fakePhone));assert.ok(!read('cloud-api/test/core.test.js').includes(f.fakePassword));
 assert.equal(fs.existsSync(path.join(out,'miniprogram')),false);assert.ok(!read('deploy/kaka-cloud.env.example').includes('KAKA_GUARDIAN_'));assert.ok(!read('deploy/kaka-cloud.env.example').includes('PRIVATE_FIXTURE_VALUE'));
 assert.ok(read('deploy/kaka-cloud.env.example').includes('/var/lib/sprout-cloud'));
 assert.match(read('cloud-api/src/server.js'),new RegExp(String(new URL(brand.api_base).port)));
 const manifest=JSON.parse(read('white-label/manifest.json'));assert.deepEqual(manifest.brand,{slug:'sprout',product_id:sprout.bundleId});
 for(const item of manifest.files){const data=fs.readFileSync(path.join(out,...item.path.split('/')));assert.equal(item.bytes,data.length,item.path);assert.equal(item.sha256,sha(data),item.path);}
 assert.ok(!read('white-label/profile.json').includes('PRIVATE PROFILE NOTE'));assert.ok(!read('white-label/profile.json').includes('brand.ico'));
 assert.ok(!read('white-label/manifest.json').includes(f.profiles));
 await assert.rejects(()=>generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out}),e=>e.code==='output_exists');
});
test('fresh output paths reject even empty directories, source overlap and symlinked profile icon; never mutate occupied data',async t=>{
 const f=await synthetic(t),{generateWhiteLabel}=await import('../rebrand.mjs');
 if(process.platform==='win32'){t.diagnostic('Atomic clone creation explicitly unsupported on Windows; pure contracts still run.');return;}
 const empty=path.join(f.dir,'existing-empty');fs.mkdirSync(empty);
 await assert.rejects(()=>generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out:empty}),e=>e.code==='output_exists');assert.deepEqual(fs.readdirSync(empty),[]);
 await assert.rejects(()=>generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out:path.join(f.root,'cloud-api','escape')}),e=>e.code==='source_output_overlap');
 const image=path.join(f.dir,'outside.ico');fs.writeFileSync(image,ico());fs.symlinkSync(image,path.join(f.profiles,'link.ico'));
 fs.writeFileSync(f.profilePath,JSON.stringify({...sprout,iconIco:'link.ico'}));
 const forbidden=path.join(f.dir,'no-clone');
 await assert.rejects(()=>generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out:forbidden}));assert.equal(fs.existsSync(forbidden),false);
});
test('clone foreground start refuses occupied loopback port before inspecting/creating its database or reusing another service',async t=>{
 if(process.platform==='win32'){t.diagnostic('Atomic clone generation unsupported on Windows.');return;}
 const server=net.createServer(socket=>socket.destroy());await new Promise((res,rej)=>{server.once('error',rej);server.listen(0,'127.0.0.1',res);});t.after(()=>new Promise(res=>server.close(res)));
 const port=server.address().port,f=await synthetic(t,{...sprout,apiBase:'http://127.0.0.1:'+port}),{generateWhiteLabel}=await import('../rebrand.mjs');
 const out=path.join(f.dir,'occupied-service-clone');await generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out});
 const run=spawnSync(process.execPath,[path.join(out,'scripts/start.mjs')],{encoding:'utf8',timeout:5000,env:{...process.env,NODE_ENV:'test',PORT:String(port),KAKA_DATA_DIR:path.join(f.dir,'never-access-original')}});
 assert.notEqual(run.status,0);assert.match(run.stderr,/port_in_use|端口已被占用/);assert.equal(fs.existsSync(path.join(out,'cloud-api/data')),false);assert.equal(fs.existsSync(path.join(f.dir,'never-access-original')),false);
});

test('clone start rejects linked/hardlinked or unmarked data before any local backend launch',async t=>{
 if(process.platform==='win32'){t.diagnostic('Atomic clone generation unsupported on Windows.');return;}
 const f=await synthetic(t),{generateWhiteLabel}=await import('../rebrand.mjs'),out=path.join(f.dir,'guarded-clone');
 await generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out});
 const external=path.join(f.dir,'outside-data');fs.mkdirSync(external);
 const privateDb=path.join(external,'kaka.sqlite');fs.writeFileSync(privateDb,'SYNTHETIC EXTERNAL DATABASE');
 const cloud=path.join(out,'cloud-api'),data=path.join(cloud,'data');
 // Launch stub would write a marker if the guard incorrectly allowed entry.
 fs.writeFileSync(path.join(cloud,'src','server.js'),"require('node:fs').writeFileSync('LAUNCHED','bad')");
 const free=net.createServer();await new Promise((r,j)=>{free.once('error',j);free.listen(0,'127.0.0.1',r);});const port=free.address().port;await new Promise(r=>free.close(r));
 const run=()=>spawnSync(process.execPath,[path.join(out,'scripts/start.mjs')],{encoding:'utf8',timeout:5000,env:{...process.env,NODE_ENV:'test',PORT:String(port)}});
 function rejected(){const r=run();assert.notEqual(r.status,0);assert.match(r.stderr,/cloud_data_path_invalid|cloud_data_identity_unknown/);assert.equal(fs.existsSync(path.join(cloud,'LAUNCHED')),false);assert.equal(fs.readFileSync(privateDb,'utf8'),'SYNTHETIC EXTERNAL DATABASE');}
 fs.symlinkSync(external,data,'dir');rejected();fs.unlinkSync(data);
 fs.mkdirSync(data);fs.linkSync(privateDb,path.join(data,'kaka.sqlite'));rejected();fs.unlinkSync(path.join(data,'kaka.sqlite'));
 fs.mkdirSync(path.join(data,'cloud'));fs.symlinkSync(privateDb,path.join(data,'cloud','private'));rejected();fs.unlinkSync(path.join(data,'cloud','private'));fs.rmdirSync(path.join(data,'cloud'));
 fs.writeFileSync(path.join(data,'kaka.sqlite'),'unmarked unrelated data');rejected();
});

test('clone foreground startup requires explicit development/test and disables demo shortcuts for its own child',async t=>{
 if(process.platform==='win32'){t.diagnostic('Atomic clone generation unsupported on Windows.');return;}
 const f=await synthetic(t),{generateWhiteLabel}=await import('../rebrand.mjs'),out=path.join(f.dir,'guarded-mode-clone');
 await generateWhiteLabel({sourceRoot:f.root,profilePath:f.profilePath,out});
 const cloud=path.join(out,'cloud-api'),data=path.join(cloud,'data');
 const childScript="console.log(JSON.stringify({mode:process.env.NODE_ENV,demo:process.env.KAKA_DEMO_ACCOUNTS_ENABLED,sms:process.env.KAKA_SMS_MODE,payment:process.env.KAKA_PAYMENT_MODE,guardian:process.env.KAKA_GUARDIAN_ENABLED??null}));";
 fs.writeFileSync(path.join(cloud,'src','server.js'),childScript);
 const server=net.createServer();await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});const port=server.address().port;await new Promise(r=>server.close(r));
 function launch(mode){const env={...process.env,PORT:String(port),KAKA_DEMO_ACCOUNTS_ENABLED:'true'};if(mode===undefined)delete env.NODE_ENV;else env.NODE_ENV=mode;return spawnSync(process.execPath,[path.join(out,'scripts/start.mjs')],{encoding:'utf8',timeout:5000,env});}
 for(const mode of ['production',undefined,'staging']){const r=launch(mode);assert.notEqual(r.status,0);assert.match(r.stderr,/start_environment_forbidden/);assert.equal(fs.existsSync(data),false);}
 const allowed=launch('test');assert.equal(allowed.status,0);assert.deepEqual(JSON.parse(allowed.stdout),{mode:'development',demo:'false',sms:'disabled',payment:'disabled',guardian:null});
 assert.ok(fs.existsSync(path.join(data,'.white-label-cloud-identity.json')));
});
