#!/usr/bin/env node
// Development-only, offline Windows x64 portable build. Never packages on a
// non-Windows host, downloads Electron/Python, changes Mac releases, or signs.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import runtime from '../electron/runtime-platform.cjs';
import {readPackUpdateTrust,stagePackUpdateTrust,verifyPackUpdateTrust} from './update-trust-pack.mjs';
import {readPackBrand,brandPackPlan,packRuntimeVersion,assertEngineBrand,readPackIcon,stagePackIcon,assertIndependentGitRoot} from './brand-pack.mjs';
import {parsePackWinArgs,physicalDirectory,validateWindowsAbsolute,hashPackFile,scanPackTree,copyPackTree,
 selectTrackedEngineFiles,selectTrackedDesktopFiles,copyTrackedFile,verifyWindowsPythonFiles,stageElectronZip,
 skipDependencyPath,skipPythonPath,publishRuntimeArchive,planDependencyRecords,verifyDependencyRecords,fail} from './pack-win-policy.mjs';

const DESKTOP=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),REPLICA=path.dirname(DESKTOP);
const {runtimeTarget,validateRuntimeManifest,preflightRuntimeArchive,assertPe64,systemTarPath}=runtime;
const target={platform:'win32',arch:'x64'};
const safeError=(code,message)=>fail(code,message);
const equalPath=(a,b)=>path.resolve(a).toUpperCase()===path.resolve(b).toUpperCase();
function inside(parent,child){const rel=path.relative(parent,child);return rel===''||!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);}
function exists(p){try{fs.lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
function plainJson(filename){const st=fs.lstatSync(filename);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>32*1024*1024)safeError('invalid_metadata','Invalid local package metadata');return JSON.parse(fs.readFileSync(filename,'utf8'));}
const writeJson=(p,o)=>fs.writeFileSync(p,JSON.stringify(o,null,2)+'\n',{flag:'wx',mode:0o600});
const version=/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
function safeRun(exe,args,{cwd,env,timeout=120000,code='pack_command_failed',maxBuffer=8*1024*1024}={}){
 const result=spawnSync(exe,args,{cwd,env,encoding:'utf8',windowsHide:true,shell:false,timeout,maxBuffer,stdio:['ignore','pipe','pipe']});
 if(result.error||result.status!==0)safeError(code,'A local build step failed; verify the explicitly provided offline inputs');
 return result.stdout;
}
function stageEnvironment(root,systemRoot,pythonPath){
 const temp=path.join(root,'temp'),home=path.join(root,'home');fs.mkdirSync(temp);fs.mkdirSync(home);
 // Do not pass the operator's API credentials, provider URLs, Python or npm
 // configuration, app profile, or token environment to the build probes.
 return {SystemRoot:systemRoot,WINDIR:systemRoot,PATH:[path.join(systemRoot,'System32'),path.join(systemRoot),process.env.PATH||''].join(path.delimiter),
   TEMP:temp,TMP:temp,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,
   NODE_ENV:'production',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_OPTIONAL_LOCKS:'0',
   PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',PYTHONUTF8:'1',...(pythonPath?{PYTHONPATH:pythonPath}:{})};
}
function assertLocalZip(file){
 const fd=fs.openSync(file,'r');
 try{const b=Buffer.alloc(4);if(fs.readSync(fd,b,0,4,0)!==4||!b.equals(Buffer.from([0x50,0x4b,3,4])))safeError('invalid_electron_zip','The pinned local Electron file is not a ZIP archive');}finally{fs.closeSync(fd);}
}
function lockedInstalledVersion(lock,name){
 const want=lock.packages?.['node_modules/'+name]?.version;
 const dir=physicalDirectory(path.join(DESKTOP,'node_modules',...name.split('/')));
 const got=plainJson(path.join(dir,'package.json'));
 if(typeof want!=='string'||! /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(want)||got.name!==name||got.version!==want)safeError('node_dependency_lock_mismatch','Installed Node build dependencies must match desktop/package-lock.json');
 return {version:want,dir};
}
function tracked(env,selector,subtree){const result=safeRun('git',['-C',REPLICA,'ls-files','--stage','-z','--',subtree],{cwd:REPLICA,env,code:'git_index_unavailable',maxBuffer:32*1024*1024});return selector(result);}
function prepareDestination(opts,roots){
 const parent=physicalDirectory(path.dirname(opts.out)),out=path.join(parent,path.basename(opts.out));
 if(exists(out))safeError('output_exists','Choose a new output directory; existing files and directories are never overwritten');
 for(const root of roots)if(inside(root,out)||inside(out,root))safeError('pack_path_overlap','Output may not overlap local runtime inputs');
 // Only an entirely new segregated Windows folder may be placed inside the
 // checkout; never publish into the shared runtime mirror or old Mac builds.
 const checkout=physicalDirectory(REPLICA);
 if(inside(checkout,out)&&!equalPath(out,path.join(checkout,'releases','win32-x64')))safeError('pack_path_overlap','Output must be outside the checkout or the new releases/win32-x64 directory');
 return {out,parent};
}
const PROBE=String.raw`
import sys, os, struct, platform, json, re, pathlib, tomllib, importlib, importlib.metadata as md
site, engine = map(pathlib.Path, sys.argv[1:3])
if sys.platform != 'win32' or sys.implementation.name != 'cpython' or sys.version_info[:2] != (3,12) or struct.calcsize('P') != 8 or platform.machine().upper() not in ('AMD64','X86_64'):
    raise RuntimeError('incorrect Windows Python runtime')
def normalize(v): return re.sub(r'[-_.]+','-',v).lower()
sys.path[:0] = [str(site),str(engine)]
lock = tomllib.loads((engine/'uv.lock').read_text(encoding='utf8'))
allowed = {}
for item in lock.get('package',[]): allowed.setdefault(normalize(item['name']),set()).add(item['version'])
installed = {}
for dist in md.distributions(path=[str(site)]):
    name = normalize(dist.metadata['Name'])
    v = dist.version
    if name in installed or name not in allowed or v not in allowed[name]: raise RuntimeError('dependency outside lock')
    installed[name] = v
from packaging.requirements import Requirement
from packaging.markers import default_environment
marker_env = default_environment()
project = tomllib.loads((engine/'pyproject.toml').read_text(encoding='utf8'))
for entry in project['project']['dependencies']:
    req = Requirement(entry)
    if req.marker and not req.marker.evaluate(marker_env): continue
    value = installed.get(normalize(req.name))
    if value is None or (req.specifier and not req.specifier.contains(value,prereleases=True)): raise RuntimeError('required dependency missing')
# Test the real native dependencies that are required by desktop bootstrap.
for name in ['fastapi','uvicorn','pydantic','pydantic_core','yaml','openai','httpx','websockets','psutil','cryptography','certifi','packaging']:
    module = importlib.import_module(name)
    if not pathlib.Path(module.__file__).resolve().is_relative_to(site.resolve()): raise RuntimeError('unexpected import location')
print(json.dumps({'python_version':platform.python_version(),'dependencies':dict(sorted(installed.items()))},separators=(',',':')))
`;
function probePython(python,site,engine,env){
 const text=safeRun(python,['-I','-S','-B','-c',PROBE,site,engine],{cwd:engine,env,timeout:120000,code:'python_dependency_probe_failed'});
 let value;try{value=JSON.parse(text.trim());}catch{safeError('python_dependency_probe_failed','Standalone Python did not return a valid version/locked dependency inventory');}
 if(! /^3\.12\.(?:0|[1-9]\d{0,3})$/.test(value?.python_version)||!value.dependencies||typeof value.dependencies!=='object'||Object.keys(value.dependencies).length<10)safeError('python_dependency_probe_failed','The provided Windows Python/dependency inputs are incomplete');
 // Verify the exact PYTHONPATH layout used by runtime-bootstrap, without
 // importing the engine or launching any network service.
 const code="import sys,os,fastapi,uvicorn,pydantic,yaml; assert os.path.normcase(sys.argv[1]) in [os.path.normcase(p) for p in sys.path]; print('KAKA_WIN_RUNTIME_OK')";
 const actual=safeRun(python,['-B','-c',code,site],{cwd:engine,env:{...env,PYTHONPATH:site+path.delimiter+engine},timeout:30000,code:'python_runtime_layout_probe_failed'});
 if(actual.trim()!=='KAKA_WIN_RUNTIME_OK')safeError('python_runtime_layout_probe_failed','The portable Python root must respect the runtime PYTHONPATH');
 return value;
}
function copyDesktop(env,stage,appStage,desktopBrand){
 fs.mkdirSync(stage);fs.mkdirSync(appStage);
 for(const rel of tracked(env,selectTrackedDesktopFiles,'desktop')){
  const destination=rel.startsWith('electron/')?path.join(appStage,...rel.split('/')):path.join(stage,...rel.split('/'));
  copyTrackedFile(DESKTOP,rel,destination);
 }
 for(const rel of ['index.html','src/main.jsx','brand.json'])if(!exists(path.join(stage,...rel.split('/'))))safeError('desktop_source_incomplete');
 if(!exists(path.join(appStage,'electron','main.cjs')))safeError('desktop_source_incomplete');
 if(JSON.stringify(readPackBrand(stage))!==JSON.stringify(desktopBrand))safeError('brand_source_changed');
 fs.copyFileSync(path.join(stage,'brand.json'),path.join(appStage,'brand.json'),fs.constants.COPYFILE_EXCL);
}
function fileSums(root){
 return scanPackTree(root,{maxBytes:16*1024**3}).filter(e=>!e.directory).map(e=>({path:e.relative,...hashPackFile(e.full)})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
async function buildWindows(opts){
 const desktopBrand=readPackBrand(DESKTOP),pkg=plainJson(path.join(DESKTOP,'package.json'));
 const brandPlan=brandPackPlan(desktopBrand,pkg.version,target),trustTarget=brandPlan.trustTarget;
 const updateTrust=readPackUpdateTrust(opts.updateTrustPath,trustTarget),brandIcon=readPackIcon(DESKTOP,desktopBrand,target);
 const pythonInput=physicalDirectory(opts.pythonRoot),siteInput=physicalDirectory(opts.sitePackages),zipInput=physicalDirectory(opts.electronZipDir);
 verifyWindowsPythonFiles(pythonInput);
 const {out,parent}=prepareDestination(opts,[pythonInput,siteInput,zipInput]);
 const systemRoot=validateWindowsAbsolute(process.env.SystemRoot||process.env.SYSTEMROOT||'');
 const tar=systemTarPath({platform:'win32',systemRoot,isPackaged:true});
 const tarStat=fs.lstatSync(tar);
 if(!tarStat.isFile()||tarStat.isSymbolicLink()||!equalPath(fs.realpathSync(tar),tar))safeError('trusted_system_tar_missing','Windows System32 tar.exe is required');
 const lock=plainJson(path.join(DESKTOP,'package-lock.json'));
 if(! /^\d+\.\d+\.\d+$/.test(pkg.version))safeError('invalid_metadata','Invalid desktop version');
 const nodeBuild={};for(const name of ['electron','@electron/packager','vite','@vitejs/plugin-react','react','react-dom','ws'])nodeBuild[name]=lockedInstalledVersion(lock,name);
 const stage=fs.mkdtempSync(path.join(parent,'.kaka-win-build-'));let ownStage=fs.lstatSync(stage);
 try{
  const env=stageEnvironment(stage,systemRoot);
  const gitTop=safeRun('git',['-C',REPLICA,'rev-parse','--show-toplevel'],{cwd:REPLICA,env,code:'git_index_unavailable'});
  assertIndependentGitRoot(REPLICA,gitTop);
  const payload=path.join(stage,'runtime-tree'),engine=path.join(payload,'engine'),pythonRoot=path.join(payload,'runtime','python');
  const site=path.join(engine,'.venv','Lib','site-packages'),mirror=path.join(stage,'result','runtime-mirror'),result=path.dirname(mirror),zipStage=path.join(stage,'electron-zip');
  fs.mkdirSync(engine,{recursive:true});fs.mkdirSync(path.dirname(pythonRoot),{recursive:true});fs.mkdirSync(mirror,{recursive:true});fs.mkdirSync(zipStage);
  const ez=stageElectronZip({zipDir:zipInput,stageDir:zipStage,electronVersion:nodeBuild.electron.version,expectedSha256:opts.electronSha256});
  assertLocalZip(path.join(zipStage,ez.filename));
  for(const rel of tracked(env,selectTrackedEngineFiles,'engine'))copyTrackedFile(path.join(REPLICA,'engine'),rel,path.join(engine,...rel.split('/')));
  fs.mkdirSync(path.dirname(site),{recursive:true});
  const wheelPlan=planDependencyRecords(siteInput);
  copyPackTree(siteInput,site,{prefix:'engine/.venv/Lib/site-packages',skip:wheelPlan.skip,archive:true});
  verifyDependencyRecords(site,wheelPlan);
  copyPackTree(pythonInput,pythonRoot,{prefix:'runtime/python',skip:skipPythonPath,archive:true});
  verifyWindowsPythonFiles(pythonRoot);
  const tree=scanPackTree(payload,{archive:true});
  for(const e of tree)if(!e.directory&&/\.(?:exe|dll|pyd)$/i.test(e.relative))assertPe64(e.full);
  const python=path.join(pythonRoot,'python.exe'),probe=probePython(python,site,engine,env);
  const brand=plainJson(path.join(engine,'kaka','brand.json'));
  assertEngineBrand(brand,desktopBrand);
  const runtimeVersion=packRuntimeVersion(brand.engine_version,desktopBrand),engineVersion=String(brand.upstream_engine||'').match(/^hermes-agent ([0-9]+\.[0-9]+\.[0-9]+)$/)?.[1];
  if(typeof runtimeVersion!=='string'||!version.test(runtimeVersion)||!engineVersion)safeError('invalid_engine_metadata');
  const archivePath=path.join(stage,'runtime-build.tar.gz');
  safeRun(tar,['--format','ustar','-czf',archivePath,'-C',payload,'engine','runtime'],{cwd:payload,env,timeout:20*60*1000,code:'windows_ustar_failed'});
  // The shared bootstrap parser verifies the full archive before release. No
  // links, extended headers, traversal, extra tar stream, or count mismatch.
  const archiveProof=await preflightRuntimeArchive(archivePath,target);
  const ordinary=tree.filter(e=>!e.directory);
  if(archiveProof.fileCount!==ordinary.length||archiveProof.totalBytes!==ordinary.reduce((n,e)=>n+e.size_bytes,0))safeError('runtime_archive_mismatch');
  const archive=publishRuntimeArchive(archivePath,mirror,target),tarName=archive.file;
  const t=runtimeTarget('win32','x64'),checks=[...new Set([...t.criticalPaths,'engine/kaka/brand.json'])].map(rel=>({path:rel,...hashPackFile(path.join(payload,...rel.split('/')))}));
  const manifest={schema:2,name:'kaka-hermes-runtime-manifest',platform:'win32',arch:'x64',appVersion:pkg.version,runtimeVersion,engineVersion,
    pythonVersion:probe.python_version,model:{id:'kaka-local',mode:'offline-demo'},brand:{name:desktopBrand.product_name,en:desktopBrand.name_en,persona:desktopBrand.persona,slug:desktopBrand.slug,product_id:desktopBrand.product_id,engine_version:brand.engine_version,fork_commit:brand.fork_commit,fork_commit_full:brand.fork_commit_full},
    archive,mirrorBases:[opts.mirrorBase],engineRoot:t.engineRoot,python:t.python,sitePackages:t.sitePackages,checks};
  validateRuntimeManifest(manifest,target);
  const manifestPath=path.join(mirror,'runtime-manifest-win32-x64.json');writeJson(manifestPath,manifest);
  const resources=path.join(stage,'extra-resources');fs.mkdirSync(resources);
  const updateTrustResource=stagePackUpdateTrust(resources,updateTrust,trustTarget);
  const stagedIcon=stagePackIcon(resources,brandIcon);
  fs.copyFileSync(manifestPath,path.join(resources,'runtime-manifest.json'),fs.constants.COPYFILE_EXCL);
  writeJson(path.join(resources,'update.json'),{name:desktopBrand.product_name,version:pkg.version,channel:'development-unsigned',platform:'win32-x64',feed_url:'',notes:['仅 Windows x64 开发测试，未执行代码签名，不适合正式分发。'],engine:{version:runtimeVersion,manifest:'runtime-manifest.json',tarball:tarName,sha256:archive.sha256}});
  const renderer=path.join(stage,'renderer'),appStage=path.join(stage,'app-source');
  copyDesktop(env,renderer,appStage,desktopBrand);
  safeRun(process.execPath,[path.join(DESKTOP,'scripts','pack-win-renderer.mjs'),renderer,path.join(appStage,'dist')],{cwd:stage,env,timeout:180000,code:'renderer_build_failed'});
  if(!fs.lstatSync(path.join(appStage,'dist','index.html')).isFile())safeError('renderer_build_failed');
  fs.mkdirSync(path.join(appStage,'node_modules'));
  copyPackTree(nodeBuild.ws.dir,path.join(appStage,'node_modules','ws'),{skip:skipDependencyPath});
  writeJson(path.join(appStage,'package.json'),{name:brandPlan.packageName,productName:brandPlan.asciiName,version:pkg.version,description:desktopBrand.name_en+' development portable application',author:desktopBrand.name_en,private:true,main:'electron/main.cjs',dependencies:{ws:nodeBuild.ws.version}});
  scanPackTree(appStage);
  const packOut=path.join(stage,'pack-output'),packTemp=path.join(stage,'pack-tmp');fs.mkdirSync(packOut);fs.mkdirSync(packTemp);
  const {packager}=await import('@electron/packager');
  const built=await packager({dir:appStage,out:packOut,tmpdir:packTemp,name:brandPlan.asciiName,executableName:brandPlan.asciiName,platform:'win32',arch:'x64',...(stagedIcon?{icon:stagedIcon}:{}),
    electronVersion:nodeBuild.electron.version,electronZipDir:zipStage,appVersion:pkg.version,asar:true,prune:false,overwrite:false,quiet:true,
    win32metadata:{CompanyName:desktopBrand.name_en,FileDescription:desktopBrand.name_en+' development unsigned','requested-execution-level':'asInvoker'},
    extraResource:[path.join(resources,'runtime-manifest.json'),path.join(resources,'update.json'),...(updateTrustResource?[updateTrustResource]:[])]});
  if(!Array.isArray(built)||built.length!==1||!inside(packOut,built[0])||!equalPath(path.dirname(built[0]),packOut))safeError('electron_pack_failed');
  const packaged=physicalDirectory(built[0]),exe=path.join(packaged,brandPlan.winExecutable);
  assertPe64(exe);
  const appAsar=path.join(packaged,'resources','app.asar'),embedded=path.join(packaged,'resources','runtime-manifest.json');
  if(hashPackFile(appAsar).bytes<1||hashPackFile(embedded).sha256!==hashPackFile(manifestPath).sha256)safeError('electron_pack_failed');
  verifyPackUpdateTrust(path.join(packaged,'resources'),updateTrust,trustTarget);
  scanPackTree(packaged);
  const portable=path.join(result,brandPlan.winFolder);fs.renameSync(packaged,portable);
  writeJson(path.join(result,'BUILD-UNSIGNED.json'),{kind:'windows-development-portable',platform:'win32',arch:'x64',development_unsigned:true,signing_performed:false,installer_generated:false,app_version:pkg.version,product_id:desktopBrand.product_id,brand_slug:desktopBrand.slug,
    electron_version:nodeBuild.electron.version,electron_zip_sha256:ez.sha256,python_version:probe.python_version,runtime_version:runtimeVersion,archive_sha256:archive.sha256,
    engine_lock_sha256:hashPackFile(path.join(engine,'uv.lock')).sha256,desktop_lock_sha256:hashPackFile(path.join(DESKTOP,'package-lock.json')).sha256,
    dependency_versions:probe.dependencies,wheel_record_distributions:wheelPlan.distributions,wheel_record_files:wheelPlan.files.length,created_at:new Date().toISOString(),warning:'Development-only unsigned build. Verify the locked Electron version is supported, sign and test on Windows before distribution.'});
  const sums=fileSums(result);fs.writeFileSync(path.join(result,'SHA256SUMS.txt'),sums.map(e=>e.sha256+'  '+e.path).join('\n')+'\n',{flag:'wx',mode:0o600});
  // Publish only into our new exclusive destination. BUILD-UNSIGNED.json is
  // moved last as the completion marker; failure never deletes user output.
  fs.mkdirSync(out,{recursive:false,mode:0o700});
  for(const name of ['runtime-mirror',brandPlan.winFolder,'SHA256SUMS.txt','BUILD-UNSIGNED.json']){
   const dest=path.join(out,name);if(exists(dest))safeError('output_exists');fs.renameSync(path.join(result,name),dest);
  }
  return {ok:true,kind:'windows-development-portable',platform:'win32',arch:'x64',development_unsigned:true,installer_generated:false,files:sums.length,electron_version:nodeBuild.electron.version,python_version:probe.python_version,runtime_version:runtimeVersion};
 }finally{
  try{const now=fs.lstatSync(stage);if(now.isDirectory()&&!now.isSymbolicLink()&&now.dev===ownStage.dev&&now.ino===ownStage.ino)fs.rmSync(stage,{recursive:true,force:true});}catch{}
 }
}

try{
 const opts=parsePackWinArgs(process.argv.slice(2));
 const report=await buildWindows(opts);
 console.log(JSON.stringify(report));
}catch(e){
 // CI diagnostics contain code locations only. Do not expose environment or file contents.
 if (process.env.GITHUB_ACTIONS === 'true') {
   const locations = String(e?.stack || '').match(/(?:pack-win(?:-policy|-renderer)?\.mjs|runtime-platform\.cjs):\d+:\d+/g);
   if (locations) console.error('Packaging failure locations:', locations.slice(0,8).join(', '));
 }
 console.error(JSON.stringify({ok:false,code:typeof e?.code==='string'&&/^[a-z0-9_]{1,80}$/.test(e.code)?e.code:'windows_pack_failed',message:'Windows development package was not completed. No installer or production signature was created.'}));
 process.exitCode=1;
}
