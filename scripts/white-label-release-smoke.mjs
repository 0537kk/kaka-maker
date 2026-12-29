#!/usr/bin/env node
// Generate an entirely synthetic brand from the current approved Git index,
// compile both renderers and run isolated actual browser/Electron visual identity.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';import {createRequire} from 'node:module';import {fileURLToPath,pathToFileURL} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {chromium,_electron:electron}=createRequire(import.meta.url)('../admin-web/node_modules/playwright-core');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-white-label-smoke-'));
const out=path.join(scratch,'clone'),profilePath=path.join(scratch,'profile.json'),userData=path.join(scratch,'userdata'),cloud=path.join(scratch,'cloud-data'),home=path.join(scratch,'home'),tmp=path.join(scratch,'tmp');
for(const d of [userData,cloud,home,tmp])fs.mkdirSync(d,{mode:0o700});
const profile={slug:'sprout-smoke',productName:'星芽创客演练',productNameEn:'SPROUT MAKER TEST',brandShort:'星芽',persona:'小芽',asciiName:'SproutMakerSmoke',bundleId:'cn.example.sproutsmoke',accentColor:'#2a9d8f',note:'Synthetic local brand validation'};
fs.writeFileSync(profilePath,JSON.stringify(profile));
const env={PATH:process.env.PATH||'/usr/bin:/bin:/usr/sbin:/sbin',HOME:home,TMPDIR:tmp,LANG:'en_US.UTF-8',GIT_OPTIONAL_LOCKS:'0',NODE_ENV:'test',KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_DATA_DIR:cloud,KAKA_DB:path.join(cloud,'kaka.sqlite')};
let app,db,browser,client;
function run(command,args,cwd=root){const r=spawnSync(command,args,{cwd,env,encoding:'utf8',timeout:120000,maxBuffer:12*1024*1024});if(r.status!==0){console.error((r.stderr||r.stdout||r.error?.message||'command failed').slice(-2000));assert.fail('Synthetic clone step failed: '+command+' '+String(r.status));}return r.stdout;}
try{
 run(process.execPath,['scripts/rebrand.mjs',profilePath,'--out',out]);
 assert.ok(!fs.existsSync(path.join(out,'.git'))&&!fs.existsSync(path.join(out,'cloud-api','data')));
 for(const rel of ['desktop/brand.json','admin-web/src/brand.json','cloud-api/package-lock.json','admin-web/package-lock.json','desktop/package-lock.json','engine/uv.lock','engine/hermes_cli/web_server.py','cloud-api/src/safety-reports.js','desktop/electron/signed-update.cjs','scripts/classroom-release-rehearsal.mjs'])assert.ok(fs.existsSync(path.join(out,rel)),rel);
 assert.ok(!fs.existsSync(path.join(out,'releases','update-trust.json'))&&!fs.existsSync(path.join(out,'desktop','build','icon.icns')));
 const brand=JSON.parse(fs.readFileSync(path.join(out,'desktop','brand.json'),'utf8'));
 assert.equal(brand.product_id,profile.bundleId);assert.equal(brand.slug,profile.slug);assert.equal(brand.mark,'S');assert.equal(brand.accent_color,profile.accentColor.toUpperCase());assert.notEqual(brand.api_base,'http://127.0.0.1:8787');
 for(const project of ['cloud-api','admin-web','desktop']){
  fs.symlinkSync(path.join(root,project,'node_modules'),path.join(out,project,'node_modules'),'dir');
  const pkg=JSON.parse(fs.readFileSync(path.join(out,project,'package.json'),'utf8')),lock=JSON.parse(fs.readFileSync(path.join(out,project,'package-lock.json'),'utf8'));
  assert.equal(lock.name,pkg.name);assert.equal(lock.packages[''].name,pkg.name);
 }
 console.log('PASS generated synthetic brand has complete indexed source and locks, distinct API/identity, no inherited private data, original icon or trust');
 run('npm',['run','build'],path.join(out,'admin-web'));run('npm',['run','build:renderer'],path.join(out,'desktop'));
 assert.ok(fs.existsSync(path.join(out,'admin-web','dist','index.html'))&&fs.existsSync(path.join(out,'desktop','dist','index.html')));
 const oldEnv={};for(const [key,value] of Object.entries(env)){if(!['NODE_ENV','KAKA_JWT_SECRET','KAKA_DATA_DIR','KAKA_DB'].includes(key))continue;oldEnv[key]=process.env[key];process.env[key]=value;}
 const {openDb}=await import(pathToFileURL(path.join(out,'cloud-api','src','db.js')));
 const {buildApp}=await import(pathToFileURL(path.join(out,'cloud-api','src','app.js')));
 db=openDb(path.join(cloud,'kaka.sqlite'));app=await buildApp({db,cloudDir:path.join(cloud,'cloud')});const base=await app.listen({port:0,host:'127.0.0.1'});
 browser=await chromium.launch({executablePath:process.env.KAKA_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,args:['--no-sandbox']});
 const ctx=await browser.newContext({viewport:{width:1440,height:1000}});await ctx.route('**/*',r=>r.request().url().startsWith(base+'/')||r.request().url().startsWith('data:')?r.continue():r.abort());
 const adminPage=await ctx.newPage();await adminPage.goto(base+'/login');await adminPage.waitForFunction(n=>document.body.innerText.includes(n),profile.productName,{timeout:15000});
 console.log('PASS both generated renderers compiled and actual branded admin screen opened on isolated Fastify');
 const exe=path.join(root,'desktop','node_modules','electron','dist','Electron.app','Contents','MacOS','Electron');
 client=await electron.launch({executablePath:exe,args:[path.join(out,'desktop')],cwd:path.join(out,'desktop'),timeout:30000,env:{...env,KAKA_USER_DATA:userData,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:base,KAKA_PYTHON:path.join(scratch,'intentionally-disabled-python'),KAKA_RUNTIME_DIR:path.join(scratch,'runtime'),KAKA_RUNTIME_MIRROR:base+'/runtime',KAKA_DEVTOOLS:''}});
 const desk=await client.firstWindow({timeout:30000});await desk.waitForFunction(()=>!!window.kaka?.app?.info,null,{timeout:15000});
 const info=await desk.evaluate(()=>window.kaka.app.info());assert.equal(info.name,profile.productName);assert.equal(info.en,profile.productNameEn);assert.equal(info.persona,profile.persona);assert.equal(info.apiBase,base);
 const native=await client.evaluate(({app})=>({name:app.getName(),userData:app.getPath('userData')}));assert.equal(fs.realpathSync(native.userData),fs.realpathSync(userData));
 const marker=JSON.parse(fs.readFileSync(path.join(userData,'.brand-identity.json'),'utf8'));assert.equal(marker.slug,profile.slug);assert.equal(marker.product_id,profile.bundleId);
 const update=await desk.evaluate(()=>window.kaka.app.checkUpdate());assert.equal(update.status,'not_configured');
 console.log('PASS actual branded Electron uses its own ownership marker and default unsigned/unconfigured update trust (3/3)');
}finally{await client?.close();await browser?.close();await app?.close();db?.close();fs.rmSync(scratch,{recursive:true,force:true});}
