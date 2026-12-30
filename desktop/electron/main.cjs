// 咔咔创客 · Electron 主进程
// 负责：窗口与安全边界、项目目录读写、本机引擎（阿飞）子进程生命周期、云端会话代理。
const { app, BrowserWindow, ipcMain, protocol, safeStorage, Menu, shell, dialog } = require('electron');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { HermesRuntime } = require('./hermes-runtime.cjs');
const { RuntimeBootstrap } = require('./runtime-bootstrap.cjs');
const {createUpdateClient,offlineUpdateInfo,errorResult:updateErrorResult}=require('./update-client.cjs');
const {loadBrandConfig,initializeBrandIdentity,verifyBrandStorage,isDefaultBrand}=require('./brand-identity.cjs');
const {safeProjectRelative,assertPe64,completePythonAllowed}=require('./runtime-platform.cjs');
const institutionProfile=require('./server-profile.cjs');
const projectTransfer=require('./project-transfer.cjs');
const { decodeMediaDataUrl, downloadMediaUrl, saveMediaAsset } = require('./media-assets.cjs');
const studentMediaReview=require('./media-review-policy.cjs');
const { capabilitiesFromMe, identityValid, desktopAllowed, sessionFailure } = require('./session-policy.cjs');
const {accountStorage,serverIdentity,safeAccountPath,assertCleanTree,anonymousRuntime,legacyProjectsPresent}=require('./account-storage.cjs');
const {classroomSource,classroomFromContext,checkClassroomContext,meetingGatewayPath}=require('./classroom-project.cjs');
const {CODE_MODEL_ID,CODE_GATEWAY,CODE_MEETING_TEMPLATE,validUpstreamModelId,namedGatewayPath}=require('./named-model.cjs');
const {VISION_PATH,normalizeVisionBinding,validateVisionPayload,matchesVisionBinding,visionMeetingPath}=require('./vision-policy.cjs');
const {ASR_PATH,normalizeAsrBinding,validateAsrRequest,asrPoints,matchesAsrBinding,asrMeetingPath,assertAsrResult}=require('./asr-policy.cjs');
const {ROOT:KNOWLEDGE_ROOT,ANSWER_PATH:KNOWLEDGE_ANSWER,normalizeKnowledgeModels,validateKnowledgeSend,assertResolvedReferences,assertKnowledgeAnswer,samePin,knowledgeAnswerPath}=require('./knowledge-policy.cjs');
const {ROOT:TEACHING_ROOT,MCP_PATH,PROTOCOL:MCP_PROTOCOL,SKILLS:TEACHING_SKILLS,normalizeCatalog:normalizeTeachingCatalog,intersectMcpTools,prepareToolArguments,normalizeToolResult,normalizeSkill}=require('./teaching-policy.cjs');
const {ROOT:SHARE_ROOT,CAP:SHARE_CAP,MAX_SHARE_PNG,SHARE_PNG_PREFIX,assertOwnedWork,assertPublishedRevision,validateShareScreenshot,prepareShareRequest,normalizeShareDto,prepareShareIssue,safePublicShareUrl}=require('./public-share-policy.cjs');
const {listCheckpoints,createCheckpoint,previewCheckpoint,restoreCheckpoint,hasPendingCheckpointRecovery,recoverCheckpointRestore,recoverAccountCheckpoints}=require('./checkpoint-storage.cjs');
const {EDUCATION_LIMITS,NATIVE_LIMITS,readBoundedSource,buildPythonLaunch,minimalPythonEnv,ManagedPythonRun}=require('./python-execution.cjs');
const {CHAT_ARCHIVE_LIMITS,encodeCurrentMessages,currentChatState,readCurrentChat,listChatArchives,readChatArchive,startNewChat,hasPendingChatArchive,recoverChatArchive,recoverAccountChatArchives}=require('./chat-archives.cjs');
const recovery=require('./password-recovery.cjs');
const accountSecurity=require('./account-security.cjs');
const demoStatusPolicy=require('./demo-status.cjs');
const protection=require('./student-protection.cjs');
const {normalizePackageEntitlement,packageModelProblem,assertPackagePaid}=require('./package-entitlement.cjs');
const {ORG_RATE_CODE,retryHeaderSeconds,orgRateMessage}=require('./org-rate-limit.cjs');
const safetyReport=require('./safety-report-policy.cjs');
const courseAssets=require('./course-assets.cjs');
const materials=require('./creative-materials.cjs');
const privacyPolicy=require('./privacy-policy.cjs');
const referenceMedia=require('./reference-media-policy.cjs');
const {createMicPermission}=require('./mic-policy.cjs');
const {pathToFileURL}=require('node:url');

const APP_ROOT = path.join(__dirname, '..');
const RENDERER_DIST = path.join(APP_ROOT, 'dist');
const BRAND_CONFIG=loadBrandConfig(path.join(APP_ROOT,'brand.json'));
const brandStartup=initializeBrandIdentity(app,BRAND_CONFIG,{userDataOverride:process.env.KAKA_USER_DATA,apiOverride:process.env.KAKA_CLOUD_API});
let API_BASE=brandStartup.apiBase;
let profileState=null,profileInvalid=false,profileCheck=null,profileOperation=null,profileRestartPending=false;
const profileLocked=Boolean(process.env.KAKA_CLOUD_API);
const BRAND={name:BRAND_CONFIG.product_name,en:BRAND_CONFIG.name_en,persona:BRAND_CONFIG.persona};

const DEV_ENGINE_ROOT = path.join(__dirname, '..', '..', 'engine');
const runtimeManifestPath = () => app.isPackaged
  ? path.join(process.resourcesPath, 'runtime-manifest.json')
  : process.env.KAKA_RUNTIME_MANIFEST||path.join(__dirname, '..', '..', 'releases', 'runtime-mirror',process.platform==='win32'?'runtime-manifest-win32-x64.json':'runtime-manifest.json');
let packagedManifest = null;
if (app.isPackaged) {
  try {const file=runtimeManifestPath(),st=fs.statSync(file);if(!st.isFile()||st.size>1024*1024)throw Error('invalid manifest');packagedManifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* startup will report a friendly manifest error */ }
}
let brandMeta = { engine_version: '0.18.21-kaka.2', persona: BRAND.persona, share_site: false };
if (packagedManifest && packagedManifest.brand) brandMeta = { ...brandMeta, ...packagedManifest.brand };
else {
  try { brandMeta = { ...brandMeta, ...JSON.parse(fs.readFileSync(path.join(DEV_ENGINE_ROOT, 'kaka', 'brand.json'), 'utf8')) }; } catch { /* use defaults */ }
}

let activeRuntimeEnv = null;
let bootstrapRuntime = null;
let pipelinePromise = null;
let pipelineGeneration = 0;
let cloudModelCatalog = { mode: 'demo', source: 'local', default_model: 'kaka-local', models: [], allow_demo_fallback: true, provider_configured: false, upstream_model: null, error: null };
let preferredModelId = null;
let sessionDefaultModel=null,packageSelectionRequired=null;
let namedSelectionRequired=false; // 已选编程模型失效后，恢复也须由本人重新选择。
let modelSelectionOperation=null;
let catalogRefreshSequence=0;
let reasoningPreferences = {};
let appliedModelSignature = null;
let runtimeMeetingId=null; // 全部真实模型续轮使用检查过的课堂路径，下一次个人创作先恢复默认路径。
let engineStartOperation=null;
let visionOperation=null;
let asrOperation=null;
let referenceOperation=null,referenceReceipt=null;
let teachingOperation=null;
let sharingOperation=null;
let refreshingModels = false;
const engineDir = () => app.isPackaged ? path.join(activeRuntimeEnv?.engineRoot || path.join(userData || '', 'runtime-env', 'engine'), 'kaka') : process.env.KAKA_ENGINE_DIR||path.join(DEV_ENGINE_ROOT,'kaka');
const engineRootDir = () => app.isPackaged ? (activeRuntimeEnv?.engineRoot || path.join(userData || '', 'runtime-env', 'engine')) : process.env.KAKA_ENGINE_ROOT||DEV_ENGINE_ROOT;

let mainWindow = null;
let userData = '';
let projectsRoot = null;
let activeAccount=null;
let session = { token: null, user: null, org: null };
let sessionVerified = false;
let studentProtection=null,studentProtectionRead=null,studentRealSelected=false;
let sessionEpoch=0;
let authOperation=0;
let pendingLogin=null,pendingLoginBusy=false,accountSecurityOperation=null,logoutDrain=null;
const loginTransitions=new Set();
let recoveryOperation=null,recoveryChallenge=null;
let courseAssetOperation=null;
let creativeTransferOperation=null;
let runtimeDrain=Promise.resolve();
const retiredRuntimes=new Set(),retiringRuntimePromises=new Map();
let deferredRuntime=false,deferredRuntimeStage='下次创作将启动新会话';
const engineTaskBindings=new Map(),teachingReadOperations=new Set(),mediaPollOperations=new Set();
let hermesRuntime = null;
let shuttingDown = false;
const projectRuns = new Map();
const projectGenerations=new Map(),pendingProjectWrites=new Set(),syncLeases=new Map();
let checkpointOperation=null;
let activeRunProject=null,activationSequence=0,activationPending=null,pythonRunDrain=Promise.resolve({ok:true});
const usedRunIds=new Map();
let quitRunDrainPending=false;

protocol.registerSchemesAsPrivileged([
  { scheme: 'kaka', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const trustedRendererUrl=()=>!app.isPackaged&&process.env.KAKA_DEV_URL?new URL(process.env.KAKA_DEV_URL).href:pathToFileURL(path.join(RENDERER_DIST,'index.html')).href;
const micPermit=createMicPermission({owner:()=>mainWindow?.webContents,trustedUrl:trustedRendererUrl,
  isCurrent:c=>Boolean(c&&sameRunProject(c.projectId,c.expectedEpoch,c.expectedGeneration)&&c.expectedEpoch===sessionEpoch&&signedIn('ai.use')&&signedIn('work.manage')&&signedIn('work.read')),
  onStop:id=>{try{mainWindow?.webContents.send('mic:stopped',{recordId:id});}catch{}}
});
function retireLocalMultimodal(){micPermit.revoke();referenceReceipt=null;}
// ---------------------------------------------------------------------------
// 安全路径工具
// ---------------------------------------------------------------------------
function safeProjectId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('非法的项目标识');
  return id;
}
function projectPath(target,{mustExist=false}={}) {
  if(!activeAccount||!projectsRoot)throw new Error('当前无已验证的本机账号目录');
  return safeAccountPath(activeAccount,target,{mustExist});
}
function projectDir(id) {
  if(!activeAccount||!projectsRoot)throw new Error('当前无已验证的本机账号目录');
  projectPath(projectsRoot,{mustExist:true});
  return projectPath(path.join(projectsRoot,safeProjectId(id)));
}
function requireExistingProject(id) {
  const meta=readMeta(id);
  if(!meta)throw new Error('项目不存在或已被删除');
  return meta;
}
function storageSummary(){
  let current=null;
  if(activeAccount&&projectsRoot&&signedIn('work.read')){
    try{current=projectPath(projectsRoot,{mustExist:true});}catch{/* 不公开无效账号目录 */}
  }
  return {projects:current,legacy_projects_pending:legacyProjectsPresent(userData)};
}
function runtimeUserData(){
  const storage=activeAccount||anonymousRuntime(userData);
  return assertCleanTree(storage,storage.runtime);
}
function safeRel(rel) {return safeProjectRelative(rel,{platform:process.platform});}

function resolveIn(base, rel) {
  const abs = path.resolve(base, ...rel.split('/'));
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error('文件不能越出当前项目目录');
  return projectPath(abs);
}
function atomicWrite(abs, content) {
  const tmp=`${abs}.kaka-tmp-${crypto.randomBytes(12).toString('hex')}`;
  try { fs.writeFileSync(tmp,content,{flag:'wx',mode:0o600});fs.renameSync(tmp,abs); }catch(e){try{fs.rmSync(tmp,{force:true});}catch{/* ignore */}throw e;}
}
function mimeOf(file) {
  const ext = path.extname(file).toLowerCase();
  return ({
    '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
    '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
  })[ext] || 'application/octet-stream';
}

// ---------------------------------------------------------------------------
// 项目存储（只允许经 /me 确认的服务器、机构、账号对应根；旧共同目录不读取、不迁移）
// ---------------------------------------------------------------------------
const nowIso = () => new Date().toISOString();
function invalidateRecoveredProject(id){
  retireLocalMultimodal();
  projectGenerations.set(id,generationFor(id)+1);
  if(activeRunProject?.id===id)activeRunProject=null;
  // A recovered journal may have committed a tree or conversation change.
  // Never resume any pre-recovery Hermes context on that project.
  deferredRuntime=true;deferredRuntimeStage='已恢复本机记录，下次创作将启动新会话';runtimeMeetingId=null;engineTaskBindings.clear();
}
function recoverProjectLocalRecords(id){
  const rid=safeProjectId(id);if(!activeAccount)return;
  if(hasPendingCheckpointRecovery(activeAccount,rid)){
    if(!checkpointIdle())throw checkpointError('作品恢复尚未完成，当前仍有写入任务；暂时禁止访问。','checkpoint_recovery_required');
    if(recoverCheckpointRestore(activeAccount,rid))invalidateRecoveredProject(rid);
  }
  if(hasPendingChatArchive(activeAccount,rid)){
    if(!chatIdle())throw chatFailureError('会话归档尚未完成，当前仍有写入任务；暂时禁止访问。','chat_archive_recovery_required');
    if(recoverChatArchive(activeAccount,rid))invalidateRecoveredProject(rid);
  }
}
function readMeta(id) {
  recoverProjectLocalRecords(id);
  const file=projectPath(path.join(projectDir(id),'meta.json'));
  try {
    const meta=JSON.parse(fs.readFileSync(file,'utf8'));
    return meta&&meta.id===id?meta:null;
  }catch{return null;}
}
function writeMeta(id, meta) {
  const dir = projectDir(id);
  fs.mkdirSync(dir, { recursive: true });
  atomicWrite(projectPath(path.join(dir,'meta.json')),JSON.stringify(meta,null,2));
  return meta;
}
function listProjectFiles(id) {
  const base = projectDir(id);
  const out = [];
  const walk = (dir, prefix = '', depth = 0) => {
    if (depth > 6) return;
    let entries = [];
    try { entries=fs.readdirSync(projectPath(dir,{mustExist:true}),{withFileTypes:true}); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.kaka-tmp')) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      try{safeRel(rel);}catch{continue;}
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel, depth + 1);
      else if(entry.isFile()){
        try{const size=fs.statSync(projectPath(path.join(dir,entry.name),{mustExist:true})).size;out.push({path:rel,size});}catch{/* 跳过链接和无效文件 */}
      }
    }
  };
  walk(base);
  return out.sort((a, b) => (a.path === 'index.html' ? -1 : b.path === 'index.html' ? 1 : a.path.localeCompare(b.path)));
}

function runFailure(message,code='run_unavailable'){return {ok:false,code,error:message};}
function sameRunProject(id,epoch,generation){return activeRunProject?.id===id&&activeRunProject.epoch===epoch&&activeRunProject.generation===generation&&generationFor(id)===generation;}
function nativeRunAllowed(meta){
  return completePythonAllowed(process.platform)&&['teacher','org_admin'].includes(session.user?.role)&&signedIn('class.read')&&!Object.hasOwn(meta||{},'classroom');
}
function runIdentity(epoch,generation,id){
  if(!Number.isSafeInteger(epoch)||epoch!==sessionEpoch||!Number.isSafeInteger(generation)||generation<0)throw Object.assign(new Error('需要当前已验证的登录和作品文件版本。'),{code:'session_changed'});
  requireProject('work.read','work.manage');safeProjectId(id);
  if(generationFor(id)!==generation)throw Object.assign(new Error('作品文件版本已变化，请重新加载后运行。'),{code:'project_generation_changed'});
}
function runContextValid(rec,{active=true}={}){
  return rec&&rec.epoch===sessionEpoch&&signedIn('work.manage')&&signedIn('work.read')&&generationFor(rec.projectId)===rec.generation&&
    (!active||sameRunProject(rec.projectId,rec.epoch,rec.generation));
}
function emitProjectRun(rec,evt) {
  if(!runContextValid(rec))return;
  try {
    if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('project-run:event',{
      runId:rec.runId,projectId:rec.projectId,path:rec.path,epoch:rec.epoch,generation:rec.generation,mode:rec.mode,sourceHash:rec.sourceHash,...evt});
  }catch{/* window may be gone */}
}
function pythonForProjectRun(mode) {
  // Educational mode never accepts an arbitrary executable or provider from
  // the renderer. A developer-only explicit absolute interpreter override is
  // supported; packaged builds use the verified installed runtime.
  let cmd,sitePaths=[];
  const installed=activeRuntimeEnv||bootstrapRuntime?.env;
  if(!app.isPackaged&&process.env.KAKA_PYTHON)cmd=process.env.KAKA_PYTHON;
  else if(installed?.python){
    cmd=installed.python;
    sitePaths=[installed.sitePackages,installed.engineRoot].filter(p=>typeof p==='string'&&path.isAbsolute(p));
  }else if(!app.isPackaged)cmd=path.join(DEV_ENGINE_ROOT,'.venv',...(process.platform==='win32'?['Scripts','python.exe']:['bin','python']));
  if(typeof cmd!=='string'||!path.isAbsolute(cmd))throw Object.assign(new Error('本机 Python 运行环境尚未准备好；不会切换到其他解释器。'),{code:'runner_unavailable'});
  try{const st=app.isPackaged?fs.lstatSync(cmd):fs.statSync(cmd);if(!st.isFile()||app.isPackaged&&(st.isSymbolicLink()||st.nlink!==1))throw Error('not file');if(process.platform==='win32'){if(app.isPackaged)assertPe64(cmd);}else fs.accessSync(cmd,fs.constants.X_OK);}
  catch{throw Object.assign(new Error('本机 Python 解释器不可用；请检查已安装的运行环境。'),{code:'runner_unavailable'});}
  return {cmd,sitePaths:mode==='native'?sitePaths:[]};
}
function privateRunDirectory(storage){
  // The restricted interpreter's cwd, HOME and temp are empty per-run
  // directories under the verified account, never the project or Hermes home.
  // Do not use ambient HOME/TMPDIR or a renderer-supplied path.
  runtimeUserData(); // retain existing authenticated runtime-directory integrity check
  const parent=safeAccountPath(storage,path.join(storage.root,'python-runs'));
  fs.mkdirSync(parent,{recursive:true,mode:0o700});safeAccountPath(storage,parent,{mustExist:true});
  const root=safeAccountPath(storage,path.join(parent,'run-'+crypto.randomBytes(16).toString('hex')));
  fs.mkdirSync(root,{mode:0o700});
  const st=fs.lstatSync(safeAccountPath(storage,root,{mustExist:true}));
  const parts={};for(const name of ['cwd','home','tmp']){const at=safeAccountPath(storage,path.join(root,name));fs.mkdirSync(at,{mode:0o700});parts[name]=safeAccountPath(storage,at,{mustExist:true});}
  return {...parts,root,dev:st.dev,ino:st.ino};
}
function cleanupRunDirectory(storage,dirs){
  try{
    const root=safeAccountPath(storage,dirs.root,{mustExist:true}),st=fs.lstatSync(root);
    if(st.isDirectory()&&st.dev===dirs.dev&&st.ino===dirs.ino)fs.rmSync(root,{recursive:true,force:true});
  }catch{/* Do not follow or remove a replaced native-mode directory. */}
}
function finishProjectRun(rec,evt) {
  if(!rec||rec.final)return;
  rec.final=true;projectRuns.delete(rec.runId);
  if(rec.dirs)cleanupRunDirectory(rec.storage,rec.dirs);
  emitProjectRun(rec,evt);
}
function stopProjectRun(rec,reason='stopped'){
  if(!rec||rec.final||!rec.child)return Promise.resolve({ok:true,alreadyExited:true});
  if(rec.controller)return rec.controller.stop(reason);
  // Legacy synthetic fixtures or a partially initialized child. Still signal
  // the owned handle immediately; never count it as confirmed exited.
  try{rec.child.kill('SIGTERM');}catch{}
  return Promise.resolve({ok:false,code:'run_exit_unconfirmed',error:'尚未确认旧进程退出。'});
}
async function stopProjectRunsForProject(id=null,reason='stopped'){
  const selected=[...projectRuns.values()].filter(r=>id===null||r.projectId===id);
  const results=await Promise.all(selected.map(r=>stopProjectRun(r,reason)));
  return results.find(r=>!r.ok)||{ok:true};
}
async function activateRunProject(envelope={}){
  if(!envelope||Object.keys(envelope).some(k=>!['id','expectedEpoch','expectedGeneration'].includes(k)))return runFailure('作品激活参数不合法。','run_invalid');
  const {id,expectedEpoch,expectedGeneration}=envelope;
  let operation;
  try{
    runIdentity(expectedEpoch,expectedGeneration,id);
    requireExistingProject(id);rejectCheckpointWriter();
    if(sameRunProject(id,expectedEpoch,expectedGeneration)&&!activationPending)return {ok:true,projectId:id,generation:expectedGeneration};
    operation={seq:++activationSequence,epoch:expectedEpoch,id};activationPending=operation;
    if(creativeTransferOperation?.action==='import'&&creativeTransferOperation.req.projectId!==id)creativeTransferOperation.controller.abort();
    retireLocalMultimodal();activeRunProject=null; // discard old output immediately
    const stopped=await stopProjectRunsForProject(null,'activation_changed');
    if(activationPending!==operation||operation.seq!==activationSequence||expectedEpoch!==sessionEpoch)return runFailure('作品或登录会话已切换。','activation_changed');
    if(!stopped.ok||projectRuns.size)return runFailure(stopped.error||'尚未确认旧 Python 进程退出。','run_exit_unconfirmed');
    runIdentity(expectedEpoch,expectedGeneration,id);requireExistingProject(id);rejectCheckpointWriter();
    activeRunProject={id,epoch:expectedEpoch,generation:expectedGeneration};
    return {ok:true,projectId:id,generation:expectedGeneration};
  }catch(e){return runFailure(e.message||'无法激活作品。',e.code||'forbidden');}
  finally{if(activationPending===operation)activationPending=null;}
}
function matchingRun({runId,projectId,expectedEpoch,expectedGeneration}={},requireActive=true){
  runIdentity(expectedEpoch,expectedGeneration,projectId);
  if(requireActive&&!sameRunProject(projectId,expectedEpoch,expectedGeneration))throw Object.assign(new Error('请先打开当前作品后操作。'),{code:'activation_changed'});
  if(typeof runId!=='string'||!/^[A-Za-z0-9_-]{12,100}$/.test(runId))throw Object.assign(new Error('运行任务标识无效。'),{code:'run_invalid'});
  const rec=projectRuns.get(runId),known=usedRunIds.get(runId);
  const matches=x=>x.projectId===projectId&&x.generation===expectedGeneration&&x.epoch===expectedEpoch;
  if(rec&&(!runContextValid(rec,{active:requireActive})||!matches(rec))||known&&!matches(known))
    throw Object.assign(new Error('运行任务不属于当前作品和登录会话。'),{code:'run_scope_mismatch'});
  if(!rec&&!known&&!requireActive){
    // Stopping a not-yet-started request is allowed only in the verified
    // current project, and reserves its ID so a late start cannot run.
    if(!sameRunProject(projectId,expectedEpoch,expectedGeneration)||usedRunIds.size>=4096)
      throw Object.assign(new Error('运行任务不属于当前作品。'),{code:'run_scope_mismatch'});
    requireExistingProject(projectId);usedRunIds.set(runId,{projectId,epoch:expectedEpoch,generation:expectedGeneration});
  }
  return rec;
}

function moveProjectFileToTrash(id, rel) {
  const root = projectDir(id);
  const abs = resolveIn(root, rel);
  const lst = fs.lstatSync(abs);
  if (!lst.isFile() || lst.isSymbolicLink()) throw new Error('只能删除工作区里的单个普通文件');
  const trash=projectPath(path.join(activeAccount.trash,'files'));
  fs.mkdirSync(trash,{recursive:true,mode:0o700});
  const dest=projectPath(path.join(trash,`${id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${path.basename(abs)}`));
  fs.renameSync(abs,dest);
  let parent = path.dirname(abs);
  while (parent !== root && parent.startsWith(root + path.sep)) {
    try { if (fs.readdirSync(parent).length !== 0) break; fs.rmdirSync(parent); } catch { break; }
    parent = path.dirname(parent);
  }
  return { ok: true, path: rel, trashed: true };
}
function readChats(id) {
  // Invalid or incomplete history is never silently interpreted as an empty
  // conversation that the next renderer save could overwrite.
  return readCurrentChat(activeAccount,safeProjectId(id)).messages;
}
function moveProjectToTrash(id) {
  const dir = projectDir(id);
  requireExistingProject(id);
  const trash=projectPath(path.join(activeAccount.trash,'projects'));
  fs.mkdirSync(trash,{recursive:true,mode:0o700});
  const dest=projectPath(path.join(trash,`${id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`));
  // 同一账号内移动，失败则保留源目录，不以删除作为兜底。
  fs.renameSync(dir,dest);
  // 保持原来最近20个项目回收副本的规则，仅处理当前账号路径。
  try{
    const items=fs.readdirSync(trash,{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>projectPath(path.join(trash,x.name))).sort((a,b)=>fs.lstatSync(b).mtimeMs-fs.lstatSync(a).mtimeMs);
    for(const old of items.slice(20))fs.rmSync(projectPath(old),{recursive:true,force:true});
  }catch{/* 不影响已完成的移动 */}
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 会话持久化：优先系统钥匙串加密，失败则仅保留本次会话内存态
// ---------------------------------------------------------------------------
function sessionFile() { return path.join(userData, 'session.bin'); }
function sessionBinding(){return {slug:BRAND_CONFIG.slug,product_id:BRAND_CONFIG.product_id,server_hash:serverIdentity(API_BASE)};}
function matchesSessionBinding(binding){
  // Original unbound encrypted legacy records remain compatible. A clone
  // never adopts an unbound or another brand/server's cached token.
  if(binding===undefined)return isDefaultBrand(BRAND_CONFIG);
  const expected=sessionBinding();return binding&&typeof binding==='object'&&Object.keys(binding).sort().join(',')==='product_id,server_hash,slug'&&Object.keys(expected).every(k=>binding[k]===expected[k]);
}
function persistSession() {
  if (process.env.KAKA_NO_KEYCHAIN) return;
  try {
    if(!sessionVerified||!session.token||!safeStorage.isEncryptionAvailable())return;
    const encrypted = safeStorage.encryptString(JSON.stringify({...session,binding:sessionBinding()})).toString('base64');
    atomicWrite(sessionFile(),encrypted);
  } catch { /* keychain 不可用时不落地任何明文凭证 */ }
}
function restoreSession() {
  if(process.env.KAKA_NO_KEYCHAIN||!accountSecurity.secureAuthTransport(API_BASE))return;
  try {
    if (!fs.existsSync(sessionFile()) || !safeStorage.isEncryptionAvailable()) return;
    const st=fs.lstatSync(sessionFile());if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>1024*1024)return;
    const raw = Buffer.from(fs.readFileSync(sessionFile(), 'utf8'), 'base64');
    const parsed = JSON.parse(safeStorage.decryptString(raw));
    if (parsed && typeof parsed.token === 'string'&&matchesSessionBinding(parsed.binding)) session = { token: parsed.token, user: parsed.user || null, org: parsed.org || null };
  } catch { try { fs.rmSync(sessionFile(), { force: true }); } catch { /* ignore */ } }
}
function clearSession() {
  retireLocalMultimodal();referenceOperation=null;
  pendingLogin=null;pendingLoginBusy=false;accountSecurityOperation=null;
  recoveryChallenge=null;
  if(courseAssetOperation){courseAssetOperation.controller.abort();courseAssetOperation=null;}
  if(creativeTransferOperation){creativeTransferOperation.controller.abort();creativeTransferOperation=null;}
  studentProtection=null;studentProtectionRead=null;studentRealSelected=false;
  sessionVerified = false;
  activeAccount=null;projectsRoot=null;
  sessionEpoch+=1;activeRunProject=null;activationSequence++;activationPending=null;usedRunIds.clear();
  pythonRunDrain=stopProjectRunsForProject(null,'session_revoked');
  runtimeMeetingId=null;engineStartOperation=null;visionOperation=null;asrOperation=null;teachingOperation=null;sharingOperation=null;
  checkpointOperation=null;syncLeases.clear();projectGenerations.clear();deferredRuntime=false;deferredRuntimeStage='下次创作将启动新会话';engineTaskBindings.clear();
  session = { token: null, user: null, org: null };
  cloudModelCatalog = localModelCatalog('signed-out');
  preferredModelId = null;sessionDefaultModel=null;packageSelectionRequired=null;namedSelectionRequired=false;modelSelectionOperation=null;refreshingModels=false;catalogRefreshSequence++;
  reasoningPreferences = {};
  try { fs.rmSync(sessionFile(), { force: true }); } catch { /* ignore */ }
}

function expireSession(result) {
  if (!session.token) return;
  authOperation+=1;clearSession();
  try {
    mainWindow?.webContents.send('auth:invalidated', { status: result?.status || 401, error: {
      code: result?.error?.code || 'session_revoked', message: result?.error?.message || '登录已失效，请重新登录',
    } });
  } catch { /* 窗口已关闭 */ }
  // 立即关闭带旧身份的 Hermes 网关与进行中的创作。
  restartRuntimePipeline().catch(()=>{});
}
function signedIn(capability) {
  return sessionVerified && desktopAllowed(session.user,session.org,capability);
}
function requireProject(...caps){
  if(!activeAccount||!projectsRoot||!caps.every(cap=>signedIn(cap)))throw new Error('当前账号没有本机作品访问权限，请重新登录或联系机构管理员。');
  projectPath(projectsRoot,{mustExist:true});
}
function requireExpectedEpoch(expected){
  if(expected!=null&&expected!==sessionEpoch)throw Object.assign(new Error('登录会话已变更，已停止操作。'),{code:'session_changed',status:409});
}
function ensureSameSession(epoch,...caps){
  if(epoch!==sessionEpoch)throw new Error('登录会话已变更，已停止操作。');
  requireProject(...caps);
}
function changedSession(){return {ok:false,status:409,error:{message:'登录会话已变更，旧请求已丢弃',code:'session_changed'}};}

// Checkpoint operations hold the main-process writer gate across the awaited
// runtime drain, then complete the filesystem transaction synchronously.
const checkpointError=(message,code='checkpoint_busy',status=409)=>Object.assign(new Error(message),{code,status});
const checkpointFailure=e=>({ok:false,status:e.status||409,error:{code:e.code||'checkpoint_unavailable',message:e.message||'检查点操作未完成。'}});
const generationFor=id=>projectGenerations.get(id)||0;
function requireFileGeneration(id,expected){
  const actual=generationFor(id);
  if(expected!==undefined&&expected!==actual||actual>0&&expected!==actual)
    throw checkpointError('作品文件版本已因恢复改变，请重新加载作品后操作。','project_generation_changed');
}
function checkpointIdle({allowOwn=null}={}){
  return (!checkpointOperation||checkpointOperation===allowOwn)&&!activationPending&&!projectRuns.size&&!engineStartOperation&&!hermesRuntime?.active&&
    !modelSelectionOperation&&!refreshingModels&&!visionOperation&&!asrOperation&&!referenceOperation&&!micPermit.busy()&&!pendingProjectWrites.size&&!syncLeases.size;
}
function requireCheckpointIdle(options){
  if(!checkpointIdle(options))throw checkpointError('请先停止运行/创作，完成文件保存、媒体生成或云同步，再进行检查点操作。');
}
function rejectCheckpointWriter(){
  if(checkpointOperation)throw checkpointError(checkpointOperation.kind==='chat'?'正在归档并开启新会话，请等待完成。':'作品检查点操作正在进行，请等待恢复完成。');
}
function projectWriter(id,epoch,generation,{allowSync=false,allowCreativeImport=null}={}){
  if(creativeTransferOperation?.action==='import'&&creativeTransferOperation!==allowCreativeImport)throw checkpointError('正在导入已授权素材，请等待完成或取消。','material_import_busy');
  requireExpectedEpoch(epoch);requireProject('work.manage');
  const rid=safeProjectId(id);
  rejectCheckpointWriter();
  // A pending crash journal can be discovered on this very call; ensure
  // recovery has advanced the file generation BEFORE accepting any write.
  recoverProjectLocalRecords(rid);requireFileGeneration(rid,generation);
  if(projectRuns.size)throw checkpointError('本机 Python 正在运行或等待退出，请先停止。','python_busy');
  if(!allowSync&&syncLeases.has(rid))throw checkpointError('作品正在同步或发布，请等待操作完成。','project_sync_busy');
  return rid;
}
function registerPendingWrite(projectId){
  const op={epoch:sessionEpoch,projectId};pendingProjectWrites.add(op);return op;
}
function checkpointProject(projectId,epoch){
  if(!Number.isSafeInteger(epoch)||epoch!==sessionEpoch)throw checkpointError('登录会话已变更，请重新打开本机作品。','session_changed');
  if(!signedIn('work.read')||!signedIn('work.manage'))throw checkpointError('当前账号没有本人作品检查点权限。','forbidden',403);
  requireProject('work.read','work.manage');return requireExistingProject(safeProjectId(projectId));
}
async function checkpointRequest(action,envelope={}){
  const fields={list:[],create:['label'],preview:['checkpointId'],restore:['checkpointId','expectedTreeHash','expectedCheckpointHash','confirmed']};
  if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)||Object.keys(envelope).some(k=>!['projectId','expectedEpoch',...fields[action]].includes(k)))
    return checkpointFailure(checkpointError('检查点请求包含不合法字段。','checkpoint_invalid',400));
  const {projectId,expectedEpoch,checkpointId,label,expectedTreeHash,expectedCheckpointHash,confirmed}=envelope;
  let op;
  try{
    requireCheckpointIdle();checkpointProject(projectId,expectedEpoch);
    const storage=activeAccount;
    op={projectId,epoch:expectedEpoch};checkpointOperation=op;
    let data;
    if(action==='list')data=listCheckpoints(storage,projectId);
    else if(action==='create')data=createCheckpoint(storage,projectId,{label,reason:'manual'});
    else if(action==='preview')data=previewCheckpoint(storage,projectId,checkpointId);
    else{
      if(confirmed!==true||typeof expectedTreeHash!=='string'||typeof expectedCheckpointHash!=='string'||
        !/^[a-f0-9]{64}$/.test(expectedTreeHash)||!/^[a-f0-9]{64}$/.test(expectedCheckpointHash))
        throw checkpointError('必须先比较文件变化，并明确确认恢复。','checkpoint_confirmation_required',400);
      // Reject a stale preview before touching the idle runtime.
      const fresh=previewCheckpoint(storage,projectId,checkpointId);
      if(fresh.currentTreeHash!==expectedTreeHash||fresh.checkpointTreeHash!==expectedCheckpointHash)
        throw checkpointError('自上次预览后，项目或检查点文件已发生变化；请重新比较。','checkpoint_conflict');
      deferredRuntime=true;deferredRuntimeStage='旧创作会话已停止，等待本机恢复结果';runtimeMeetingId=null;
      const stopped=await restartRuntimePipeline({start:false});
      if(checkpointOperation!==op||expectedEpoch!==sessionEpoch||storage!==activeAccount)return changedSession();
      if(!stopped.ok)throw checkpointError(stopped.error||'无法确认 Hermes 已退出，未恢复文件。','runtime_exit_unconfirmed');
      checkpointProject(projectId,expectedEpoch);requireCheckpointIdle({allowOwn:op});
      // The storage transaction rechecks both hashes, makes a complete
      // pre-restore checkpoint and retains managed metadata/chats.
      try{data=restoreCheckpoint(storage,projectId,checkpointId,{expectedTreeHash,expectedCheckpointHash});}
      catch(e){if(e.code==='checkpoint_recovery_required')projectGenerations.set(projectId,generationFor(projectId)+1);throw e;}
      const fileGeneration=generationFor(projectId)+1;projectGenerations.set(projectId,fileGeneration);
      data={...data,fileGeneration};deferredRuntimeStage='本机文件已恢复，下次创作将启动新会话';
      // Keep the engine stopped. A further explicit engine:start, and only
      // that action, may open a new runtime/session on the recovered tree.
      emitEngine({type:'gateway',state:'idle',stage:'本机文件已恢复，下次创作将启动新会话',error:null,...modelDisplayMeta(effectiveModelConfig())});
    }
    return {ok:true,data};
  }catch(e){return expectedEpoch!==sessionEpoch?changedSession():checkpointFailure(e);}
  finally{if(checkpointOperation===op)checkpointOperation=null;}
}


// Same exclusive writer gate as a checkpoint, but only the current persisted
// chats.json is journaled. A new conversation does not alter source files,
// title, cloud IDs/revisions or classroom association.
const chatFailureError=(message,code='chat_busy',status=409)=>Object.assign(new Error(message),{code,status});
const chatFailure=e=>({ok:false,status:e.status||409,error:{code:e.code||'chat_unavailable',message:e.message||'本机会话操作未完成。'}});
function chatIdle(options){
  return checkpointIdle(options)&&!sharingOperation&&!teachingOperation&&!teachingReadOperations.size&&!mediaPollOperations.size;
}
function requireChatIdle(options){
  if(!chatIdle(options))throw chatFailureError('请先完成创作、Python 运行、文件保存、媒体、同步或分享操作，再开启新对话。');
}
function chatProject(projectId,epoch,generation){
  runIdentity(epoch,generation,projectId);
  if(!sameRunProject(projectId,epoch,generation))throw chatFailureError('当前作品或会话版本已变化，请重新打开作品。','activation_changed');
  const meta=requireExistingProject(projectId);
  // readMeta may have completed a pending transaction and revoked the old
  // project's activation. Never return or operate on its new state as though
  // the caller still held the old generation.
  runIdentity(epoch,generation,projectId);
  if(!sameRunProject(projectId,epoch,generation))throw chatFailureError('当前作品或会话版本已变化，请重新打开作品。','activation_changed');
  return meta;
}
function recoverAccountLocalRecords(storage){
  const files=recoverAccountCheckpoints(storage),chats=recoverAccountChatArchives(storage);
  for(const id of new Set([...files.recovered,...chats.recovered]))invalidateRecoveredProject(id);
  return {blocked:[...files.blocked,...chats.blocked]};
}
async function chatRequest(action,envelope={}){
  const fields={current:[],list:[],read:['archiveId'],startNew:['label','expectedCurrentHash','confirmed']};
  if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)||Object.keys(envelope).some(key=>!['projectId','expectedEpoch','expectedGeneration',...fields[action]].includes(key)))
    return chatFailure(chatFailureError('会话请求包含不合法字段。','chat_archive_invalid',400));
  const {projectId,expectedEpoch,expectedGeneration,archiveId,label,expectedCurrentHash,confirmed}=envelope;
  let op;
  try{
    requireChatIdle();chatProject(projectId,expectedEpoch,expectedGeneration);
    const storage=activeAccount;
    if(action==='current')return {ok:true,data:currentChatState(storage,projectId)};
    if(action==='list')return {ok:true,data:listChatArchives(storage,projectId)};
    if(action==='read')return {ok:true,data:readChatArchive(storage,projectId,archiveId)};
    if(confirmed!==true||typeof expectedCurrentHash!=='string'||!/^[a-f0-9]{64}$/.test(expectedCurrentHash)||
       typeof label!=='string'||!label.trim()||label.trim().length>80||/[\x00-\x1f\x7f]/.test(label))
      throw chatFailureError('请填写有效的单行会话名称，并在查看当前落盘记录后明确确认。','chat_archive_invalid',400);
    // The renderer's previous successful save and current-state read must
    // describe this exact persisted transcript. Never archive stale UI data.
    const fresh=currentChatState(storage,projectId);
    if(fresh.currentHash!==expectedCurrentHash)throw chatFailureError('自上次确认后，当前聊天记录已经变化，请重新预览。','chat_archive_conflict');
    // Reuse all existing checkpoint write/AI/Python/sync gates while waiting
    // for actual Hermes children to terminate, not just a session.close RPC.
    op={kind:'chat',projectId,epoch:expectedEpoch,generation:expectedGeneration};checkpointOperation=op;
    deferredRuntime=true;deferredRuntimeStage='正在安全结束旧创作会话';runtimeMeetingId=null;
    const stopped=await restartRuntimePipeline({start:false});
    if(checkpointOperation!==op||storage!==activeAccount||expectedEpoch!==sessionEpoch)return changedSession();
    if(!stopped.ok){deferredRuntimeStage='旧创作引擎尚未确认退出，聊天未变更';throw chatFailureError(stopped.error||'无法确认旧 Hermes 已退出，当前聊天未归档。','runtime_exit_unconfirmed');}
    chatProject(projectId,expectedEpoch,expectedGeneration);requireChatIdle({allowOwn:op});
    let result;
    try{result=startNewChat(storage,projectId,{label:label.trim(),expectedCurrentHash});}
    catch(e){
      deferredRuntimeStage='本机会话未完成归档，请刷新并确认';
      if(e.code==='chat_archive_recovery_required'){projectGenerations.set(projectId,generationFor(projectId)+1);activeRunProject=null;}
      throw e;
    }
    const fileGeneration=generationFor(projectId)+1;projectGenerations.set(projectId,fileGeneration);
    activeRunProject=null;activationSequence++;activationPending=null;
    deferredRuntimeStage='已开启新对话，下次创作将启动全新 Hermes 会话';
    emitEngine({type:'gateway',state:'idle',stage:deferredRuntimeStage,error:null,...modelDisplayMeta(effectiveModelConfig())});
    return {ok:true,data:{...result,fileGeneration}};
  }catch(e){return expectedEpoch!==sessionEpoch?changedSession():chatFailure(e);}
  finally{if(checkpointOperation===op)checkpointOperation=null;}
}

// A native lease spans the entire renderer sync/publish workflow, not just
// a single HTTP request. The renderer cannot upload a stale readSnapshot after
// restoration, invent a destination work id, or end an in-flight request.
const WORK_ROOT='/api/org/cloud/works';
function checkedSyncLease(projectId,expectedEpoch,lockId,operation){
  if(!Number.isSafeInteger(expectedEpoch)||expectedEpoch!==sessionEpoch)throw checkpointError('登录会话已变更。','session_changed');
  requireProject('work.manage','work.read');rejectCheckpointWriter();
  const id=safeProjectId(projectId),lease=syncLeases.get(id);
  if(!lease||lease.epoch!==expectedEpoch||lease.lockId!==lockId||lease.ended||lease.operation!==operation)
    throw checkpointError('云端操作需要当前本人作品的有效同步锁。','sync_lock_required',403);
  requireFileGeneration(id,lease.generation);requireExistingProject(id);
  return lease;
}
function syncSnapshotHash(files){
  if(!Array.isArray(files)||files.some(f=>!f||typeof f.path!=='string'||typeof f.content!=='string'||(f.encoding!==undefined&&!['utf8','base64'].includes(f.encoding))))
    throw checkpointError('上传文件与本机同步快照不符。','sync_snapshot_changed');
  return crypto.createHash('sha256').update(JSON.stringify(files.map(f=>[f.path,f.content,f.encoding||'utf8']))).digest('hex');
}
function endLease(lease){
  if(!lease)return;
  lease.ended=true;
  if(!lease.inflight&&syncLeases.get(lease.id)===lease)syncLeases.delete(lease.id);
}
async function leasedCloudWrite(endpoint,body,projectId,expectedEpoch,lockId){
  let lease=null,registered=false;
  const match=/^\/api\/org\/cloud\/works\/([1-9]\d*)\/(revisions|publish|unpublish)$/.exec(endpoint);
  const operation=!match||match[2]==='revisions'?'sync':match[2];
  try{
    lease=checkedSyncLease(projectId,expectedEpoch,lockId,operation);
    if(lease.inflight)throw checkpointError('上一项云端操作尚未完成。','project_sync_busy');
    const meta=requireExistingProject(projectId);
    if(endpoint===WORK_ROOT){
      if(!lease.snapshotHash||body?.project_id!==projectId||lease.workId)
        throw checkpointError('请先读取此同步锁绑定的本机作品快照。','sync_snapshot_changed');
    }else if(match?.[2]==='revisions'){
      if(!lease.snapshotHash||Number(match[1])!==lease.workId||syncSnapshotHash(body?.files)!==lease.snapshotHash)
        throw checkpointError('上传版本必须来自此锁已读取的精确本机快照和云端作品。','sync_snapshot_changed');
    }else{
      if(!match||Number(match[1])!==meta.cloudWorkId)throw checkpointError('只能发布当前云端作品。','sync_binding_changed',403);
    }
    lease.inflight=true;registered=true;
    if(operation!=='sync'){
      const w=await cloudFetch('GET',WORK_ROOT+'/'+meta.cloudWorkId);
      checkedSyncLease(projectId,expectedEpoch,lockId,operation);
      if(!w.ok)return w;
      assertOwnedWork(w.data?.data,requireExistingProject(projectId),session.user);
    }
    const r=await cloudFetch('POST',endpoint,body);
    if(expectedEpoch!==sessionEpoch)return changedSession();
    if(lease.ended)throw checkpointError('云端操作锁已结束；请重新核对服务端状态，不要重复上传。','sync_lock_ended');
    checkedSyncLease(projectId,expectedEpoch,lockId,operation);
    if(r.ok&&endpoint===WORK_ROOT){
      const w=r.data?.data,source=classroomSource(meta);
      if(!Number.isSafeInteger(w?.id)||w.id<1||w.project_id!==projectId||Number(w.user_id)!==Number(session.user.id)||Number(w.org_id)!==Number(session.org.id)||
         meta.cloudWorkId&&meta.cloudWorkId!==w.id||(source?(w.meeting_id!==source.meetingId||w.class_id!==source.classId):w.meeting_id!=null))
        throw checkpointError('服务端没有确认当前本人作品的云端绑定。','sync_binding_changed',403);
      lease.workId=w.id;
    }
    return r;
  }catch(e){return expectedEpoch!==sessionEpoch&&expectedEpoch!=null?changedSession():checkpointFailure(e);}
  finally{if(registered){lease.inflight=false;if(lease.ended)endLease(lease);}}
}

async function currentClassroom(epoch){
  if(session.user?.role!=='student')throw Object.assign(new Error('只有学生可以创建或使用课堂作品。'),{code:'forbidden',status:403});
  requireProject('meeting.read','work.manage');
  const r=await cloudFetch('GET','/api/org/meetings/current');
  ensureSameSession(epoch,'meeting.read','work.manage');
  if(!r.ok)throw Object.assign(new Error(r.error?.message||'无法确认当前课堂'),{code:r.error?.code||'meeting_unavailable',status:r.status||409});
  return r.data?.data;
}
async function validateProjectClassroom(source,epoch,{needsQuota=true}={}){
  const ctx=await currentClassroom(epoch);
  ensureSameSession(epoch,'work.manage','ai.use','meeting.read');
  return checkClassroomContext(ctx,source,session.org.id,{needsQuota});
}
const classroomFailure=e=>({ok:false,status:e.status||409,error:{code:e.code||'meeting_unavailable',message:e.message||'暂时不能确认课堂。'}});
function aiDenied() { return {ok:false,code:'forbidden',error:'当前账号没有 AI 创作权限，或登录状态已失效。'}; }
function applyVerifiedMe(me) {
  if(!accountSecurity.fullSessionResponse(me)||!identityValid(me?.user,me?.org||null))return false;
  const capabilities=capabilitiesFromMe(me),nextUser={...me.user,capabilities},nextOrg=me.org||null;
  let nextStorage=null;
  try{nextStorage=accountStorage(userData,API_BASE,nextUser,nextOrg);}catch{return false;}
  if(nextUser.role!=='platform_admin'&&!nextStorage)return false;
  if(sessionVerified&&((activeAccount?.root||null)!==(nextStorage?.root||null)))return false;
  activeAccount=sessionVerified&&activeAccount?.root===nextStorage?.root?activeAccount:nextStorage;projectsRoot=activeAccount?.projects||null;
  session.user=nextUser;session.org=nextOrg;sessionVerified=true;
  if(!signedIn('work.manage')||!signedIn('work.read')||[...projectRuns.values()].some(r=>r.mode==='native'&&(!['teacher','org_admin'].includes(session.user?.role)||!signedIn('class.read')))){
    retireLocalMultimodal();activeRunProject=null;activationSequence++;activationPending=null;pythonRunDrain=stopProjectRunsForProject(null,'session_revoked');
  }
  if(!signedIn('ai.use'))retireLocalMultimodal();
  if(!signedIn('ai.use')||session.user?.role!=='student')runtimeMeetingId=null;
  return true;
}

// ---------------------------------------------------------------------------
// 云端代理（渲染层永远拿不到 token；所有请求经主进程带鉴权头）
// ---------------------------------------------------------------------------
async function cloudFetch(method, apiPath, body, timeoutMs = 20000, authToken = undefined, {noRedirect=false,includeRetryAfter=false,maxResponseBytes=0,noStore=false}={}) {
  const requestEpoch=sessionEpoch;
  const m = String(method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(m)) throw new Error('不支持的请求方法');
  const p = String(apiPath || '');
  if (!p.startsWith('/api/') || p.includes('..') || p.includes('://') || /[\r\n]/.test(p)) throw new Error('非法的接口地址');
  const headers = { Accept: 'application/json' };
  const requestToken=authToken===undefined?session.token:authToken;
  if (requestToken) headers.Authorization = `Bearer ${requestToken}`;
  let payload;
  if (body !== undefined && m !== 'GET' && m !== 'HEAD') { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(`${API_BASE}${p}`, { method: m, headers, body: payload, signal: AbortSignal.timeout(timeoutMs), ...(noRedirect?{redirect:'error'}:{}),...(noStore?{cache:'no-store',credentials:'omit'}:{}) });
  } catch (e) {
    if(requestEpoch!==sessionEpoch)return changedSession();
    return { ok: false, status: 0, error: { message: `连接不上云端服务（${API_BASE}）。请确认云服务已启动，或检查网络后重试。`, code: 'network_error' } };
  }
  let parsed=null,text;
  if(maxResponseBytes){
    try{
      const declared=Number(res.headers?.get('content-length')||0);
      if(!Number.isFinite(declared)||declared<0||declared>maxResponseBytes){try{await res.body?.cancel();}catch{}throw Error('bounded response');}
      if(res.body?.getReader){
        const reader=res.body.getReader(),chunks=[];let size=0;
        try{
          for(;;){const piece=await reader.read();if(piece.done)break;size+=piece.value.byteLength;if(size>maxResponseBytes||requestEpoch!==sessionEpoch){await reader.cancel();throw Error('bounded response');}chunks.push(Buffer.from(piece.value));}
        }finally{reader.releaseLock();}
        text=new (require('node:util').TextDecoder)('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size));
      }else{text=await res.text();if(Buffer.byteLength(text,'utf8')>maxResponseBytes)throw Error('bounded response');}
    }catch{
      if(requestEpoch!==sessionEpoch)return changedSession();
      return noStore?{ok:false,status:502,error:{code:'privacy_response_limit',message:'隐私数据响应超出安全范围或无法核对，未保存文件。'}}:{ok:false,status:413,error:{code:'response_too_large',message:'云端返回资料超出安全范围或无法核对。'}};
    }
  }else text=await res.text();
  if(requestEpoch!==sessionEpoch)return changedSession();
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  if (!res.ok) {
    const error = parsed && typeof parsed === 'object' && parsed.error ? parsed.error : { message: (typeof parsed === 'string' && parsed) || `云端请求失败（HTTP ${res.status}）`, code: 'http_error' };
    if (requestToken && requestToken===session.token && requestEpoch===sessionEpoch && !(res.status===401&&error.code==='mfa_verification_failed'&&['/api/auth/password/change','/api/auth/sessions/revoke-all'].includes(p)) && sessionFailure({status:res.status,error},p.split('?')[0])) expireSession({status:res.status,error});
    const rateLimited=res.status===429&&error.code===ORG_RATE_CODE;
    const retry=includeRetryAfter||rateLimited?retryHeaderSeconds(res.headers?.get('retry-after')):null;
    return {ok:false,status:res.status,error:rateLimited?{code:ORG_RATE_CODE,message:orgRateMessage(retry)}:error,...(retry===null?{}:{retry_after:retry})};
  }
  return { ok: true, status: res.status, data: parsed };
}

// The only protection route exposed by this bridge is exact self status.
// Every sensitive native dispatch performs a fresh backend read; failures do
// not erase an otherwise verified account or promote another paid model.
const isStudent=()=>signedIn()&&session.user?.role==='student';
async function refreshStudentProtection(epoch=sessionEpoch){
  if(epoch!==sessionEpoch)return changedSession();
  if(!isStudent()){studentProtection=null;return {ok:false,status:403,error:{code:'forbidden',message:'仅本人学生账号可查询机构使用授权状态。'}};}
  if(studentProtectionRead?.epoch===epoch)return studentProtectionRead.promise;
  const read={epoch,token:session.token};studentProtectionRead=read;
  read.promise=(async()=>{
    let r;
    try{r=accountSecurity.secureAuthTransport(API_BASE)?await cloudFetch('GET',protection.STATUS_PATH,undefined,5000,undefined,{noRedirect:true}):null;}catch{r=null;}
    if(epoch!==sessionEpoch||read.token!==session.token||!isStudent())return changedSession();
    studentProtection=r?.ok?protection.normalizeStudentProtection(r.data?.data):null;
    if(!protection.studentScopeGranted(studentProtection,'external_ai')&&studentRealSelected){
      studentRealSelected=false;runtimeMeetingId=null;
      // Detach the old real runtime now. A local demo remains available by
      // explicitly selecting it, but no real preference resumes on regrant.
      await restartRuntimePipeline({start:false}).catch(()=>{});
    }
    if(epoch!==sessionEpoch||read.token!==session.token||!isStudent())return changedSession();
    return studentProtection?{ok:true,status:200,data:{data:studentProtection}}:
      {ok:false,status:503,error:{code:'student_protection_unavailable',message:'暂无法核实机构使用授权状态，请刷新或联系机构管理员。'}};
  })();
  try{return await read.promise;}finally{if(studentProtectionRead===read)studentProtectionRead=null;}
}
async function requireStudentScopes(epoch,...scopes){
  if(epoch!==sessionEpoch)throw Object.assign(new Error('登录会话已变更。'),{code:'session_changed',status:409});
  if(!isStudent())return;
  const r=await refreshStudentProtection(epoch);
  if(epoch!==sessionEpoch||!isStudent())throw Object.assign(new Error('登录会话已变更。'),{code:'session_changed',status:409});
  if(!r.ok||!scopes.every(key=>protection.studentScopeGranted(studentProtection,key)))throw protection.consentError();
}

// ---------------------------------------------------------------------------
// Anonymous SMS password recovery. These fixed endpoints are separate from
// authenticated cloud IPC. Capture both anonymous session and login sequence;
// never let a delivered challenge or result cross a new account transition.
function anonymousRecovery(){
  if(session.token||session.user||sessionVerified||activeAccount||loginTransitions.size)
    throw recovery.recoveryError('recovery_active_session','有现存或正在验证的登录会话。请先退出旧会话，再找回密码。',409);
  const transport=recovery.transport(API_BASE,app.isPackaged,process.env.NODE_ENV);
  if(!transport.safe)throw recovery.recoveryError('recovery_unavailable','密码恢复需要 HTTPS 云端服务或本机开发地址。请联系管理员。',503);
  return {epoch:sessionEpoch,authOperation,transport};
}
function sameAnonymousRecovery(op){
  return op.epoch===sessionEpoch&&op.authOperation===authOperation&&!session.token&&!session.user&&!sessionVerified&&!activeAccount&&!loginTransitions.size;
}
async function demoStatus(...args){
  const disabled={enabled:false};
  if(args.length||session.token||session.user||sessionVerified||activeAccount||loginTransitions.size)return disabled;
  const endpoint=demoStatusPolicy.localEndpoint(API_BASE,{packaged:app.isPackaged,nodeEnv:process.env.NODE_ENV,defaultBrand:isDefaultBrand(BRAND_CONFIG)});
  if(!endpoint)return disabled;
  const captured={epoch:sessionEpoch,authOperation};
  const enabled=await demoStatusPolicy.checkedDemoStatus(endpoint,fetch);
  return {enabled:enabled===true&&sameAnonymousRecovery(captured)};
}
function ensureAnonymousRecovery(op){
  if(!sameAnonymousRecovery(op))throw recovery.recoveryError('session_changed','登录会话已变更，旧请求已丢弃。',409);
}
async function readRecoveryStatus(op){
  ensureAnonymousRecovery(op);
  const r=await cloudFetch('GET',recovery.ROUTES.status,undefined,10000,null,{noRedirect:true});
  ensureAnonymousRecovery(op);
  if(!r.ok)return recovery.remoteFailure(r);
  return {ok:true,data:recovery.normalizeStatus(r.data?.data,op.transport.devVisible)};
}
async function recoveryStatus(input){
  let op;
  try{
    if(input!==undefined)throw recovery.recoveryError('invalid_recovery_request','短信状态查询不接收账号或其他参数。');
    op=anonymousRecovery();return await readRecoveryStatus(op);
  }catch(e){return op&&!sameAnonymousRecovery(op)?changedSession():recovery.failure(e);}
}
async function recoveryRequest(action,input){
  let op;
  try{
    // Validate shape before network access: only purpose=reset and the
    // exact original challenge/phone can reach these routes.
    const body=action==='send'?recovery.sendPayload(input):recovery.resetPayload(input);
    op={...anonymousRecovery(),action};
    if(recoveryOperation)throw recovery.recoveryError('recovery_busy','上一次验证码或密码恢复请求仍在处理，请稍候。',409);
    recoveryOperation=op;
    const now=Date.now(),prior=recoveryChallenge;
    if(action==='send'&&prior?.phone===body.phone&&prior.epoch===op.epoch&&prior.authOperation===op.authOperation&&prior.retryAt>now)
      throw recovery.recoveryError('sms_rate_limit','请求过于频繁，请稍后再试。',429,Math.ceil((prior.retryAt-now)/1000));
    if(action==='reset'&&(!prior||prior.phone!==body.phone||prior.id!==body.challenge_id||prior.epoch!==op.epoch||
       prior.authOperation!==op.authOperation||prior.expiresAt<=now))
      throw recovery.recoveryError('invalid_code','本次验证码挑战无效或已过期，请重新获取。');
    const r=await readRecoveryStatus(op);
    if(!r.ok)return r;
    const status=r.data;
    if(!status.reset_available)throw recovery.recoveryError('sms_unavailable',status.mode==='dev'?'当前为开发演示短信，正式桌面不会显示演示验证码。请联系管理员。':'短信服务未启用或暂不可用，请联系机构管理员。',503);
    if(action==='reset'&&(prior.mode!==status.mode||prior.expiresAt<=Date.now()))
      throw recovery.recoveryError('invalid_code','验证码挑战已过期或短信通道发生变化，请重新获取。');
    if(action==='reset'&&body.new_password.length<(status.development?6:10))
      throw recovery.recoveryError('weak_password','新密码不符合长度要求，请设置至少 10 位的安全密码。');
    ensureAnonymousRecovery(op);
    const reply=await cloudFetch('POST',action==='send'?recovery.ROUTES.send:recovery.ROUTES.reset,body,20000,null,{noRedirect:true,includeRetryAfter:true});
    ensureAnonymousRecovery(op);
    if(!reply.ok)return recovery.remoteFailure(reply);
    if(action==='send'){
      const data=recovery.normalizeChallenge(reply.data,status),issued=Date.now();
      recoveryChallenge={id:data.challenge_id,phone:body.phone,mode:data.mode,epoch:op.epoch,authOperation:op.authOperation,expiresAt:issued+data.expires_in*1000,retryAt:issued+data.retry_after*1000};
      return {ok:true,data};
    }
    if(reply.data?.ok!==true||reply.data?.requires_relogin!==true)
      throw recovery.recoveryError('recovery_unavailable','重置结果未获确认。请返回登录或联系管理员，避免重复提交。',503);
    recoveryChallenge=null;
    // Successful password reset is not a login; never adopt returned tokens
    // or display arbitrary account/vendor data.
    return {ok:true,data:{ok:true,requires_relogin:true}};
  }catch(e){return op&&!sameAnonymousRecovery(op)?changedSession():recovery.failure(e);}
  finally{if(recoveryOperation===op)recoveryOperation=null;}
}

// ---------------------------------------------------------------------------
// Independent speech-to-text. Its only outbound audio is the exact local
// canonical WAV the owner confirmed. Provider routing is server-controlled;
// a renderer cannot select a host/path, upload a directory or open a mic.
const asrError=(message,code='asr_unavailable',status=409)=>Object.assign(Error(message),{code,status});
const asrFailure=e=>({ok:false,status:e.status||409,error:{code:e.code||'asr_unavailable',message:e.message||'语音转写未完成，请核对状态。'}});
function asrProject(projectId,epoch,generation){
  runIdentity(epoch,generation,projectId);requireProject('ai.use');
  if(!sameRunProject(projectId,epoch,generation))throw asrError('请在当前打开的本人作品中使用语音转文字。','activation_changed');
  const meta=requireExistingProject(projectId);
  runIdentity(epoch,generation,projectId);
  if(!sameRunProject(projectId,epoch,generation))throw asrError('作品或会话版本已经变化，请重新选择语音。','activation_changed');
  if(checkpointOperation)throw asrError('作品恢复或会话归档正在进行。','asr_busy');
  return meta;
}
async function readAsrBinding(projectId,epoch,generation){
  asrProject(projectId,epoch,generation);
  const r=await cloudFetch('GET','/api/org/ai/runtime-config',undefined,3500,undefined,{noRedirect:true});
  asrProject(projectId,epoch,generation);
  if(!r.ok)throw asrError(r.error?.message||'无法核对最新语音转写服务。',r.error?.code||'network_error',r.status||503);
  assertPackagePaid(normalizePackageEntitlement(r.data?.data?.package_entitlement),'kaka-asr');
  return normalizeAsrBinding(r.data?.data?.asr_model);
}
async function asrConfig(envelope={}){
  if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)||Object.keys(envelope).some(k=>!['projectId','expectedEpoch','expectedGeneration'].includes(k)))
    return asrFailure(asrError('语音转写配置请求包含未知字段。','invalid_asr_request',400));
  const {projectId,expectedEpoch,expectedGeneration}=envelope;
  try{return {ok:true,data:{asr_model:await readAsrBinding(projectId,expectedEpoch,expectedGeneration)}};}
  catch(e){return expectedEpoch!==sessionEpoch?changedSession():asrFailure(e);}
}
async function asrTranscribe(envelope={}){
  if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)||Object.keys(envelope).some(k=>!['projectId','expectedEpoch','expectedGeneration','input','expectedAudioHash','expectedQuote'].includes(k)))
    return asrFailure(asrError('语音请求包含未知字段。','invalid_asr_request',400));
  const {projectId,expectedEpoch,expectedGeneration,input,expectedAudioHash,expectedQuote}=envelope;
  if(!chatIdle())return asrFailure(asrError('请先结束正在进行的创作、语音、文件或课堂工具操作。','asr_busy'));
  let op;
  try{
    const meta=asrProject(projectId,expectedEpoch,expectedGeneration);
    const parsed=validateAsrRequest(input,expectedAudioHash);
    if(isStudent()&&!studentMediaReview.positive(parsed.body.review_id))throw studentMediaReview.err('请先提交语音给本机构人工审核，批准后再确认发送。','student_media_review_required',403);
    const source=classroomSource(meta);
    if(session.user?.role==='student'&&!signedIn('class.read')&&!source)
      throw asrError('课堂短时会话只能对当前课堂绑定作品使用语音转文字。','forbidden',403);
    if(!expectedQuote||typeof expectedQuote!=='object'||Array.isArray(expectedQuote)||Object.keys(expectedQuote).sort().join(',')!=='estimated_points,price_per_minute,provider_host,provider_label')
      throw asrError('请重新核对实际服务商和预计积分后确认。','asr_quote_changed',409);
    op={projectId,epoch:expectedEpoch,generation:expectedGeneration};asrOperation=op;
    if(source)await validateProjectClassroom(source,expectedEpoch,{needsQuota:true});
    asrProject(projectId,expectedEpoch,expectedGeneration);
    await requireStudentScopes(expectedEpoch,'external_ai','media_upload');
    const binding=await readAsrBinding(projectId,expectedEpoch,expectedGeneration);
    if(!binding)throw asrError('语音转写服务尚未配置或已停用，不会回退到其他模型。','model_not_configured',503);
    if(!matchesAsrBinding(parsed.body,binding))throw asrError('语音转写模型的服务商、模型或计费绑定已变化，请刷新并重新确认。','asr_model_changed');
    if(expectedQuote.provider_host!==binding.provider_host||expectedQuote.provider_label!==binding.provider_label||
       expectedQuote.price_per_minute!==binding.price_per_minute||expectedQuote.estimated_points!==asrPoints(binding,parsed.sampleCount))
      throw asrError('已确认的服务商或预计积分与最新配置不一致，请重新确认。','asr_quote_changed');
    const latest=classroomSource(asrProject(projectId,expectedEpoch,expectedGeneration));
    if(JSON.stringify([source?.meetingId,source?.classId,source?.lessonId])!==JSON.stringify([latest?.meetingId,latest?.classId,latest?.lessonId]))
      throw asrError('作品课堂来源变化，请重新打开语音转写。','invalid_classroom');
    const path=source?asrMeetingPath(source.meetingId):ASR_PATH;
    const body={...parsed.body,...(source?{meeting_id:source.meetingId}:{})};
    const r=await cloudFetch('POST',path,body,120000,undefined,{noRedirect:true});
    if(expectedEpoch!==sessionEpoch)return changedSession();
    asrProject(projectId,expectedEpoch,expectedGeneration);
    if(!r.ok)return r;
    return {ok:true,data:assertAsrResult(r.data,parsed,binding,source)};
  }catch(e){return expectedEpoch!==sessionEpoch?changedSession():asrFailure(e);}
  finally{if(asrOperation===op)asrOperation=null;}
}


// Private student media review: fixed same-origin routes, verified current
// project and identity. Only approved actual output bytes can be saved.
function assertMediaReviewSession(c){
 if(!isStudent()||session.user.id!==c.student||session.token!==c.token)throw studentMediaReview.err('登录会话已变化。','session_changed',409);
 asrProject(c.projectId,c.epoch,c.generation);
 const source=classroomSource(requireExistingProject(c.projectId));
 if((source?.meetingId??null)!==c.meeting)throw studentMediaReview.err('作品课堂来源已变化。','invalid_classroom');
}
async function checkedMediaReviewProject(envelope,{needsLive=false}={}){
 const {projectId,expectedEpoch,expectedGeneration}=envelope;
 if(!isStudent()||!accountSecurity.secureAuthTransport(API_BASE)||!recovery.transport(API_BASE,app.isPackaged,process.env.NODE_ENV).safe)throw studentMediaReview.err('学生私有媒体审核需要已验证的学生账号及安全云端连接。','forbidden',403);
 const meta=asrProject(projectId,expectedEpoch,expectedGeneration),source=classroomSource(meta);
 if(!signedIn('class.read')&&!source)throw studentMediaReview.err('课堂交接账号仅可操作其本课堂作品。','forbidden',403);
 const c={projectId,epoch:expectedEpoch,generation:expectedGeneration,student:session.user.id,token:session.token,meeting:source?.meetingId??null};
 if(needsLive){
  if(source)await validateProjectClassroom(source,c.epoch,{needsQuota:false});
  else if(await currentClassroom(c.epoch))throw studentMediaReview.err('当前已加入进行中的课堂，请在对应课堂作品中申请媒体审核。','meeting_changed');
  await requireStudentScopes(c.epoch,'external_ai','media_upload');
 }
 assertMediaReviewSession(c);return c;
}
async function fetchStudentMediaPolicy(c){
 const r=await cloudFetch('GET',studentMediaReview.ROOT+'/status',undefined,10000,c.token,{noRedirect:true});
 assertMediaReviewSession(c);
 if(!r.ok)throw studentMediaReview.err('无法核对学生媒体审核配置。',r.error?.code||'media_review_unavailable',r.status||503);
 return studentMediaReview.normalizePolicy(r.data?.data);
}
async function mediaReviewRequest(envelope={}){
 const allowed=['action','projectId','expectedEpoch','expectedGeneration','operation','input','requestId','expectedAudioHash','confirm','reviewId','revision','expectedHash','page'];
 if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)||Object.keys(envelope).some(k=>!allowed.includes(k)))return classroomFailure(studentMediaReview.err());
 const {action,projectId,operation,input,requestId,expectedAudioHash,confirm,reviewId,revision,expectedHash,page}=envelope;
 if(!['status','list','get','create','withdraw','save'].includes(action))return classroomFailure(studentMediaReview.err());
 let pending,c;
 try{
  c=await checkedMediaReviewProject(envelope,{needsLive:action==='create'});
  if(action==='status')return {ok:true,data:await fetchStudentMediaPolicy(c)};
  if(action==='list'){
   if(page!==undefined&&(!studentMediaReview.positive(page)||page>10000))throw studentMediaReview.err();
   const r=await cloudFetch('GET',studentMediaReview.ROOT+'?page='+(page||1)+'&page_size=100',undefined,10000,c.token,{noRedirect:true});
   assertMediaReviewSession(c);if(!r.ok)return r;
   if(!Array.isArray(r.data?.data)||!Number.isSafeInteger(r.data.total))throw studentMediaReview.err();
   const records=r.data.data.filter(v=>v?.meeting_id===c.meeting).map(v=>studentMediaReview.normalizeReview(v,c.student,c.meeting));return {ok:true,data:{rows:records,total:r.data.total,page:page||1,page_size:100}};
  }
  if(action==='create'){
   if(confirm!==true||!['vision_input','asr_input'].includes(operation)||typeof requestId!=='string'||!studentMediaReview.RID.test(requestId)||input?.review_id!==undefined)throw studentMediaReview.err('须确认仅向本机构审核员提交这份确切媒体。','confirmation_required',400);
   let payload,media;
   if(operation==='vision_input'){const validated=validateVisionPayload(input);media=validated.image_data_uri;payload={image_data_uri:media,question:validated.question};}
   else{const parsed=validateAsrRequest(input,expectedAudioHash);media=parsed.body.audio_data_uri;payload={audio_data_uri:media};}
   const digest=studentMediaReview.sha(Buffer.from(media.slice(media.indexOf(',')+1),'base64'));
   pending=registerPendingWrite(projectId);
   const r=await cloudFetch('POST',studentMediaReview.ROOT,{...payload,operation,request_id:requestId,confirmed_org_review:true,...(c.meeting?{meeting_id:c.meeting}:{})},25000,c.token,{noRedirect:true});
   assertMediaReviewSession(c);if(!r.ok)return r;
   const result=studentMediaReview.normalizeReview(r.data?.data,c.student,c.meeting);
   if(result.operation!==operation||result.sha256!==digest)throw studentMediaReview.err('审核回执与本机预览不是相同媒体。');
   return {ok:true,data:result};
  }
  if(!studentMediaReview.positive(reviewId))throw studentMediaReview.err();
  const route=studentMediaReview.ROOT+'/'+reviewId;
  const r=await cloudFetch('GET',route,undefined,10000,c.token,{noRedirect:true});
  assertMediaReviewSession(c);if(!r.ok)return r;
  const record=studentMediaReview.normalizeReview(r.data?.data,c.student,c.meeting);
  if(record.id!==reviewId)throw studentMediaReview.err();
  if(action==='get')return {ok:true,data:record};
  if(confirm!==true||revision!==record.revision)throw studentMediaReview.err('请刷新确切审核记录并明确确认。','stale_revision');
  if(action==='withdraw'){
   const v=await cloudFetch('POST',route+'/withdraw',{revision,confirm:true},10000,c.token,{noRedirect:true});
   assertMediaReviewSession(c);if(!v.ok)return v;
   const next=studentMediaReview.normalizeReview(v.data?.data,c.student,c.meeting);
   if(next.id!==reviewId||next.status!=='retired')throw studentMediaReview.err();
   return {ok:true,data:next};
  }
  const kind=studentMediaReview.assertSaveReview(record,expectedHash);
  projectWriter(projectId,c.epoch,c.generation);pending=registerPendingWrite(projectId);
  await requireStudentScopes(c.epoch,'external_ai','media_upload');assertMediaReviewSession(c);
  const mime=record.format==='png'?'image/png':'audio/wav';
  const bytesReply=await fetch(API_BASE+route+'/content',{method:'GET',headers:{Authorization:'Bearer '+c.token,Accept:mime},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
  assertMediaReviewSession(c);
  if(!bytesReply.ok||bytesReply.headers.get('content-type')!==mime||bytesReply.headers.get('x-content-sha256')!==record.sha256)throw studentMediaReview.err('审核原件已不可访问或凭证变化。');
  let length=0;const parts=[];
  for await(const p of bytesReply.body??[]){const b=Buffer.from(p);length+=b.length;if(length>record.size_bytes)throw studentMediaReview.err();parts.push(b);}
  const bytes=Buffer.concat(parts,length);
  if(length!==record.size_bytes||studentMediaReview.sha(bytes)!==record.sha256)throw studentMediaReview.err('审核原件完整性核对失败。');
  assertMediaReviewSession(c);projectWriter(projectId,c.epoch,c.generation);
  await requireStudentScopes(c.epoch,'external_ai','media_upload');assertMediaReviewSession(c);projectWriter(projectId,c.epoch,c.generation);
  const latest=await cloudFetch('GET',route,undefined,10000,c.token,{noRedirect:true});assertMediaReviewSession(c);
  if(!latest.ok)throw studentMediaReview.err('审核记录已失效。');
  const checked=studentMediaReview.normalizeReview(latest.data?.data,c.student,c.meeting);studentMediaReview.assertSaveReview(checked,record.sha256);
  if(checked.revision!==record.revision||checked.id!==record.id)throw studentMediaReview.err('审核记录版本已变化。');
  const rid=safeProjectId(projectId),meta=requireExistingProject(rid),root=projectDir(rid);projectPath(path.join(root,'assets'));
  const asset=decodeMediaDataUrl(kind,'data:'+mime+';base64,'+bytes.toString('base64'));
  const saved=saveMediaAsset(root,kind,asset);meta.updatedAt=nowIso();writeMeta(rid,meta);
  return {ok:true,data:{...saved,review:record}};
 }catch(e){return c&&c.epoch!==sessionEpoch?changedSession():classroomFailure(e);}
 finally{if(pending)pendingProjectWrites.delete(pending);}
}
// Explicit local microphone and adult reference-tool bridges. No arbitrary
// renderer URL, source path, token, classroom, provider or task supplied.
function micBegin(event,envelope={}){
 try{
  const {projectId,expectedEpoch,expectedGeneration,recordId}=envelope;
  if(!envelope||Object.keys(envelope).some(k=>!['projectId','expectedEpoch','expectedGeneration','recordId'].includes(k))||
     typeof recordId!=='string'||!(/^[a-zA-Z0-9_-]{16,128}$/).test(recordId)||!chatIdle())throw asrError('请先结束其他作品操作，再开始录音。','mic_busy');
  asrProject(projectId,expectedEpoch,expectedGeneration);
  micPermit.begin(event,recordId,{projectId,expectedEpoch,expectedGeneration});return {ok:true};
 }catch(e){return asrFailure(e);}
}
function micEnd(event,envelope={}){
 if(event?.sender!==mainWindow?.webContents||event?.senderFrame!==mainWindow?.webContents?.mainFrame||!envelope||Object.keys(envelope).sort().join(',')!=='recordId')return {ok:false};
 micPermit.end(envelope.recordId);return {ok:true};
}
function referenceProject(e){
 if(!e||typeof e!=='object'||Array.isArray(e))throw asrError('参考图请求无效。','invalid_reference_media',400);
 if(!['teacher','org_admin'].includes(session.user?.role)||!signedIn('class.read'))throw asrError('参考图生成暂未接入学生逐用途媒体审核。','student_media_review_unsupported',403);
 if(!recovery.transport(API_BASE,app.isPackaged,process.env.NODE_ENV).safe)throw asrError('参考图必须使用 HTTPS 安全通道。','reference_https_required',403);
 return asrProject(e.projectId,e.expectedEpoch,e.expectedGeneration);
}
async function readReferenceModels(e){
 referenceProject(e);
 const r=await cloudFetch('GET','/api/org/ai/runtime-config',undefined,3500,undefined,{noRedirect:true});
 referenceProject(e);
 if(!r.ok)throw asrError(r.error?.message||'无法确认最新参考模型。',r.error?.code||'model_not_configured',r.status||503);
 const entitlement=normalizePackageEntitlement(r.data?.data?.package_entitlement);
 return referenceMedia.normalizeReferenceModels(r.data?.data?.reference_media_models).filter(x=>!packageModelProblem(entitlement,x.id));
}
const referenceKeys=['projectId','expectedEpoch','expectedGeneration'];
async function referenceConfig(e={}){
 try{if(Object.keys(e).some(k=>!referenceKeys.includes(k)))throw asrError('参考模型查询参数无效。','invalid_reference_media',400);return {ok:true,data:await readReferenceModels(e)};}
 catch(error){return asrFailure(error);}
}
function sameReferenceScope(receipt,e){
 return receipt&&receipt.projectId===e.projectId&&receipt.epoch===e.expectedEpoch&&receipt.generation===e.expectedGeneration&&e.receiptId===receipt.id;
}
function referenceView(r){
 return {receiptId:r.id,kind:r.kind,status:r.status,points:r.points,taskId:r.taskId??null,model:r.binding.upstream_model,provider_label:r.binding.provider_label,
   ...(r.kind==='image'&&r.url?{preview:r.url}:{}),...(r.refunded?{refunded:true}:{}),canSave:r.status==='succeeded'&&!!r.url};
}
async function referenceGenerate(e={}){
 let op;
 try{
  if(Object.keys(e).some(k=>![...referenceKeys,'kind','input','expectedImageHash'].includes(k))||!chatIdle())throw asrError('请完成其他作品操作，再明确生成。','reference_busy');
  const meta=referenceProject(e),source=classroomSource(meta),body=referenceMedia.prepareReferenceInput(e.input,e.expectedImageHash),endpoint=referenceMedia.referencePath(e.kind,source?.meetingId??null);
  if(referenceReceipt&&sameRunProject(referenceReceipt.projectId,referenceReceipt.epoch,referenceReceipt.generation)&&!['failed','expired','succeeded'].includes(referenceReceipt.status))throw asrError('已有参考视频任务，请先核对其状态。','reference_busy');
  op={projectId:e.projectId,epoch:e.expectedEpoch,generation:e.expectedGeneration};referenceOperation=op;
  if(source)await validateProjectClassroom(source,e.expectedEpoch,{needsQuota:true});
  const binding=(await readReferenceModels(e)).find(x=>x.id==='kaka-'+e.kind);
  if(!referenceMedia.referenceBindingMatches(body,binding))throw asrError('真实参考模型、方式或积分已变化，请刷新并重新确认。','reference_model_changed');
  const latest=classroomSource(referenceProject(e));
  if((source?.meetingId??null)!==(latest?.meetingId??null))throw asrError('当前课堂来源已变化。','invalid_classroom');
  const r=await cloudFetch('POST',endpoint,{...body,...(source?{meeting_id:source.meetingId}:{})},200000,undefined,{noRedirect:true});
  referenceProject(e);if(referenceOperation!==op)throw asrError('会话已变化，结果不展示。','session_changed');
  if(!r.ok)return r;
  const checked=referenceMedia.checkReferenceResult(r.data,binding,body.request_id);
  referenceReceipt={...op,...checked,binding,id:crypto.randomBytes(24).toString('hex')};
  return {ok:true,data:referenceView(referenceReceipt)};
 }catch(error){return e.expectedEpoch!==sessionEpoch?changedSession():asrFailure(error);}
 finally{if(referenceOperation===op)referenceOperation=null;}
}
async function referenceFollow(action,e={}){
 let op,write;
 try{
  if(Object.keys(e).some(k=>![...referenceKeys,'receiptId'].includes(k)))throw asrError('参考任务参数不合法。','invalid_reference_media',400);
  referenceProject(e);const receipt=referenceReceipt;
  if(!sameReferenceScope(receipt,e))throw asrError('参考任务不属于当前项目和会话。','reference_receipt_changed',409);
  if(action==='discard'){referenceReceipt=null;return {ok:true};}
  if(!chatIdle())throw asrError('请先完成其他作品操作。','reference_busy');
  op={projectId:e.projectId,epoch:e.expectedEpoch,generation:e.expectedGeneration};referenceOperation=op;
  if(action==='poll'){
    if(receipt.kind!=='video'||!receipt.taskId)throw asrError('没有可查询的真实视频任务。','invalid_reference_media',400);
    if(['succeeded','failed','expired'].includes(receipt.status))return {ok:true,data:referenceView(receipt)};
    const r=await cloudFetch('GET','/api/org/ai/video-generate/'+receipt.taskId,undefined,40000,undefined,{noRedirect:true});
    referenceProject(e);if(referenceReceipt!==receipt||referenceOperation!==op)throw asrError('作品或会话已变化。','session_changed');
    if(!r.ok)return r;
    Object.assign(receipt,referenceMedia.checkReferencePoll(r.data,receipt));return {ok:true,data:referenceView(receipt)};
  }
  if(action==='save'){
    if(receipt.status!=='succeeded'||!receipt.url)throw asrError('实际生成结果尚未就绪。','invalid_reference_media',409);
    if(receipt.saved)return {ok:true,data:receipt.saved};
    write=registerPendingWrite(e.projectId);
    const asset=receipt.kind==='image'?decodeMediaDataUrl('image',receipt.url):await downloadMediaUrl('video',receipt.url,{localTest:false});
    const meta=referenceProject(e);if(referenceReceipt!==receipt||referenceOperation!==op)throw asrError('作品或会话已变化。','session_changed');
    projectWriter(e.projectId,e.expectedEpoch,e.expectedGeneration);
    const root=projectDir(e.projectId);projectPath(path.join(root,'assets'));
    const saved=saveMediaAsset(root,receipt.kind,asset);meta.updatedAt=nowIso();writeMeta(e.projectId,meta);
    receipt.saved=saved;return {ok:true,data:saved};
  }
  throw asrError('无效的参考操作。','invalid_reference_media',400);
 }catch(error){return e.expectedEpoch!==sessionEpoch?changedSession():asrFailure(error);}
 finally{if(write)pendingProjectWrites.delete(write);if(referenceOperation===op)referenceOperation=null;}
}

// Owner-only reviewed public showcase. No renderer-selected work ID, arbitrary
// endpoint, filesystem path, raw source snapshot, or external link destination.
const shareError=(message,code='share_unavailable',status=409)=>Object.assign(new Error(message),{code,status});
const sharePositive=v=>Number.isSafeInteger(v)&&v>0;
function sharingProject(projectId,epoch,workId){
  if(checkpointOperation?.kind==='chat')throw shareError('正在归档并开启新会话，请稍候。','chat_busy');
  if(!Number.isSafeInteger(epoch)||epoch!==sessionEpoch)throw shareError('登录会话已变更，请重新打开公开分享。','session_changed');
  if(!signedIn(SHARE_CAP)||!signedIn('class.read'))throw shareError('当前账号没有公开分享权限，课堂短时交接不能公开分享。','forbidden',403);
  requireProject('work.read','work.manage',SHARE_CAP);
  const meta=requireExistingProject(safeProjectId(projectId));
  if(!sharePositive(meta.cloudWorkId)||workId!==undefined&&meta.cloudWorkId!==workId)throw shareError('请先同步本人的作品到云端，作品绑定变化时请重新打开分享。','share_binding_changed');
  return meta;
}
async function shareCloud(method,p,body){
  const r=await cloudFetch(method,p,body,20000,undefined,{noRedirect:true});
  if(!r.ok)throw shareError(r.error?.message||'无法确认公开分享状态。',r.error?.code||'share_unavailable',r.status||503);
  return r.data;
}
async function ownedShareWork(projectId,epoch){
  const meta=sharingProject(projectId,epoch),reply=await shareCloud('GET','/api/org/cloud/works/'+meta.cloudWorkId);
  return assertOwnedWork(reply?.data,sharingProject(projectId,epoch,meta.cloudWorkId),session.user);
}
async function ownedShareDetail(shareId,work,projectId,epoch){
  if(!sharePositive(shareId))throw shareError('分享编号不正确。','invalid_share_request',400);
  const r=await shareCloud('GET',SHARE_ROOT+'/'+shareId);
  sharingProject(projectId,epoch,work.id);
  return normalizeShareDto(r?.data,work.id,shareId,session.user);
}
function sharingWorkDto(work){
  let published_revision=null;
  if(work.status==='published'){
    published_revision=assertPublishedRevision(work,work.published_revision?.id);
    if(work.published_revision_id!==undefined&&work.published_revision_id!==published_revision.id)throw shareError('服务器发布版本无法确认。','share_revision_changed');
  }
  return {id:work.id,status:work.status,published_revision};
}
async function readSharePreview(share,work,projectId,epoch,expectedImageHash){
  if(!share.has_image||share.image_hash!==expectedImageHash)throw shareError('审核截图已变化或不存在，请刷新。','share_state_changed');
  sharingProject(projectId,epoch,work.id);
  let res;
  try{res=await fetch(API_BASE+SHARE_ROOT+'/'+share.id+'/preview.png',{method:'GET',headers:{Authorization:'Bearer '+session.token,Accept:'image/png'},redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch{throw shareError('暂时无法安全读取审核截图。','network_error',503);}
  sharingProject(projectId,epoch,work.id);
  if(!res.ok){
    if(res.status===401)expireSession({status:401,error:{code:'session_revoked',message:'登录已失效，请重新登录。'}});
    throw shareError('审核截图已不可访问。','share_preview_unavailable',res.status);
  }
  if(res.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='image/png'||Number(res.headers.get('Content-Length'))>MAX_SHARE_PNG||!res.body)
    throw shareError('服务器审核截图格式不正确。','invalid_share_screenshot',502);
  const reader=res.body.getReader(),chunks=[];let total=0,completed=false;
  try{
    for(;;){
      const {done,value}=await reader.read();sharingProject(projectId,epoch,work.id);
      if(done){completed=true;break;}
      total+=value.byteLength;
      if(total>MAX_SHARE_PNG)throw shareError('审核截图超过安全大小限制。','invalid_share_screenshot',502);
      chunks.push(Buffer.from(value));
    }
  }finally{if(!completed)try{await reader.cancel();}catch{}reader.releaseLock();}
  const bytes=Buffer.concat(chunks,total);
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==share.image_hash)throw shareError('审核截图内容校验失败。','share_preview_changed',409);
  const image_data_uri=validateShareScreenshot(SHARE_PNG_PREFIX+bytes.toString('base64'));
  sharingProject(projectId,epoch,work.id);
  return {image_data_uri,image_hash:share.image_hash};
}
async function sharingRequest(operation,envelope={}){
  if(!envelope||Object.keys(envelope).some(k=>!['projectId','expectedEpoch','input','shareId','page','expectedImageHash'].includes(k)))return {ok:false,status:400,error:{code:'invalid_share_request',message:'公开分享请求包含未知字段。'}};
  const {projectId,expectedEpoch,input,shareId,page=1,expectedImageHash}=envelope;
  if(sharingOperation)return {ok:false,status:409,error:{code:'share_busy',message:'上一项分享操作仍在进行，请稍候。'}};
  const op={projectId,epoch:expectedEpoch};sharingOperation=op;
  try{
    const work=await ownedShareWork(projectId,expectedEpoch);
    let data;
    if(operation==='list'){
      if(!sharePositive(page)||page>1_000_000)throw shareError('分享页码不正确。','invalid_share_request',400);
      const r=await shareCloud('GET',SHARE_ROOT+'?work_id='+work.id+'&page='+page+'&page_size=20');
      if(!Array.isArray(r?.data)||r.data.length>20||!Number.isSafeInteger(r.total)||r.total<r.data.length||r.page!==page||r.page_size!==20)
        throw shareError('服务器分享记录不完整。','invalid_share_response',502);
      data={work:sharingWorkDto(work),shares:r.data.map(v=>normalizeShareDto(v,work.id,undefined,session.user)),total:r.total,page,page_size:20};
    }else if(operation==='request'){
      const body=prepareShareRequest(input,work);
      await requireStudentScopes(expectedEpoch,'public_share');
      sharingProject(projectId,expectedEpoch,work.id);
      const r=await shareCloud('POST',SHARE_ROOT,body);
      const share=normalizeShareDto(r?.data,work.id,undefined,session.user);
      const expectedImage=body.image_data_uri?crypto.createHash('sha256').update(Buffer.from(body.image_data_uri.slice(SHARE_PNG_PREFIX.length),'base64')).digest('hex'):null;
      if(share.image_hash!==expectedImage||share.revision_id!==body.revision_id||share.title!==body.title||share.description!==body.description||share.status!=='pending')throw shareError('申请状态无法核对，请刷新记录，不要重复提交。','invalid_share_response',502);
      data={share};
    }else{
      const share=await ownedShareDetail(shareId,work,projectId,expectedEpoch);
      if(operation==='preview')data=await readSharePreview(share,work,projectId,expectedEpoch,expectedImageHash);
      else if(operation==='issue'){
        const body=prepareShareIssue(input,share,work);
        await requireStudentScopes(expectedEpoch,'public_share');
        sharingProject(projectId,expectedEpoch,work.id);
        // No raw link can be restored from list/detail. The server returns a
        // one-time random token path only after an explicit issue/rotation.
        const r=await shareCloud('POST',SHARE_ROOT+'/'+share.id+'/issue',body);
        const issued=normalizeShareDto(r?.data,work.id,share.id,session.user);
        if(issued.status!=='approved'||issued.link_state!=='active'||issued.revision_id!==share.revision_id||
          issued.snapshot_hash!==share.snapshot_hash||issued.image_hash!==share.image_hash)throw shareError('链接状态无法核对，请刷新记录。','invalid_share_response',502);
        data={share:issued,public_url:safePublicShareUrl(API_BASE,r.data.public_path)};
      }else if(operation==='revoke'){
        if(!input||typeof input!=='object'||Array.isArray(input)||input.confirmed!==true||Object.keys(input).some(k=>!['confirmed','reason'].includes(k))||input.reason!==undefined&&(typeof input.reason!=='string'||input.reason.length>200))
          throw shareError('请明确确认撤销这项分享。','confirmation_required',400);
        if(!share.can_revoke)throw shareError('该分享已经不可撤销，请刷新状态。','share_state_changed');
        sharingProject(projectId,expectedEpoch,work.id);
        const r=await shareCloud('POST',SHARE_ROOT+'/'+share.id+'/revoke',input.reason?.trim()?{reason:input.reason.trim()}:{});
        const revoked=normalizeShareDto(r?.data,work.id,share.id,session.user);
        if(revoked.status!=='revoked')throw shareError('撤销状态尚未确认，请刷新。','invalid_share_response',502);
        data={share:revoked};
      }else throw shareError('不支持该操作。','invalid_share_request',400);
    }
    sharingProject(projectId,expectedEpoch,work.id);
    return {ok:true,data};
  }catch(e){return expectedEpoch!==sessionEpoch?changedSession():{ok:false,status:e.status||409,error:{code:e.code||'share_unavailable',message:e.message||'公开分享暂不可用。'}};}
  finally{if(sharingOperation===op)sharingOperation=null;}
}

// ---------------------------------------------------------------------------
// Official MCP read-only teaching client. No arbitrary destination, custom
// session, headers, protocol method, process or external MCP connector.
const TEACHING_CAP='teaching_tools.use';
function teachingProject(projectId,expectedEpoch){
  if(checkpointOperation?.kind==='chat')throw Object.assign(new Error('正在归档并开启新会话，请稍候。'),{code:'chat_busy',status:409});
  if(!Number.isSafeInteger(expectedEpoch)||expectedEpoch!==sessionEpoch)throw Object.assign(new Error('登录会话已变更，请重新打开教学工具。'),{code:'session_changed',status:409});
  requireProject('work.read',TEACHING_CAP);
  return requireExistingProject(safeProjectId(projectId));
}
const teachingError=e=>({ok:false,code:e.code||'teaching_unavailable',status:e.status||409,error:e.message||'教学工具暂不可用。'});
async function mcpRequest(method,params,epoch,{initial=false,notification=false}={}){
  // Call sites below are exclusively the fixed official MCP handshake/list/call.
  if(!['initialize','notifications/initialized','tools/list','tools/call'].includes(method))throw Object.assign(new Error('不支持该教学协议方法。'),{code:'tool_not_allowed',status:403});
  ensureSameSession(epoch,'work.read',TEACHING_CAP);
  const token=session.token,id=notification?undefined:'kaka-'+crypto.randomBytes(10).toString('hex');
  const payload={jsonrpc:'2.0',...(notification?{}:{id}),method,...(params===undefined?{}:{params})};
  let response;
  try{
    response=await fetch(API_BASE+MCP_PATH,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(initial?{}:{'MCP-Protocol-Version':MCP_PROTOCOL})},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
  }catch(e){ensureSameSession(epoch,'work.read',TEACHING_CAP);throw Object.assign(new Error('暂时无法连接到官方教学工具。'),{code:'network_error',status:503});}
  ensureSameSession(epoch,'work.read',TEACHING_CAP);
  const raw=await response.text();
  ensureSameSession(epoch,'work.read',TEACHING_CAP);
  let data=null;try{if(raw)data=JSON.parse(raw);}catch{/* fixed JSON-only response; never interpret SSE or HTML */}
  if(!response.ok||data?.error){
    const fault=data?.error||{},error={code:typeof fault.data?.code==='string'?fault.data.code:typeof fault.code==='string'?fault.code:'tool_unavailable',message:typeof fault.message==='string'?fault.message:'教学工具当前不可用。'};
    if(token===session.token&&epoch===sessionEpoch&&sessionFailure({status:response.status,error},MCP_PATH))expireSession({status:response.status,error});
    throw Object.assign(new Error(error.message),{code:error.code,status:response.status>=400?response.status:409});
  }
  if(notification){
    if(response.status!==202||raw.trim())throw Object.assign(new Error('教学工具初始化通知未确认。'),{code:'mcp_protocol_error',status:502});
    return null;
  }
  if(raw.length>300000||!data||data.jsonrpc!=='2.0'||data.id!==id||!data.result||typeof data.result!=='object')throw Object.assign(new Error('官方教学工具返回的协议响应无法确认。'),{code:'mcp_protocol_error',status:502});
  return data.result;
}
async function listOfficialMcp(epoch){
  const init=await mcpRequest('initialize',{protocolVersion:MCP_PROTOCOL,capabilities:{},clientInfo:{name:'Kaka Maker Desktop',version:String(app.getVersion()).slice(0,40)}},epoch,{initial:true});
  if(init?.protocolVersion!==MCP_PROTOCOL||!init.capabilities?.tools)throw Object.assign(new Error('官方教学协议版本不一致。'),{code:'mcp_protocol_error',status:502});
  await mcpRequest('notifications/initialized',undefined,epoch,{notification:true});
  return mcpRequest('tools/list',{},epoch);
}
async function teachingCatalog(epoch){
  const response=await cloudFetch('GET',TEACHING_ROOT+'/catalog');
  ensureSameSession(epoch,'work.read',TEACHING_CAP);
  if(!response.ok)throw Object.assign(new Error(response.error?.message||'无法读取教学工具目录。'),{code:response.error?.code,status:response.status});
  return normalizeTeachingCatalog(response.data);
}
// ---------------------------------------------------------------------------
// 本机引擎：上游 hermes-agent 网关 + 本地 OpenAI-compatible 演示模型
// ---------------------------------------------------------------------------
function emitEngine(evt) {
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('engine:event', evt); } catch { /* ignore */ }
}
function runtimeVerbose() { return process.env.KAKA_HERMES_LOG === '1' || process.env.KAKA_HERMES_LOG === 'true'; }

function emitBoundRuntimeEvent(evt,epoch,pipeline){
  if(!evt||typeof evt!=='object')return;
  if(!evt.projectId&&!evt.task){if(evt.type==='gateway'||evt.type==='bootstrap')emitEngine(evt);return;}
  if(evt.epoch!==epoch||evt.epoch!==sessionEpoch||!Number.isSafeInteger(evt.generation)||generationFor(evt.projectId)!==evt.generation||
     typeof evt.requestId!=='string'||!/^[-A-Za-z0-9._:]{1,120}$/.test(evt.requestId))return;
  const matches=ctx=>ctx&&ctx.pipeline===pipeline&&ctx.epoch===evt.epoch&&ctx.projectId===evt.projectId&&ctx.generation===evt.generation&&ctx.requestId===evt.requestId;
  const op=engineStartOperation;
  if(evt.type==='started'){
    if(!matches(op)||op.kind==='knowledge'||op.cancelled||typeof evt.task!=='string'||!evt.task)return;
    engineTaskBindings.set(evt.task,{pipeline,epoch,projectId:evt.projectId,generation:evt.generation,requestId:evt.requestId});
  }else if(evt.task){
    if(!matches(engineTaskBindings.get(evt.task)))return;
  }else if(evt.type!=='error'||!matches(op)||op.kind==='knowledge')return;
  if(['done','error','cancelled'].includes(evt.type)){
    if(evt.task)engineTaskBindings.delete(evt.task);
    if(matches(op))op.terminal=true;
  }
  emitEngine(evt);
}


// ---------------------------------------------------------------------------
// 模型选择：云端只下发“可用模型目录 + 代理路径”，供应商 API Key 永远留云端。
// 管理员启用 DeepSeek 后，kaka-chat 的 Hermes 请求经本机云端代理转发；
// 未登录、未配置、云端不可达或配置明确允许时，可明确回退到 kaka-local 本地演示。
// ---------------------------------------------------------------------------
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const DEFAULT_REASONING = Object.freeze({ thinking: true, effort: 'low' });
const REAL_PROVIDER_LABELS = Object.freeze({ deepseek: 'DeepSeek', doubao: '豆包' });
const isRealProviderMode = (mode) => typeof mode === 'string' && Object.prototype.hasOwnProperty.call(REAL_PROVIDER_LABELS, mode);
const realModelLabel = (cfg) => cfg?.unavailable?cfg.label:isRealProviderMode(cfg?.mode) ? `${REAL_PROVIDER_LABELS[cfg.mode]} · ${cfg.upstreamModel || cfg.id}` : 'kaka-local 本地演示模型';
const LOCAL_MODEL_OPTION = Object.freeze({
  id: 'kaka-local', label: 'kaka-local · 本地离线演示', provider: 'local', demo: true,
  supportsReasoning: false, reasoningEfforts: [],
  description: '本地离线规则演示模型：不联网、不调用 DeepSeek、不消耗外部 API',
});

function localModelCatalog(source = 'local', error = null) {
  return {
    mode: 'demo', source, default_model: LOCAL_MODEL_OPTION.id, provider_configured: false,
    upstream_model: null, gateway_path: '/api/org/ai/hermes/v1', allow_demo_fallback: true,
    models: [{ ...LOCAL_MODEL_OPTION }],vision_model:null,asr_model:null,knowledge_models:[],configured_default_model:'kaka-local',package_entitlement:normalizePackageEntitlement(null),error,
  };
}

function cleanModelText(value, fallback, max = 100) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  return text || fallback;
}

function normalizeNamedModels(raw){
  if(!Array.isArray(raw?.named_models))return [];
  const item=raw.named_models.find(m=>m&&m.id===CODE_MODEL_ID);
  if(!item||item.modality!=='code'||item.demo!==false||!isRealProviderMode(item.provider)||!validUpstreamModelId(item.upstream_model)||item.gateway_path!==CODE_GATEWAY||item.meeting_gateway_path!==CODE_MEETING_TEMPLATE)return [];
  const providerLabel=REAL_PROVIDER_LABELS[item.provider];
  const supportsReasoning=item.provider==='deepseek'&&item.supports_thinking===true;
  const offered=Array.isArray(item.reasoning_efforts)?item.reasoning_efforts.filter(x=>REASONING_EFFORTS.includes(x)):[];
  return [{id:CODE_MODEL_ID,modality:'code',named:true,provider:item.provider,demo:false,upstream_model:item.upstream_model,
    gateway_path:item.gateway_path,meeting_gateway_path:item.meeting_gateway_path,
    label:cleanModelText(item.label,`kaka-code · ${providerLabel} ${item.upstream_model}`,100),
    description:cleanModelText(item.description,'独立编程模型 · 云端代理按用量计费',160),supportsReasoning,
    reasoningEfforts:supportsReasoning?(offered.length?[...new Set(offered)]:[...REASONING_EFFORTS]):[]}];
}
function normalizeCloudModelCatalog(raw, source = 'cloud') {
  if(!raw||typeof raw!=='object')return localModelCatalog(source);
  const entitlement=normalizePackageEntitlement(raw.package_entitlement);
  const allowed=id=>!packageModelProblem(entitlement,id);
  const named=(raw.mode==='demo'||isRealProviderMode(raw.mode))?normalizeNamedModels(raw).filter(m=>allowed(m.id)):[];
  const vision=allowed('kaka-vision')?normalizeVisionBinding(raw.vision_model):null;
  const asr=allowed('kaka-asr')?normalizeAsrBinding(raw.asr_model):null;
  const knowledge=normalizeKnowledgeModels(raw).filter(m=>allowed(m.id));
  const configured=typeof raw.configured_default_model==='string'&&MODEL_ID_RE.test(raw.configured_default_model)?raw.configured_default_model:typeof raw.default_model==='string'&&MODEL_ID_RE.test(raw.default_model)?raw.default_model:(isRealProviderMode(raw.mode)?'kaka-chat':'kaka-local');
  const local=()=>({...localModelCatalog(source),configured_default_model:configured,default_model:raw.default_model===null?null:configured,package_entitlement:entitlement,models:[{...LOCAL_MODEL_OPTION},...named],vision_model:vision,asr_model:asr,knowledge_models:knowledge});
  if(!isRealProviderMode(raw.mode))return local();
  const provider=raw.mode,providerLabel=REAL_PROVIDER_LABELS[provider];
  const rawModels=Array.isArray(raw.models)?raw.models.slice(0,16):[],real=[];
  for(const item of rawModels){
    if(!item||typeof item!=='object'||item.demo===true||item.provider!==provider)continue;
    const id=String(item.id||'');
    if(!MODEL_ID_RE.test(id)||id===CODE_MODEL_ID||!allowed(id)||real.some(m=>m.id===id))continue;
    // Logical model identity and upstream binding must be supplied together;
    // a missing or malformed binding is not authority to guess another model.
    const upstream=validUpstreamModelId(item.upstream_model)?item.upstream_model:'';
    if(!upstream)continue;
    const label=cleanModelText(item.label,`${providerLabel} · ${upstream}`,70);
    const supportsReasoning=provider==='deepseek'&&item.supports_thinking===true;
    const offeredEfforts=Array.isArray(item.reasoning_efforts)?item.reasoning_efforts.map(v=>String(v).toLowerCase()).filter(v=>REASONING_EFFORTS.includes(v)):[];
    const reasoningEfforts=supportsReasoning?(offeredEfforts.length?[...new Set(offeredEfforts)]:[...REASONING_EFFORTS]):[];
    real.push({id,label,provider,demo:false,upstream_model:upstream,supportsReasoning,reasoningEfforts,description:cleanModelText(item.description,`${providerLabel} 真实模型（${upstream}）· 云端代理转发 · 按指令用量结算机构积分`)});
  }
  const models=[...real,{...LOCAL_MODEL_OPTION},...named];
  const defaultModel=raw.default_model!==null&&real.some(m=>m.id===configured)?configured:null;
  const gatewayPath=typeof raw.gateway_path==='string'&&/^\/api\/[A-Za-z0-9_\-/]{1,120}$/.test(raw.gateway_path)&&!raw.gateway_path.includes('..')?raw.gateway_path:'/api/org/ai/hermes/v1';
  return {mode:provider,source,default_model:defaultModel,configured_default_model:configured,upstream_model:real.find(m=>m.id===defaultModel)?.upstream_model||null,
    gateway_path:gatewayPath,allow_demo_fallback:raw.allow_demo_fallback===true,provider_configured:true,models,vision_model:vision,asr_model:asr,knowledge_models:knowledge,package_entitlement:entitlement,error:null};
}

function modelPreferenceFile(){if(!activeAccount)throw new Error('无当前账号目录');return projectPath(path.join(activeAccount.root,'model-preference.json'));}
function loadPreferredModel() {
  namedSelectionRequired=false;
  try {
    const obj = JSON.parse(fs.readFileSync(modelPreferenceFile(), 'utf8'));
    const key=session.user?String(session.user.id):null;
    const id=key?obj?.byUser?.[key]:null;
    namedSelectionRequired=id===CODE_MODEL_ID&&obj?.codeSelectionRequired?.[key]===true;
    return typeof id === 'string' && MODEL_ID_RE.test(id) ? id : null;
  } catch { return null; }
}
function savePreferredModel(id) {
  if (!session.user) return;
  try {
    let obj = {};
    try { obj = JSON.parse(fs.readFileSync(modelPreferenceFile(), 'utf8')) || {}; } catch { /* first write */ }
    const byUser = obj.byUser && typeof obj.byUser === 'object' ? { ...obj.byUser } : {};
    const key=String(session.user.id);byUser[key]=id;
    const codeSelectionRequired=obj.codeSelectionRequired&&typeof obj.codeSelectionRequired==='object'?{...obj.codeSelectionRequired}:{};
    codeSelectionRequired[key]=id===CODE_MODEL_ID&&namedSelectionRequired;
    atomicWrite(modelPreferenceFile(), JSON.stringify({ byUser,codeSelectionRequired }, null, 2));
  } catch { /* 偏好保存失败不影响当前选择 */ }
}

function normalizeReasoningPreference(value) {
  const obj = value && typeof value === 'object' ? value : {};
  const effort = String(obj.effort || '').trim().toLowerCase();
  return { thinking: obj.thinking !== false, effort: REASONING_EFFORTS.includes(effort) ? effort : DEFAULT_REASONING.effort };
}

function reasoningPreferenceFile(){if(!activeAccount)throw new Error('无当前账号目录');return projectPath(path.join(activeAccount.root,'reasoning-preference.json'));}
function loadReasoningPreferences() {
  try {
    const obj = JSON.parse(fs.readFileSync(reasoningPreferenceFile(), 'utf8'));
    const raw = obj && obj.byUser && session.user ? obj.byUser[String(session.user.id)] : null;
    const result = {};
    if (raw && typeof raw === 'object') {
      for (const [model, pref] of Object.entries(raw)) {
        if (validUpstreamModelId(model)) result[model] = normalizeReasoningPreference(pref);
      }
    }
    return result;
  } catch { return {}; }
}
function saveReasoningPreferences() {
  if (!session.user) return;
  try {
    let obj = {};
    try { obj = JSON.parse(fs.readFileSync(reasoningPreferenceFile(), 'utf8')) || {}; } catch { /* first write */ }
    const byUser = obj.byUser && typeof obj.byUser === 'object' ? { ...obj.byUser } : {};
    byUser[String(session.user.id)] = reasoningPreferences;
    atomicWrite(reasoningPreferenceFile(), JSON.stringify({ byUser }, null, 2));
  } catch { /* 偏好保存失败不影响当前选择 */ }
}

function activeReasoningPreference(upstreamModel) {
  return normalizeReasoningPreference(reasoningPreferences[upstreamModel] || DEFAULT_REASONING);
}

function demoModelConfig() {
  return {
    mode: 'hermes-local-demo', provider: 'local', id: LOCAL_MODEL_OPTION.id, label: 'kaka-local 本地演示模型',
    upstreamModel: null, supportsReasoning: false, reasoning: null, gatewayBaseUrl: null, token: null,
  };
}

function unavailableCodeConfig(){
  const item=cloudModelCatalog.models.find(x=>x.named&&x.id===CODE_MODEL_ID);
  const error=cloudModelCatalog.error?'无法确认编程模型 kaka-code 的最新配置，请刷新并主动选择模型。':item?'编程模型 kaka-code 已恢复可选，请主动重新选择后使用。':'编程模型 kaka-code 未配置或已停用，请主动选择其他模型。';
  return {mode:'model-unavailable',provider:item?.provider||null,id:CODE_MODEL_ID,label:'kaka-code · 编程模型（不可用）',upstreamModel:item?.upstream_model||null,supportsReasoning:false,reasoning:null,gatewayBaseUrl:null,token:null,named:true,unavailable:true,error};
}
function markCodeSelectionRequired(){
  if(preferredModelId!==CODE_MODEL_ID||namedSelectionRequired)return;
  namedSelectionRequired=true;savePreferredModel(CODE_MODEL_ID);
}
function unavailableStudentConfig(id){
  const item=cloudModelCatalog.models.find(m=>m.id===id);
  const error=!protection.studentScopeGranted(studentProtection,'external_ai')?protection.CONSENT_MESSAGE:
    '机构使用授权已确认，请主动重新选择可用的真实模型。不会自动发送本机草稿或切换收费模型。';
  return {mode:'model-unavailable',id,label:id+'（不可用）',provider:item?.provider||null,upstreamModel:item?.upstream_model||null,supportsReasoning:false,reasoning:null,gatewayBaseUrl:null,token:null,unavailable:true,protectionRequired:true,error};
}
function selectedModelId(){
  return preferredModelId||(isStudent()?LOCAL_MODEL_OPTION.id:sessionDefaultModel||cloudModelCatalog.configured_default_model||cloudModelCatalog.default_model||LOCAL_MODEL_OPTION.id);
}
function unavailablePaidConfig(id,problem=null){
  const item=cloudModelCatalog.models.find(m=>m.id===id);
  const error=problem?.message||(packageSelectionRequired===id?'套餐权益现已恢复，请主动重新选择模型后再发送。':'当前所选真实模型不可用，请刷新或明确选择其他模型，不会自动切换。');
  return {mode:'model-unavailable',id,label:id+'（不可用）',provider:item?.provider||null,upstreamModel:item?.upstream_model||null,supportsReasoning:false,reasoning:null,gatewayBaseUrl:null,token:null,unavailable:true,packageError:problem?.code||null,error};
}
function effectiveModelConfig() {
  if(!signedIn('ai.use'))return demoModelConfig();
  const student=isStudent(),wanted=selectedModelId();
  if(wanted===LOCAL_MODEL_OPTION.id)return demoModelConfig();
  const packageProblem=packageModelProblem(cloudModelCatalog.package_entitlement,wanted);
  if(packageProblem)return unavailablePaidConfig(wanted,packageProblem);
  if(packageSelectionRequired===wanted)return unavailablePaidConfig(wanted);
  if(student&&(!studentRealSelected||!protection.studentScopeGranted(studentProtection,'external_ai')||
     cloudModelCatalog.source!=='cloud'||cloudModelCatalog.error||!cloudModelCatalog.models.some(m=>m.id===wanted&&!m.demo)))return unavailableStudentConfig(wanted);
  let opt;
  if(wanted===CODE_MODEL_ID){
    opt=cloudModelCatalog.models.find(m=>m.named&&m.id===CODE_MODEL_ID);
    if(!opt||namedSelectionRequired||cloudModelCatalog.source!=='cloud'||cloudModelCatalog.error)return unavailableCodeConfig();
  }else{
    if(!isRealProviderMode(cloudModelCatalog.mode)||cloudModelCatalog.source!=='cloud'||cloudModelCatalog.error)return unavailablePaidConfig(wanted);
    opt=cloudModelCatalog.models.find(m=>!m.named&&!m.demo&&m.id===wanted);
    if(!opt)return unavailablePaidConfig(wanted);
  }
  const provider=opt.named?opt.provider:cloudModelCatalog.mode,upstreamModel=opt.upstream_model||cloudModelCatalog.upstream_model;
  if(!validUpstreamModelId(upstreamModel))return opt.named?unavailableCodeConfig():unavailablePaidConfig(wanted);
  const supportsReasoning=provider==='deepseek'&&opt.supportsReasoning===true;
  const gateway=opt.named?(runtimeMeetingId===null?opt.gateway_path:namedGatewayPath(opt.id,runtimeMeetingId)):
    (runtimeMeetingId===null?(cloudModelCatalog.gateway_path||'/api/org/ai/hermes/v1'):meetingGatewayPath(runtimeMeetingId));
  return {mode:provider,provider,id:opt.id,label:opt.label,upstreamModel,named:opt.named===true,supportsReasoning,
    reasoning:supportsReasoning?activeReasoningPreference(upstreamModel):null,gatewayBaseUrl:API_BASE+gateway,token:session.token};
}

function modelDisplayMeta(cfg) {
  if(cfg.unavailable)return {model:cfg.id,modelLabel:cfg.label,upstreamModel:cfg.upstreamModel,mode:cfg.mode,modeLabel:cfg.packageError?'套餐权益限制':cfg.protectionRequired?'真实模型需本人重新选择':'所选模型暂不可用',provider:cfg.provider,demo:false,routing:'unavailable',modelUnavailable:true,modelError:cfg.error,packageError:cfg.packageError||null,supportsReasoning:false,reasoning:null};
  if (isRealProviderMode(cfg.mode)) {
    const supportsReasoning = cfg.mode === 'deepseek' && cfg.supportsReasoning === true;
    const providerLabel = REAL_PROVIDER_LABELS[cfg.mode];
    return {
      model: cfg.id, modelLabel: `${providerLabel} · ${cfg.upstreamModel}`, upstreamModel: cfg.upstreamModel, mode: cfg.mode,
      modeLabel: `Hermes Agent · ${providerLabel} ${cfg.upstreamModel}`, provider: cfg.mode, demo: false, routing: 'cloud-proxy',modelUnavailable:false,modelError:null,
      supportsReasoning, reasoning: supportsReasoning ? normalizeReasoningPreference(cfg.reasoning) : null,
    };
  }
  return {
    model: 'kaka-local', modelLabel: 'kaka-local 本地演示模型', upstreamModel: null, mode: 'hermes-local-demo',
    modeLabel: 'Hermes Agent · kaka-local 本地演示模型', provider: 'local', demo: true, routing: 'local-builtin',modelUnavailable:false,modelError:null,
    supportsReasoning: false, reasoning: null,
  };
}

function publicModelCatalog() {
  const c = cloudModelCatalog;
  const studentModels=isStudent()&&!c.models.some(m=>m.id===LOCAL_MODEL_OPTION.id)?[...c.models,{...LOCAL_MODEL_OPTION}]:c.models;
  return {
    models: studentModels.filter(m=>!m.named||!c.error).map(m => ({
      id: m.id, label: m.label, provider: m.provider, demo: !!m.demo, upstream_model: m.upstream_model || null,named:m.named===true,modality:m.modality||'chat',
      supportsReasoning: m.supportsReasoning === true, reasoningEfforts: m.supportsReasoning ? [...(m.reasoningEfforts || [])] : [],
      description: m.description,
    })),
    modelCatalogMode: c.mode, modelCatalogSource: c.source, modelCatalogError: c.error || null,
    visionModel:c.error?null:c.vision_model||null,asrModel:c.error?null:c.asr_model||null,knowledgeModels:c.error?[]:c.knowledge_models||[],
    allowDemoFallback:true,packageEntitlement:c.package_entitlement||normalizePackageEntitlement(null),
    providerConfigured: !!c.provider_configured,
  };
}

function decorateEngineStatus(s) {
  // s 是当前已绑定到运行时的模型；切换/思考偏好写入后、旧进程尚未停完时，
  // 不能用新的偏好覆盖它，否则会短暂把旧配置误报为已就绪的新配置。
  return { ...modelDisplayMeta(effectiveModelConfig()), ...s, ...publicModelCatalog() };
}

function runtimeSignature(cfg) {
  const tokenFingerprint = cfg.token ? crypto.createHash('sha256').update(String(cfg.token)).digest('hex').slice(0, 16) : null;
  return JSON.stringify({ mode: cfg.mode, provider: cfg.provider, id: cfg.id, unavailable:cfg.unavailable===true,upstreamModel: cfg.upstreamModel, supportsReasoning: cfg.supportsReasoning === true, reasoning: cfg.reasoning || null, gatewayBaseUrl: cfg.gatewayBaseUrl, tokenFingerprint });
}

async function refreshCloudModelCatalog() {
  if (!signedIn('ai.use')) { cloudModelCatalog = localModelCatalog('signed-out'); return cloudModelCatalog; }
  const requestedToken=session.token,epoch=sessionEpoch,seq=++catalogRefreshSequence;
  const r = await cloudFetch('GET', '/api/org/ai/runtime-config', undefined, 3500);
  if (epoch!==sessionEpoch || requestedToken!==session.token || seq!==catalogRefreshSequence || !signedIn('ai.use')) return cloudModelCatalog;
  if (r.ok && r.data && r.data.data) {
    cloudModelCatalog = normalizeCloudModelCatalog(r.data.data, 'cloud');
  } else {
    const message = String(r.error?.message || `云端模型配置暂不可用（HTTP ${r.status || 0}）`).slice(0, 180);
    // 不把网络错误/403误作开放离线演示的授权。已有成功模型目录才可保留。
    if (cloudModelCatalog.source==='cloud') cloudModelCatalog={...cloudModelCatalog,error:message,package_entitlement:normalizePackageEntitlement(null)};
    else cloudModelCatalog=localModelCatalog('unavailable',message);
  }
  if(!isStudent()&&!sessionDefaultModel&&cloudModelCatalog.source==='cloud')sessionDefaultModel=cloudModelCatalog.configured_default_model||LOCAL_MODEL_OPTION.id;
  const selected=selectedModelId();
  if(selected!==LOCAL_MODEL_OPTION.id&&packageModelProblem(cloudModelCatalog.package_entitlement,selected))packageSelectionRequired=selected;
  if(isStudent()&&preferredModelId&&preferredModelId!==LOCAL_MODEL_OPTION.id&&(cloudModelCatalog.error||cloudModelCatalog.source!=='cloud'||!cloudModelCatalog.models.some(m=>m.id===preferredModelId&&!m.demo)))studentRealSelected=false;
  if(preferredModelId===CODE_MODEL_ID&&(cloudModelCatalog.error||!cloudModelCatalog.models.some(m=>m.named&&m.id===CODE_MODEL_ID)))markCodeSelectionRequired();
  return cloudModelCatalog;
}

async function applyModelRouting({ forceRestart = false } = {}) {
  const epoch=sessionEpoch;
  await refreshCloudModelCatalog();
  if(epoch!==sessionEpoch)return {restarted:false};
  const sig = runtimeSignature(effectiveModelConfig());
  const changed = forceRestart || sig !== appliedModelSignature;
  if (changed&&!checkpointOperation&&!projectRuns.size) await restartRuntimePipeline();
  return { restarted: changed, config: effectiveModelConfig() };
}

// 启动依赖顺序与桌面安装器一致：检查/自动补全本机运行环境 → 启动 Hermes 网关。
// 仅开发工作区保留直接使用 replica/engine/.venv 的快捷路径；KAKA_FORCE_BOOTSTRAP=1 可在源码态演练安装链路。
function runtimeMirrorBases() {
  const explicit = String(process.env.KAKA_RUNTIME_MIRROR || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  if (explicit.length) return [...new Set(explicit)];
  const bases = [`${API_BASE}/runtime`];
  for (const base of packagedManifest?.mirrorBases || []) {
    const b = String(base || '').replace(/\/+$/, '');
    if (b && !bases.includes(b)) bases.push(b);
  }
  return bases;
}

function bootstrapForPackage() {
  if (!bootstrapRuntime) {
    bootstrapRuntime = new RuntimeBootstrap({
      app, userData, manifestPath: runtimeManifestPath(), manifest: packagedManifest || null, expectedBrand:BRAND_CONFIG,
      rootDir: !app.isPackaged&&process.env.KAKA_RUNTIME_DIR || undefined,
      mirrorBases: runtimeMirrorBases(),
      onEvent: (evt) => { emitEngine(evt); },
      log: (line) => { if (runtimeVerbose()) console.log(`[kaka-bootstrap] ${line}`); },
    });
  }
  return bootstrapRuntime;
}

function currentEngineStatus() {
  const cfg=effectiveModelConfig();
  if(cfg.unavailable)return {...modelDisplayMeta(cfg),...publicModelCatalog(),state:'idle',stage:cfg.error,error:cfg.error,ready:false,version:'0.18.21',active:null,bootstrap:null};
  if(deferredRuntime&&!hermesRuntime)return decorateEngineStatus({state:'idle',ready:false,stage:deferredRuntimeStage,error:null,version:'0.18.21',active:null,deferredRuntime:true,bootstrap:null});
  const bootstrap = bootstrapRuntime ? bootstrapRuntime.status() : null;
  if (hermesRuntime) {
    const s = hermesRuntime.status();
    return decorateEngineStatus({ ...s, bootstrap, runtimeSource: bootstrap?.source || (app.isPackaged ? null : 'dev-venv') });
  }
  const meta = modelDisplayMeta(effectiveModelConfig());
  if (bootstrap) {
    const wait = bootstrap.state === 'ready';
    return decorateEngineStatus({
      state: bootstrap.state === 'error' ? 'error' : 'starting',
      stage: wait ? '正在启动 Hermes Agent…' : (bootstrap.stage || '检查本机运行环境'),
      error: bootstrap.error, ready: false, version: '0.18.21', ...meta, engine: 'hermes-agent',
      tools: ['read_file', 'write_file', 'patch', 'search_files'], active: null,
      bootstrap, runtimeSource: bootstrap.source,
    });
  }
  return decorateEngineStatus({
    state: 'starting', stage: '检查本机运行环境', error: null, ready: false, version: '0.18.21', ...meta,
    engine: 'hermes-agent', tools: ['read_file', 'write_file', 'patch', 'search_files'], active: null,
  });
}

function initRuntimePipeline() {
  if(deferredRuntime)return Promise.resolve();
  if (pipelinePromise) return pipelinePromise;
  const generation = ++pipelineGeneration,epoch=sessionEpoch;
  const emitCurrent=evt=>{if(generation===pipelineGeneration&&epoch===sessionEpoch&&!shuttingDown)emitBoundRuntimeEvent(evt,epoch,generation);};
  pipelinePromise = (async () => {
    try {
      const initialConfig=effectiveModelConfig();
      if(initialConfig.unavailable){
        appliedModelSignature=runtimeSignature(initialConfig);
        emitCurrent({type:'gateway',state:'idle',stage:initialConfig.error,error:initialConfig.error,version:'0.18.21',...modelDisplayMeta(initialConfig)});
        await Promise.resolve(); // allow pipelinePromise to be assigned before finally clears it
        return;
      }
      const devDirect = !app.isPackaged && process.env.KAKA_FORCE_BOOTSTRAP !== '1';
      const runtimeHome=runtimeUserData();
      if (devDirect) {
        activeRuntimeEnv = null;
        const modelConfig = effectiveModelConfig();
        appliedModelSignature = runtimeSignature(modelConfig);
        hermesRuntime = new HermesRuntime({
          app, engineRoot: DEV_ENGINE_ROOT, overlayDir: path.join(DEV_ENGINE_ROOT, 'kaka'), userData:runtimeHome,
          modelConfig,
          onEvent: emitCurrent, log: (line) => { if (runtimeVerbose()) console.log(`[kaka-engine] ${line}`); },
        });
        await hermesRuntime.start();
        return;
      }
      const bootstrap = bootstrapForPackage();
      const result = await bootstrap.ensure();
      if (generation !== pipelineGeneration || epoch!==sessionEpoch || shuttingDown) return;
      if (!result || !result.ok) return;
      activeRuntimeEnv = result.env;
      const modelConfig = effectiveModelConfig();
      appliedModelSignature = runtimeSignature(modelConfig);
      if(modelConfig.unavailable){emitCurrent({type:'gateway',state:'idle',stage:modelConfig.error,error:modelConfig.error,version:'0.18.21',...modelDisplayMeta(modelConfig)});return;}
      hermesRuntime = new HermesRuntime({
        app, engineRoot: result.env.engineRoot, overlayDir: path.join(result.env.engineRoot, 'kaka'),
        pythonPath: result.env.python, sitePackages: result.env.sitePackages, runtimeRoot: result.env.root,
        userData:runtimeHome, modelConfig, onEvent: emitCurrent, log: (line) => { if (runtimeVerbose()) console.log(`[kaka-engine] ${line}`); },
      });
      await hermesRuntime.start();
    } catch (e) {
      if (e && e.code === 'KAKA_BOOTSTRAP_CANCELED') return;
      if (generation === pipelineGeneration && epoch===sessionEpoch && !shuttingDown) {
        emitCurrent({ type: 'gateway', state: 'error', stage: '启动失败', error: String(e?.message || e), version: '0.18.21', ...modelDisplayMeta(effectiveModelConfig()) });
      }
    } finally {
      if (generation === pipelineGeneration) pipelinePromise = null;
    }
  })();
  return pipelinePromise;
}

function retireRuntime(runtime){
  if(!runtime)return Promise.resolve();
  retiredRuntimes.add(runtime);
  if(retiringRuntimePromises.has(runtime))return retiringRuntimePromises.get(runtime);
  const stop=Promise.resolve().then(()=>runtime.shutdown()).then(()=>{retiredRuntimes.delete(runtime);}).finally(()=>retiringRuntimePromises.delete(runtime));
  retiringRuntimePromises.set(runtime,stop);return stop;
}
async function restartRuntimePipeline({start=true}={}) {
  const oldRuntime=hermesRuntime,oldPromise=pipelinePromise;
  hermesRuntime=null;activeRuntimeEnv=null;pipelinePromise=null;appliedModelSignature=null;engineTaskBindings.clear();
  const generation=++pipelineGeneration,epoch=sessionEpoch;
  try{bootstrapRuntime?.cancel();}catch{/* ignore */}
  if(oldRuntime)retiredRuntimes.add(oldRuntime);
  // Retain any unconfirmed handles across restarts/account switches. No new
  // gateway or restoration can race a child whose exit was not confirmed.
  runtimeDrain=Promise.allSettled([runtimeDrain,oldPromise,...[...retiredRuntimes].map(retireRuntime)]);
  await runtimeDrain;
  if(shuttingDown||generation!==pipelineGeneration||epoch!==sessionEpoch)return {ok:false,error:'运行环境已被新会话替换'};
  if(retiredRuntimes.size)return {ok:false,error:'无法确认旧 Hermes 进程已经退出，请稍后重试。'};
  if(start&&!deferredRuntime)initRuntimePipeline();
  return {ok:true};
}

// ---------------------------------------------------------------------------
// 更新源信息（离线检查：读取随发布物附带的 update.json）
// ---------------------------------------------------------------------------
function readUpdateInfo() {
  const files=app.isPackaged
    ?[path.join(process.resourcesPath,'update.json'),path.join(APP_ROOT,'update.json')]
    :[path.join(APP_ROOT,'..','releases','update.json'),path.join(APP_ROOT,'update.json')];
  return offlineUpdateInfo({files,currentVersion:app.getVersion()});
}
const signedUpdateClient=createUpdateClient({
  isPackaged:()=>app.isPackaged,userData:()=>userData,resourcesPath:()=>process.resourcesPath,
  currentVersion:()=>app.getVersion(),platform:process.platform,arch:process.arch,productId:BRAND_CONFIG.product_id,
});

// Explicit user resource actions; never expose the authenticated fetch URL,
// bearer, file path, or unchecked bytes to the renderer.
function courseAssetPermission(req){
  return signedIn(req.meetingId===null?'course.read':'meeting.read')&&
    !(req.meetingId===null&&signedIn('meeting.read')&&!signedIn('class.read'));
}
async function courseAssetRequest(action,input){
  let req,op;
  try{
    req=courseAssets.normalizeRequest(input,action);
    if(req.expectedEpoch!==sessionEpoch)return changedSession();
    if(!courseAssetPermission(req))throw courseAssets.fail('forbidden','当前账号没有此课程附件的查看权限。',403);
    const origin=courseAssets.trustedOrigin(API_BASE);
    if(courseAssetOperation)throw courseAssets.fail('asset_busy','上一项附件操作还未完成，请稍候。',409);
    op={req,controller:new AbortController(),token:session.token};courseAssetOperation=op;
    const guard=()=>{
      if(req.expectedEpoch!==sessionEpoch||op.token!==session.token)throw courseAssets.fail('session_changed','登录会话已变更，旧附件请求已丢弃。',409);
      if(courseAssetOperation!==op||op.controller.signal.aborted)throw courseAssets.fail('asset_cancelled','附件操作已取消。',409);
      if(!courseAssetPermission(req))throw courseAssets.fail('forbidden','当前账号已没有此课程附件的查看权限。',403);
    };
    let target=null;
    if(action==='download'){
      if(!dialog?.showSaveDialog)throw courseAssets.fail('asset_save_failed','当前运行环境无法打开安全保存对话框。',503);
      const options={title:'另存为课件原件（不会覆盖已有文件）',defaultPath:courseAssets.suggestedName(req.proof),filters:[{name:req.proof.format.toUpperCase()+' 课件',extensions:courseAssets.FORMATS[req.proof.format].ext}]};
      const selection=await (mainWindow?dialog.showSaveDialog(mainWindow,options):dialog.showSaveDialog(options));guard();
      if(selection?.canceled)return {ok:true,data:{cancelled:true}};
      target=courseAssets.saveTarget(selection?.filePath,req.proof);
    }
    let response;
    try{response=await fetch(origin+req.endpoint,{method:'GET',headers:{Authorization:'Bearer '+op.token,Accept:req.proof.mime,'Accept-Encoding':'identity'},redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.any([op.controller.signal,AbortSignal.timeout(180000)])});}
    catch{guard();throw courseAssets.fail('asset_transfer_failed','课件传输未完成，请检查网络后重试。',503);}
    try{guard();}catch(e){await courseAssets.discard(response);throw e;}
    if(!response.ok){
      const code=await courseAssets.readError(response,guard);guard();
      if(sessionFailure({status:response.status,error:{code}},req.endpoint)){
        expireSession({status:response.status,error:{code:code||'session_revoked',message:'账号权限或登录已失效，请重新登录。'}});
        return {ok:false,status:response.status,error:{code:code||'session_revoked',message:'账号权限或登录已失效，请重新登录。'}};
      }
      if(response.status===429&&code===ORG_RATE_CODE){
        const retry=retryHeaderSeconds(response.headers?.get('retry-after'));
        return {ok:false,status:429,error:{code:ORG_RATE_CODE,message:orgRateMessage(retry)},...(retry===null?{}:{retry_after:retry})};
      }
      throw courseAssets.fail(code==='asset_preview_unavailable'?'asset_preview_unavailable':'asset_unavailable',code==='asset_preview_unavailable'?'当前没有可用预览，请下载课件原件。':'此附件已不可访问或课堂已结束，请刷新课程后核对。',response.status);
    }
    const bytes=await courseAssets.verifiedBytes(response,req.proof,guard);guard();
    // Recheck identity after a potentially long private file stream, before a
    // file is exposed to the renderer or written to the selected local path.
    const verified=await cloudFetch('GET','/api/auth/me',undefined,10000,op.token,{noRedirect:true});guard();
    if(!verified.ok||verified.data?.user?.id!==session.user?.id||verified.data?.org?.id!==session.org?.id||!capabilitiesFromMe(verified.data).includes(req.meetingId===null?'course.read':'meeting.read'))throw courseAssets.fail('forbidden','服务器未确认当前账号仍具有课件访问权限。',403);
    if(action==='download')return {ok:true,data:courseAssets.saveVerifiedBytes(target,req.proof,bytes,guard)};
    return {ok:true,data:{bytes:Uint8Array.from(bytes),mime:req.proof.mime,sha256:req.proof.sha256,size_bytes:req.proof.size_bytes}};
  }catch(e){return req&&req.expectedEpoch!==sessionEpoch?changedSession():courseAssets.failure(e);}
  finally{if(courseAssetOperation===op)courseAssetOperation=null;}
}
function cancelCourseAsset(input){
  try{
    const req=courseAssets.cancelRequest(input);
    if(req.expectedEpoch!==sessionEpoch)return changedSession();
    if(courseAssetOperation?.req.requestId===req.requestId&&courseAssetOperation.req.expectedEpoch===req.expectedEpoch)courseAssetOperation.controller.abort();
    return {ok:true};
  }catch(e){return courseAssets.failure(e);}
}

// Creative materials are a separate, normal-session-only library, never
// reachable through lesson attachments, generic cloud IPC, or model tools.
function materialAccess(){return signedIn('creative_material.read')&&signedIn('class.read');}
function materialEpoch(epoch,token=session.token){if(epoch!==sessionEpoch||token!==session.token)throw courseAssets.fail('session_changed','登录会话已变化，旧素材请求已丢弃。',409);if(!materialAccess())throw courseAssets.fail('forbidden','当前账号没有正常创意素材库权限。',403);}
async function materialCatalog(action,input){
 let epoch;
 try{const selection=action==='list'?materials.listInput(input):{epoch:materials.categoriesInput(input),endpoint:materials.ROOT+'/categories'};epoch=selection.epoch;materialEpoch(epoch);courseAssets.trustedOrigin(API_BASE);
 const token=session.token,r=await cloudFetch('GET',selection.endpoint,undefined,20000,undefined,{noRedirect:true});materialEpoch(epoch,token);
 if(!r.ok)return r;return {ok:true,data:action==='list'?materials.listReply(r.data,Number(session.org.id)):materials.categoriesReply(r.data)};
 }catch(e){return epoch!==undefined&&epoch!==sessionEpoch?changedSession():courseAssets.failure(e);}
}
function materialProject(req,op){
 if(!signedIn('creative_material.import')||!signedIn('work.manage')||!signedIn('work.read'))throw courseAssets.fail('forbidden','当前账号没有作品导入权限。',403);
 runIdentity(req.expectedEpoch,req.expectedGeneration,req.projectId);
 if(!sameRunProject(req.projectId,req.expectedEpoch,req.expectedGeneration))throw courseAssets.fail('activation_changed','当前作品已切换，请重新打开素材库。',409);
 projectWriter(req.projectId,req.expectedEpoch,req.expectedGeneration,{allowCreativeImport:op});
 const meta=requireExistingProject(req.projectId);
 if(!sameRunProject(req.projectId,req.expectedEpoch,req.expectedGeneration)||engineStartOperation||hermesRuntime?.active||projectRuns.size||syncLeases.size||visionOperation||asrOperation||teachingOperation||sharingOperation||modelSelectionOperation)throw courseAssets.fail('material_import_busy','请先完成当前创作、运行或同步，再明确导入素材。',409);
 return meta;
}
async function materialTransfer(action,input){
 let req,op,pending;
 try{
  req=materials.request(input,action);materialEpoch(req.expectedEpoch);const origin=courseAssets.trustedOrigin(API_BASE);
  if(creativeTransferOperation)throw courseAssets.fail('asset_busy','已有素材操作正在进行，请稍候。',409);
  if(action==='import'){requireChatIdle();materialProject(req,null);}
  op={req,action,controller:new AbortController(),token:session.token};creativeTransferOperation=op;
  if(action==='import')pending=registerPendingWrite(req.projectId);
  const guard=()=>{materialEpoch(req.expectedEpoch,op.token);if(creativeTransferOperation!==op||op.controller.signal.aborted)throw courseAssets.fail('asset_cancelled','素材操作已取消。',409);if(action==='import')materialProject(req,op);};
  const revalidate=async()=>{
   const r=await cloudFetch('GET',materials.ROOT+'/'+req.materialId,undefined,20000,undefined,{noRedirect:true});guard();
   if(!r.ok)throw courseAssets.fail('material_import_forbidden','素材或许可已变化，请刷新素材库。',r.status||409);
   return materials.assertImportBinding(r.data?.data,req,Number(session.org.id));
  };
  if(action==='import'){
   await revalidate();guard();
   const initial=materials.inspectProject(projectDir(req.projectId),req);if(initial.already)return {ok:true,data:{path:initial.rel,already_present:true,sha256:req.proof.sha256}};
  }
  let target=null;
  if(action==='download'){
   if(!dialog?.showSaveDialog)throw courseAssets.fail('asset_save_failed','当前环境无法打开保存对话框。',503);
   const options={title:'另存为素材原件（不会覆盖已有文件）',defaultPath:courseAssets.suggestedName(req.proof),filters:[{name:req.proof.format.toUpperCase()+' 素材',extensions:materials.FORMATS[req.proof.format].ext}]};
   const dest=await(mainWindow?dialog.showSaveDialog(mainWindow,options):dialog.showSaveDialog(options));guard();if(dest?.canceled)return {ok:true,data:{cancelled:true}};target=courseAssets.saveTarget(dest?.filePath,req.proof,materials.FORMATS);
  }
  let response;
  try{response=await fetch(origin+req.endpoint,{method:'GET',headers:{Authorization:'Bearer '+op.token,Accept:req.proof.mime,'Accept-Encoding':'identity'},redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.any([op.controller.signal,AbortSignal.timeout(180000)])});}
  catch{guard();throw courseAssets.fail('asset_transfer_failed','素材传输未完成，请检查网络。',503);}
  try{guard();}catch(e){await courseAssets.discard(response);throw e;}
  if(!response.ok){const code=await courseAssets.readError(response,guard);guard();if(sessionFailure({status:response.status,error:{code}},req.endpoint)){expireSession({status:response.status,error:{code:code||'session_revoked',message:'登录身份已失效，请重新登录。'}});return {ok:false,status:response.status,error:{code:code||'session_revoked',message:'登录身份已失效，请重新登录。'}};}
   if(response.status===429&&code===ORG_RATE_CODE){const retry=retryHeaderSeconds(response.headers?.get('retry-after'));return {ok:false,status:429,error:{code:ORG_RATE_CODE,message:orgRateMessage(retry)},...(retry===null?{}:{retry_after:retry})};}
   throw courseAssets.fail(action==='import'?'material_import_forbidden':'material_unavailable','素材或访问许可已变化，请刷新后重新选择。',response.status);
  }
  const bytes=await courseAssets.verifiedBytes(response,req.proof,guard);guard();
  if(action==='download')return {ok:true,data:courseAssets.saveVerifiedBytes(target,req.proof,bytes,guard,materials.FORMATS)};
  if(action==='preview')return {ok:true,data:{bytes:Uint8Array.from(bytes),mime:req.proof.mime,size_bytes:req.proof.size_bytes,sha256:req.proof.sha256}};
  await revalidate();guard();const result=materials.saveImport(projectDir(req.projectId),req,bytes,guard,projectPath);
  // The original work files and cloud identity are untouched; this only adds
  // a fixed local media file. No AI send, sync, or public publication.
  return {ok:true,data:{...result,sha256:req.proof.sha256}};
 }catch(e){return req&&req.expectedEpoch!==sessionEpoch?changedSession():courseAssets.failure(e);}
 finally{if(pending)pendingProjectWrites.delete(pending);if(creativeTransferOperation===op)creativeTransferOperation=null;}
}
function materialCancel(input){try{const r=materials.cancel(input);if(r.expectedEpoch!==sessionEpoch)return changedSession();if(creativeTransferOperation?.req.expectedEpoch===r.expectedEpoch&&creativeTransferOperation.req.requestId===r.requestId)creativeTransferOperation.controller.abort();return {ok:true};}catch(e){return courseAssets.failure(e);}}

// ---------------------------------------------------------------------------
// IPC 注册
// ---------------------------------------------------------------------------
function registerIpc() {
  ipcMain.handle('creative-materials:list',(_e,input)=>materialCatalog('list',input));
  ipcMain.handle('creative-materials:categories',(_e,input)=>materialCatalog('categories',input));
  for(const action of ['preview','download','import'])ipcMain.handle('creative-materials:'+action,(_e,input)=>materialTransfer(action,input));
  ipcMain.handle('creative-materials:cancel',(_e,input)=>materialCancel(input));
  ipcMain.handle('course-assets:preview',(_e,input)=>courseAssetRequest('preview',input));
  ipcMain.handle('course-assets:download',(_e,input)=>courseAssetRequest('download',input));
  ipcMain.handle('course-assets:cancel',(_e,input)=>cancelCourseAsset(input));
  ipcMain.handle('app:info', () => {
    const engine = currentEngineStatus();
    return {
      name: BRAND.name, en: BRAND.en, persona: BRAND.persona, brand:BRAND_CONFIG, version: app.getVersion(),
      engineVersion: `Hermes ${engine.version}`, mode: engine.mode, engineModeLabel: engine.modeLabel,
      engineCommit: brandMeta.fork_commit_full || brandMeta.fork_commit || '73ebbb3',
      apiBase: API_BASE, isPackaged: app.isPackaged, platform: process.platform,
      paths: { projects: storageSummary().projects, engine: activeRuntimeEnv?.root || engineRootDir() }, legacy_projects_pending:storageSummary().legacy_projects_pending, shareSite: false,
      engineOnline: engine.state === 'ready' && engine.ready, engine,
      serverProfile:{configured:Boolean(profileState),locked:profileLocked,invalid:profileInvalid,label:profileState?.label||'默认机构服务'},
    };
  });
  const profileProblem=(message,code='server_profile_unavailable',status=400)=>({ok:false,status,error:{code,message}});
  const profileCanChange=()=>!profileRestartPending&&!profileLocked&&!sessionVerified&&!activeAccount&&!pendingLogin&&!loginTransitions.size&&!recoveryOperation&&!projectRuns.size;
  const profileStatus=()=>({ok:true,data:{origin:API_BASE,label:profileState?.label||'默认机构服务',configured:Boolean(profileState),locked:profileLocked,invalid:profileInvalid,can_change:profileCanChange()}});
  ipcMain.handle('app:server-profile-status',()=>profileStatus());
  ipcMain.handle('app:import-server-profile',async()=>{
    if(!profileCanChange()||profileOperation)return profileProblem('请退出当前账号，完成正在进行的验证后再配置机构地址。','profile_busy',409);
    if(!dialog?.showOpenDialog)return profileProblem('当前客户端无法选择配置文件。');const operation={};profileOperation=operation;const authAt=authOperation;
    try{const result=await dialog.showOpenDialog(mainWindow,{title:'选择机构提供的连接配置（不会自动连接）',properties:['openFile'],filters:[{name:'机构连接配置',extensions:['json']}]});if(profileOperation!==operation||authAt!==authOperation||!profileCanChange())return changedSession();if(result.canceled||result.filePaths?.length!==1)return {ok:false,canceled:true};const p=institutionProfile.readProfileFile(result.filePaths[0],BRAND_CONFIG);return {ok:true,data:{label:p.label,origin:p.origin}};}catch(e){return profileProblem(e.message||'机构连接配置无效。');}finally{if(profileOperation===operation)profileOperation=null;}
  });
  ipcMain.handle('app:check-server-profile',async(_e,input={})=>{
    if(!profileCanChange()||profileOperation)return profileProblem('请在退出当前账号后配置机构服务。','profile_busy',409);
    if(!input||Object.keys(input).sort().join(',')!=='label,origin')return profileProblem('配置参数不正确。');const operation={};profileOperation=operation;const authAt=authOperation;profileCheck=null;
    try{const p=institutionProfile.validateProfile({schema:1,product_id:BRAND_CONFIG.product_id,label:input.label,origin:input.origin},BRAND_CONFIG);const result=await institutionProfile.probeProfile(p,BRAND_CONFIG);if(profileOperation!==operation||authAt!==authOperation||!profileCanChange())return changedSession();const id=crypto.randomBytes(16).toString('hex');profileCheck={id,profile:p,authAt,expires:Date.now()+120000};return {ok:true,data:{...result,check_id:id}};}catch(e){return profileProblem(e.message||'机构服务校验未完成。');}finally{if(profileOperation===operation)profileOperation=null;}
  });
  ipcMain.handle('app:apply-server-profile',async(_e,input={})=>{
    const checked=profileCheck;if(!profileCanChange()||profileOperation)return profileProblem('请在退出当前账号后配置机构服务。','profile_busy',409);
    if(!checked||!input||Object.keys(input).sort().join(',')!=='check_id,confirm_origin'||input.check_id!==checked.id||input.confirm_origin!==checked.profile.origin||checked.authAt!==authOperation||Date.now()>=checked.expires)return profileProblem('机构地址确认已过期或不匹配，请重新检查。','profile_confirmation_required',409);
    const operation={};profileOperation=operation;profileCheck=null;
    try{await institutionProfile.probeProfile(checked.profile,BRAND_CONFIG);if(profileOperation!==operation||checked.authAt!==authOperation||!profileCanChange())return changedSession();if(typeof app.relaunch!=='function'||typeof app.quit!=='function')return profileProblem('客户端暂无法安全重启。');verifyBrandStorage(userData,BRAND_CONFIG);institutionProfile.writeProfile(userData,checked.profile,BRAND_CONFIG);profileRestartPending=true;profileInvalid=true;authOperation++;clearSession();await restartRuntimePipeline({start:false}).catch(()=>{});setTimeout(()=>{app.relaunch();app.quit();},150);return {ok:true,requires_restart:true};}catch(e){return profileProblem(e.message||'机构配置未保存。');}finally{if(profileOperation===operation)profileOperation=null;}
  });
  ipcMain.handle('app:update-info', () => readUpdateInfo());
  ipcMain.handle('app:check-update', (event,...args)=>{
    if(args.length||event?.sender&&mainWindow?.webContents&&event.sender!==mainWindow.webContents||
       event?.senderFrame&&event?.sender?.mainFrame&&event.senderFrame!==event.sender.mainFrame)return updateErrorResult(app.getVersion(),'invalid_update_request');
    return signedUpdateClient.check();
  });
  ipcMain.handle('app:open-projects-dir', async () => { try { requireProject('work.manage');requireChatIdle();const repaired=recoverAccountLocalRecords(activeAccount);if(repaired.blocked.length)throw checkpointError('有作品恢复尚未完成，请先处理检查点记录。','checkpoint_recovery_required'); await shell.openPath(projectPath(projectsRoot,{mustExist:true})); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } });
  ipcMain.handle('app:show-item', (_e, rel) => {
    try { requireProject('work.manage');
      const r = safeRel(rel);
      if(r!=='projects')return {ok:false};
      requireChatIdle();if(recoverAccountLocalRecords(activeAccount).blocked.length)return {ok:false};
      shell.openPath(projectPath(projectsRoot,{mustExist:true}));
      return { ok: true };
    } catch { return { ok: false }; }
  });

  // ---- auth ----
  ipcMain.handle('auth:demo-status',(_e,...args)=>profileInvalid?{ok:true,enabled:false}:demoStatus(...args));
  ipcMain.handle('auth:recovery-status',(_e,input)=>profileInvalid?{ok:false,status:403,error:{code:'invalid_server_profile',message:'请先核对机构服务地址。'}}:recoveryStatus(input));
  ipcMain.handle('auth:send-reset-code',(_e,input)=>profileInvalid||profileOperation?{ok:false,status:403,error:{code:'invalid_server_profile',message:'请先核对机构服务地址。'}}:recoveryRequest('send',input));
  ipcMain.handle('auth:reset-password',(_e,input)=>profileInvalid||profileOperation?{ok:false,status:403,error:{code:'invalid_server_profile',message:'请先核对机构服务地址。'}}:recoveryRequest('reset',input));
  const authChallengeError=(message,code='invalid_auth_challenge',status=400)=>({ok:false,status,error:{message,code}});
  const authSecure=()=>accountSecurity.secureAuthTransport(API_BASE);
  const invalidHttps=()=>authChallengeError('账号安全操作需要 HTTPS 机构服务（本机开发地址除外）。','auth_https_required',403);
  async function finishAuthResponse(data,{operation,epoch,current,stopped,stoppedPython,previous=null}){
    let stage;try{stage=accountSecurity.authStage(data);}catch(e){return authChallengeError(e.message,'invalid_session');}
    if(!current())return changedSession();
    if(stage.stage!=='authenticated'){
      if(previous?.challenge==='mfa'&&stage.stage!=='password')return authChallengeError('服务器未完成二次验证流程，请重新登录','invalid_session');
      const [,pythonClosed]=await Promise.all([stopped,stoppedPython]);
      if(!current())return changedSession();
      if(!pythonClosed.ok)return authChallengeError('无法确认旧 Python 进程退出','run_exit_unconfirmed',409);
      const id=previous?.id||crypto.randomBytes(16).toString('hex');
      pendingLogin={id,token:stage.token,challenge:stage.stage,operation,epoch,expiresAt:Date.now()+stage.expires_in*1000};
      return {ok:true,challenge:stage.stage,challenge_id:id,expires_in:stage.expires_in};
    }
    // Even a purported normal login response is not persisted or made
    // globally accessible until an explicit authenticated /me confirms it.
    const token=stage.token;
    const me=await cloudFetch('GET','/api/auth/me',undefined,20000,token,{noRedirect:true});
    if(!current())return changedSession();
    if(!me.ok)return accountSecurity.securityRemoteFailure(me);
    if(!accountSecurity.fullSessionResponse(me.data)||!identityValid(me.data?.user,me.data?.org||null))return authChallengeError('服务器未确认完整账号身份，请重新登录','invalid_identity',403);
    const [,pythonClosed]=await Promise.all([stopped,stoppedPython]);
    if(!current())return changedSession();
    if(!pythonClosed.ok)return authChallengeError('无法确认旧 Python 进程退出','run_exit_unconfirmed',409);
    session={token,user:null,org:null};
    if(!applyVerifiedMe(me.data)){clearSession();return authChallengeError('服务器未确认账号权限，请联系管理员','invalid_identity',403);}
    persistSession();preferredModelId=loadPreferredModel();reasoningPreferences=loadReasoningPreferences();
    if(isStudent())await refreshStudentProtection(epoch);
    if(!current())return changedSession();
    try{await applyModelRouting({forceRestart:true});}catch{/* 其它功能不依赖模型服务 */}
    if(!current()||session.token!==token||!sessionVerified)return changedSession();
    pendingLogin=null;
    const selected=effectiveModelConfig();
    return {ok:true,user:session.user,org:session.org,capabilities:session.user.capabilities,session_epoch:epoch,storage:storageSummary(),student_protection:isStudent()?studentProtection:null,mode:selected.mode,model:selected.id,modelLabel:realModelLabel(selected)};
  }
  ipcMain.handle('auth:login',async(_e,payload={})=>{
    if(profileInvalid)return authChallengeError('机构服务配置需要明确重新选择和确认，当前不能发送登录凭据。','invalid_server_profile',403);
    if(profileOperation)return authChallengeError('机构服务连接正处于检查或切换，请等待完成。','profile_busy',409);
    if(!authSecure())return invalidHttps();
    if(!payload||Object.keys(payload).sort().join(',')!=='account,password'||typeof payload.account!=='string'||typeof payload.password!=='string'||payload.account.length>32||payload.password.length>128)return authChallengeError('请输入账号和密码');
    const account=payload.account.trim(),password=payload.password;
    if(!account||!password)return authChallengeError('请输入账号和密码');
    if(recoveryOperation?.action==='reset')return recovery.failure(recovery.recoveryError('recovery_busy','密码重置请求正在确认，请等待结果后再登录。',409));
    const operation=++authOperation;loginTransitions.add(operation);
    try{
      clearSession();
      const epoch=sessionEpoch,stoppedPython=pythonRunDrain,stopped=restartRuntimePipeline({start:false}).catch(()=>{});
      const current=()=>operation===authOperation&&epoch===sessionEpoch;
      if(logoutDrain)await logoutDrain;
      if(!current())return changedSession();
      const r=await cloudFetch('POST','/api/auth/login',{account,password},20000,undefined,{noRedirect:true,includeRetryAfter:true});
      if(!current())return changedSession();
      if(!r.ok){await Promise.all([stopped,stoppedPython]);return current()?accountSecurity.securityRemoteFailure(r):changedSession();}
      return await finishAuthResponse(r.data,{operation,epoch,current,stopped,stoppedPython});
    }finally{loginTransitions.delete(operation);}
  });
  ipcMain.handle('auth:cancel-challenge',(_e,input)=>{
    const pending=pendingLogin;
    if(!pending||input?.challenge_id!==pending.id)return {ok:true,ignored:true};
    ++authOperation;clearSession();restartRuntimePipeline({start:false}).catch(()=>{});
    return {ok:true};
  });
  ipcMain.handle('auth:continue-challenge',async(_e,input={})=>{
    const pending=pendingLogin;
    if(!authSecure())return invalidHttps();
    if(!pending||input?.challenge_id!==pending.id||pending.epoch!==sessionEpoch||pending.operation!==authOperation)return authChallengeError('验证会话已变更，请重新登录','challenge_expired',401);
    if(Date.now()>=pending.expiresAt){pendingLogin=null;return authChallengeError('验证会话已过期，请重新登录','challenge_expired',401);}
    if(pendingLoginBusy)return authChallengeError('验证正在进行，请等待结果','challenge_busy',409);
    const current=()=>pendingLogin===pending&&pending.epoch===sessionEpoch&&pending.operation===authOperation;
    const mfa=pending.challenge==='mfa';let body;
    try{
      if(mfa){if(Object.keys(input).sort().join(',')!=='challenge_id,code,type')throw Error('验证参数不合法');body=accountSecurity.factorPayload({type:input.type,code:input.code});}
      else{if(Object.keys(input).sort().join(',')!=='challenge_id,new_password,old_password'||typeof input.old_password!=='string'||!input.old_password||input.old_password.length>128||typeof input.new_password!=='string'||input.new_password.length<6||input.new_password.length>128||input.old_password===input.new_password)throw Error('请输入当前密码及不同的有效新密码');body={old_password:input.old_password,new_password:input.new_password};}
    }catch(e){return authChallengeError(e.message);}
    pendingLoginBusy=true;loginTransitions.add(pending.operation);
    try{
      const r=await cloudFetch('POST',mfa?'/api/auth/mfa/verify':'/api/auth/password/change',body,20000,pending.token,{noRedirect:true,includeRetryAfter:true});
      if(!current())return changedSession();
      if(!r.ok){if(['session_revoked','token_expired','invalid_session','invalid_token'].includes(r.error?.code))pendingLogin=null;return accountSecurity.securityRemoteFailure(r);}
      if(!mfa){if(r.data?.ok!==true||r.data?.requires_relogin!==true)return authChallengeError('未确认密码已修改，请联系管理员');pendingLogin=null;return {ok:true,requires_relogin:true};}
      const operation=pending.operation,epoch=pending.epoch,currentLogin=()=>authOperation===operation&&sessionEpoch===epoch;
      return await finishAuthResponse(r.data,{operation,epoch,current:currentLogin,stopped:Promise.resolve(),stoppedPython:pythonRunDrain,previous:pending});
    }finally{if(pending.operation===authOperation)pendingLoginBusy=false;loginTransitions.delete(pending.operation);}
  });
  async function securityAccountAction(action,input={}){
    if(!signedIn()||!signedIn('class.read')||input?.expectedEpoch!==sessionEpoch)return changedSession();
    if(!authSecure())return invalidHttps();
    if(accountSecurityOperation)return authChallengeError('账号安全操作正在进行，请等待结果','challenge_busy',409);
    const epoch=sessionEpoch,token=session.token,op={epoch,token};
    const password=action==='change'?input.old_password:input.current_password;
    if(typeof password!=='string'||!password||password.length>128)return authChallengeError('请输入当前密码');
    const allowed=action==='change'?['old_password','new_password','expectedEpoch','factor']:['current_password','expectedEpoch','factor'];
    if(Object.keys(input).some(k=>!allowed.includes(k)))return authChallengeError('安全请求含未知字段');
    const body=action==='change'?{old_password:password,new_password:input.new_password}:{current_password:password};
    if(action==='change'&&(typeof input.new_password!=='string'||input.new_password.length<6||input.new_password.length>128||input.new_password===password))return authChallengeError('请使用不同的有效新密码');
    try{if(session.user?.mfa_enabled===true)body.factor=accountSecurity.factorPayload(input.factor);}catch(e){return authChallengeError(e.message);}
    accountSecurityOperation=op;
    try{
      const r=await cloudFetch('POST',action==='change'?'/api/auth/password/change':'/api/auth/sessions/revoke-all',body,20000,token,{noRedirect:true,includeRetryAfter:true});
      if(epoch!==sessionEpoch||session.token!==token)return changedSession();
      if(!r.ok)return accountSecurity.securityRemoteFailure(r);
      if(r.data?.ok!==true||r.data?.requires_relogin!==true)return authChallengeError('服务器未确认安全操作');
      expireSession({status:401,error:{code:'session_revoked',message:action==='change'?'密码已修改，请使用新密码重新登录。':'所有会话已撤销，请重新登录。'}});return {ok:true,requires_relogin:true};
    }finally{if(accountSecurityOperation===op)accountSecurityOperation=null;}
  }
  ipcMain.handle('auth:change-password',(_e,input)=>securityAccountAction('change',input));
  ipcMain.handle('auth:revoke-sessions',(_e,input)=>securityAccountAction('revoke',input));
  ipcMain.handle('auth:me', async () => {
    const token=session.token,epoch=sessionEpoch,operation=authOperation;
    if(!authSecure()){if(token)expireSession(invalidHttps());return invalidHttps();}
    if(!token)return {ok:false,status:401,user:null,error:{message:'请先登录',code:'unauthorized'}};
    const current=()=>operation===authOperation&&epoch===sessionEpoch&&session.token===token;
    const first=!sessionVerified,beforeAI=signedIn('ai.use');
    const me=await cloudFetch('GET','/api/auth/me',undefined,20000,token,{noRedirect:true});
    if(!current())return me.ok?changedSession():me;
    if(!me.ok)return {ok:false,status:me.status,error:me.error};
    if(!applyVerifiedMe(me.data)){
      const result={ok:false,status:403,error:{message:'账号身份或机构状态无效，请重新登录',code:'invalid_identity'}};
      expireSession(result);return result;
    }
    persistSession();
    if(first){preferredModelId=loadPreferredModel();reasoningPreferences=loadReasoningPreferences();}
    if(isStudent())await refreshStudentProtection(epoch);
    else{studentProtection=null;studentRealSelected=false;}
    if(!current())return changedSession();
    if(first||beforeAI!==signedIn('ai.use')){
      try{await applyModelRouting({forceRestart:true});}catch{/* 模型服务异常不阻止其他功能 */}
    }else if(signedIn('ai.use')&&!projectRuns.size&&!checkpointOperation&&!engineStartOperation&&!modelSelectionOperation&&!hermesRuntime?.active&&!refreshingModels){
      refreshingModels=true;
      try{
        await refreshCloudModelCatalog();
        if(current()&&!engineStartOperation&&!modelSelectionOperation&&!hermesRuntime?.active&&runtimeSignature(effectiveModelConfig())!==appliedModelSignature){runtimeMeetingId=null;await restartRuntimePipeline();}
      }catch{/* 非AI功能仍可使用 */}
      finally{if(epoch===sessionEpoch)refreshingModels=false;}
    }
    if(!current()||!sessionVerified)return changedSession();
    return {ok:true,user:session.user,org:session.org,capabilities:session.user.capabilities,session_epoch:epoch,storage:storageSummary(),student_protection:isStudent()?studentProtection:null};
  });
  ipcMain.handle('auth:logout', async () => {
    const oldToken=session.token;
    authOperation+=1;clearSession();
    const stoppedPython=pythonRunDrain,stopped=restartRuntimePipeline().catch(()=>{});
    // 先撤销本地权限；旧请求只用旧 token 发到服务端，不得清掉之后的新登录。
    if(oldToken&&authSecure()){const drain=cloudFetch('POST','/api/auth/logout',undefined,3500,oldToken,{noRedirect:true}).catch(()=>{});logoutDrain=drain;await drain;if(logoutDrain===drain)logoutDrain=null;}
    const [,pythonClosed]=await Promise.all([stopped,stoppedPython]);return pythonClosed.ok?{ok:true}:pythonClosed;
  });

  // ---- cloud proxy ----
  ipcMain.handle('cloud:request', async (_e, {method,path:apiPath,body,projectId,expectedEpoch,lockId,expectedGeneration}={}) => {
    if(expectedEpoch!=null&&expectedEpoch!==sessionEpoch)return changedSession();
    if(!signedIn())return {ok:false,status:session.token?403:401,error:{message:'当前账号不能访问机构桌面服务',code:session.token?'forbidden':'unauthorized'}};
    if(!String(apiPath).startsWith('/api/org/')) return {ok:false,status:403,error:{message:'桌面端只能访问机构服务，请在管理后台操作',code:'forbidden'}};
    // 仅对真实项目媒体生成绑定已存的课堂来源；不能由渲染层改写课堂 ID。
    let endpoint;
    try{endpoint=decodeURIComponent(new URL(String(apiPath),'http://localhost').pathname).replace(/\/+$/,'');}
    catch{return {ok:false,status:400,error:{code:'invalid_path',message:'接口地址不正确。'}};}
    // URL canonicalization can resolve encoded dot segments outside /api/org/.
    if(!endpoint.startsWith('/api/org/')||endpoint.split('/').some(part=>part==='.'||part==='..')||endpoint.includes('\\'))return {ok:false,status:403,error:{code:'forbidden',message:'桌面云端代理仅允许机构接口。'}};
    if(endpoint===materials.ROOT||endpoint.startsWith(materials.ROOT+'/'))return {ok:false,status:403,error:{code:'material_ipc_required',message:'创意素材只能通过已验证的素材库操作访问。'}};
    if(courseAssets.blockedCloudPath(endpoint))return {ok:false,status:403,error:{code:'asset_ipc_required',message:'课件原件和预览仅能通过课程附件专用操作访问。'}};
    if(endpoint===privacyPolicy.ROOT||endpoint.startsWith(privacyPolicy.ROOT+'/')||endpoint===privacyPolicy.CANDIDATES||endpoint.startsWith(privacyPolicy.CANDIDATES+'/')){
      try{
        const fixed=privacyPolicy.prepare({apiPath,method:String(method).toUpperCase(),body,role:session.user?.role,can:signedIn,epoch:sessionEpoch,expectedEpoch,projectId,lockId,expectedGeneration});
        if(!accountSecurity.secureAuthTransport(API_BASE))return {ok:false,status:403,error:{code:'privacy_https_required',message:'隐私处理必须使用 HTTPS 安全连接。'}};
        const epoch=sessionEpoch,result=await cloudFetch(fixed.method,fixed.path,fixed.body,20000,undefined,{noRedirect:true,noStore:true,maxResponseBytes:fixed.path.includes('/export?')?8*1024*1024:256*1024});
        return epoch===sessionEpoch?result:changedSession();
      }catch(e){return {ok:false,status:e.status||400,error:{code:e.code||'invalid_privacy_request',message:e.message||'隐私操作未完成。'}};}
    }
    if(endpoint===safetyReport.ROOT||endpoint.startsWith(safetyReport.ROOT+'/')){
      try{
        const fixed=safetyReport.prepare({apiPath,method:String(method).toUpperCase(),body,role:session.user?.role,can:signedIn,epoch:sessionEpoch,expectedEpoch,projectId,lockId,expectedGeneration});
        // Do not transmit a sensitive report or its bearer to a remote
        // clear-text API. Only the isolated loopback development exception.
        if(!recovery.transport(API_BASE,app.isPackaged,process.env.NODE_ENV).safe)
          return {ok:false,status:403,error:{code:'safety_https_required',message:'安全反馈必须使用 HTTPS 云端服务，请联系机构管理员配置安全连接。'}};
        const epoch=sessionEpoch,handoff=session.user?.role==='student'&&!signedIn('class.read');
        const result=await cloudFetch(fixed.method,fixed.path,fixed.body,20000,undefined,{noRedirect:true});
        if(epoch!==sessionEpoch)return changedSession();
        return handoff?safetyReport.handoffReceipt(result):result;
      }catch(e){return {ok:false,status:e.status||400,error:{code:e.code||'invalid_safety_report',message:e.message||'安全反馈操作未完成。'}};}
    }
    if(endpoint===protection.ROOT||endpoint.startsWith(protection.ROOT+'/')){
      if(!isStudent()||apiPath!==protection.STATUS_PATH||String(method).toUpperCase()!=='GET'||expectedEpoch!==sessionEpoch||body!==undefined||projectId!==undefined||lockId!==undefined||expectedGeneration!==undefined)
        return {ok:false,status:403,error:{code:'forbidden',message:'桌面仅能查询当前学生本人的机构使用授权状态。'}};
      return refreshStudentProtection(expectedEpoch);
    }
    if(String(method).toUpperCase()==='POST'&&(endpoint===WORK_ROOT||/^\/api\/org\/cloud\/works\/[1-9]\d*\/(?:revisions|publish|unpublish)$/.test(endpoint)))
      return leasedCloudWrite(endpoint,body,projectId,expectedEpoch,lockId);
    // RAG answers must use the project/session-bound agent bridge, not a
    // generic cloud request that could bypass the explicit model/refs consent.
    if(endpoint===referenceMedia.ROOT||endpoint.startsWith(referenceMedia.ROOT+'/'))return {ok:false,status:403,error:{code:'reference_ipc_required',message:'参考生成必须经当前作品专用确认入口。'}};
    if(endpoint===ASR_PATH||endpoint.startsWith(ASR_PATH+'/'))return {ok:false,status:403,error:{code:'asr_ipc_required',message:'语音转写必须使用当前作品专用的音频确认操作。'}};
    if(endpoint===studentMediaReview.ROOT||endpoint.startsWith(studentMediaReview.ROOT+'/'))return {ok:false,status:403,error:{code:'media_review_ipc_required',message:'学生媒体审核须使用本人当前作品专用入口。'}};
    if(endpoint===SHARE_ROOT||endpoint.startsWith(SHARE_ROOT+'/'))return {ok:false,status:403,error:{code:'share_ipc_required',message:'公开分享必须从已验证的本人作品操作。'}};
    if(endpoint===MCP_PATH||endpoint.startsWith(MCP_PATH+'/')||endpoint===TEACHING_ROOT||endpoint.startsWith(TEACHING_ROOT+'/'))return {ok:false,status:403,error:{code:'teaching_ipc_required',message:'教学工具必须通过当前作品的官方只读抽屉访问。'}};
    if(endpoint===KNOWLEDGE_ANSWER||endpoint.startsWith(KNOWLEDGE_ANSWER+'/'))return {ok:false,status:403,error:{code:'agent_send_required',message:'请通过知识库引用问答确认后发送。'}};
    if(endpoint.startsWith(KNOWLEDGE_ROOT+'/')&&!signedIn('knowledge.search'))return {ok:false,status:403,error:{code:'forbidden',message:'当前账号未开通知识库检索权限。'}};
    // Vision is an independent one-shot request. The renderer cannot select
    // a path, bypass consent, or redirect the image to a changed provider.
    if(endpoint===VISION_PATH||endpoint.startsWith(VISION_PATH+'/')){
      if(String(method).toUpperCase()!=='POST'||!Number.isSafeInteger(expectedEpoch))return {ok:false,status:400,error:{code:'invalid_vision_request',message:'图片理解必须使用当前登录会话确认。'}};
      if(typeof projectId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId))return {ok:false,status:400,error:{code:'project_required',message:'请先打开本人作品，再使用图片理解。'}};
      if(checkpointOperation||projectRuns.size)return checkpointFailure(checkpointError('检查点恢复或 Python 运行正在进行，暂不可调用图片理解。'));
      if(asrOperation||referenceOperation||micPermit.busy())return asrFailure(asrError('语音转写正在进行，请稍候。','asr_busy'));
      if(visionOperation)return {ok:false,status:409,error:{code:'vision_busy',message:'上一张图片仍在分析，请勿重复提交。'}};
      const epoch=sessionEpoch,op={epoch,projectId};visionOperation=op;
      try{
        requireProject('ai.use','work.manage');requireFileGeneration(projectId,expectedGeneration);
        const source=classroomSource(requireExistingProject(projectId));
        const clean=validateVisionPayload(body);
        if(isStudent()&&!studentMediaReview.positive(clean.review_id))throw studentMediaReview.err('请先提交图片给本机构人工审核，批准后再确认发送。','student_media_review_required',403);
        const canonical=source?visionMeetingPath(source.meetingId):VISION_PATH;
        if((endpoint!==VISION_PATH&&endpoint!==canonical)||(clean.meeting_id!==undefined&&clean.meeting_id!==source?.meetingId))throw Object.assign(new Error('图片请求必须使用当前项目的课堂来源。'),{status:403,code:'forbidden'});
        // Validate classroom first; if ended, no image can fall back to personal charging.
        if(source)await validateProjectClassroom(source,epoch,{needsQuota:true});
        ensureSameSession(epoch,'ai.use','work.manage');
        await requireStudentScopes(epoch,'external_ai','media_upload');
        ensureSameSession(epoch,'ai.use','work.manage');
        const r=await cloudFetch('GET','/api/org/ai/runtime-config',undefined,3500);
        ensureSameSession(epoch,'ai.use','work.manage');
        if(r.ok)assertPackagePaid(normalizePackageEntitlement(r.data?.data?.package_entitlement),'kaka-vision');
        const binding=r.ok?normalizeVisionBinding(r.data?.data?.vision_model):null;
        if(!binding)throw Object.assign(new Error('无法确认图片理解模型的最新配置，请刷新并重新确认。'),{status:503,code:'model_not_configured'});
        if(!matchesVisionBinding(clean,binding))throw Object.assign(new Error('图片理解服务配置已变化，请刷新并重新确认服务商。'),{status:409,code:'vision_model_changed'});
        // The same project still exists under this verified identity immediately before upload.
        const verifiedSource=classroomSource(requireExistingProject(projectId));
        if((verifiedSource?.meetingId??null)!==(source?.meetingId??null))throw Object.assign(new Error('项目课堂来源已变化，请重新确认。'),{status:409,code:'invalid_classroom'});
        delete clean.meeting_id;if(source)clean.meeting_id=source.meetingId;
        // The server rechecks the binding pin at upstream dispatch, including
        // model/credential/price changes after the preceding GET.
        const response=await cloudFetch('POST',canonical,clean,120000,undefined,{noRedirect:true});
        if(epoch!==sessionEpoch)return changedSession();
        ensureSameSession(epoch,'ai.use','work.manage');requireFileGeneration(projectId,expectedGeneration);requireExistingProject(projectId);
        return response;
      }catch(e){return epoch!==sessionEpoch?changedSession():classroomFailure(e);}
      finally{if(visionOperation===op)visionOperation=null;}
    }
    if(String(method).toUpperCase()==='GET'&&/^\/api\/org\/ai\/video-generate\/[^/]+$/.test(endpoint)){
      if(checkpointOperation?.kind==='chat')return chatFailure(chatFailureError('正在归档并开启新会话，暂停媒体状态读取。'));
      const poll={epoch:sessionEpoch};mediaPollOperations.add(poll);
      try{return await cloudFetch(method,apiPath,body);}finally{mediaPollOperations.delete(poll);}
    }
    const mediaCreate=['/api/org/ai/image-generate','/api/org/ai/video-generate','/api/org/ai/audio-generate'].includes(endpoint)&&String(method).toUpperCase()==='POST';
    if(mediaCreate){
      if(asrOperation||referenceOperation||micPermit.busy())return asrFailure(asrError('语音转写正在进行，请稍候。','asr_busy'));
      if(typeof projectId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId))return {ok:false,status:400,error:{code:'project_required',message:'请先打开合法的作品，再生成媒体。'}};
      const epoch=sessionEpoch;let write;
      try{
        projectWriter(projectId,expectedEpoch,expectedGeneration);requireProject('ai.use');
        const source=classroomSource(requireExistingProject(projectId));write=registerPendingWrite(projectId);
        if(source)await validateProjectClassroom(source,epoch,{needsQuota:true});
        ensureSameSession(epoch,'work.manage','ai.use');projectWriter(projectId,epoch,expectedGeneration);requireExistingProject(projectId);
        await requireStudentScopes(epoch,'external_ai',...(isStudent()?['media_upload']:[]));
        ensureSameSession(epoch,'work.manage','ai.use');projectWriter(projectId,epoch,expectedGeneration);
        const catalog=await cloudFetch('GET','/api/org/ai/runtime-config',undefined,3500);
        ensureSameSession(epoch,'work.manage','ai.use');projectWriter(projectId,epoch,expectedGeneration);
        const modelId=body?.model;
        assertPackagePaid(normalizePackageEntitlement(catalog.ok?catalog.data?.data?.package_entitlement:null),modelId);
        if(isStudent()){
          const kind=endpoint.includes('image-generate')?'image':endpoint.includes('audio-generate')?'audio':'video';
          if(kind==='video')throw studentMediaReview.err('学生视频尚无已核实的媒体审核交付协议，本次没有发送生成请求。','student_media_review_unavailable',403);
          if(apiPath!==endpoint)throw studentMediaReview.err();
          const ctx=await checkedMediaReviewProject({projectId,expectedEpoch:epoch,expectedGeneration},{needsLive:true});
          const policy=await fetchStudentMediaPolicy(ctx);
          body=studentMediaReview.generationBody(body,kind,policy[kind]);
          const result=await cloudFetch('POST',endpoint,{...body,...(source?{meeting_id:source.meetingId}:{})},240000,undefined,{noRedirect:true});
          assertMediaReviewSession(ctx);
          if(!result.ok)return result;
          return {...result,data:{data:studentMediaReview.normalizeGeneration(result.data?.data,ctx.student,ctx.meeting)}};
        }
        body={...body};delete body.meeting_id;
        if(source)body.meeting_id=source.meetingId;
        return await cloudFetch(method,apiPath,body);
      }catch(e){return epoch!==sessionEpoch?changedSession():classroomFailure(e);}
      finally{if(write)pendingProjectWrites.delete(write);}
    }
    // No generic renderer write can bypass the purpose-bound native AI
    // gateways above. Explicit local demo remains entirely local.
    if(endpoint.startsWith('/api/org/ai/')&&String(method).toUpperCase()!=='GET')
      return {ok:false,status:403,error:{code:'forbidden',message:'真实 AI 只能通过当前作品专用且已核对套餐权限的操作调用。'}};
    return cloudFetch(method,apiPath,body);
  });

  // Project transfer always uses a fresh verified normal account and fixed
  // native requests. The renderer cannot choose a filesystem path or URL.
  const transferFailure=e=>({ok:false,status:e.status||400,error:{code:e.code||'project_transfer_failed',message:e.message||'作品传输未完成。'}});
  const validTransferId=x=>Number.isSafeInteger(x)&&x>0;
  function transferContext(epoch){
    if(!Number.isSafeInteger(epoch)||epoch!==sessionEpoch)throw checkpointError('登录会话已变化，请重新打开作品传输。','session_changed');
    if(!recovery.transport(API_BASE,app.isPackaged,process.env.NODE_ENV).safe)throw checkpointError('作品传输需要安全 HTTPS 服务或本机地址。','transfer_https_required',403);
    requireProject('work.read','work.manage');
    if(session.user?.role==='student'&&signedIn('meeting.read')&&!signedIn('class.read'))throw checkpointError('课堂临时会话不允许导入、导出或恢复个人作品。','meeting_scope',403);
    return {id:session.user.id,org:session.org.id,token:session.token};
  }
  async function transferVerified(epoch){const a=transferContext(epoch),r=await cloudFetch('GET','/api/auth/me',undefined,10000,a.token,{noRedirect:true});if(!r.ok)throw Object.assign(Error(r.error?.message||'账号未获服务器确认'),{status:r.status,code:r.error?.code});const b=transferContext(epoch);if(a.token!==b.token||r.data?.user?.id!==a.id||r.data?.org?.id!==a.org||r.data?.user?.status!=='active'||r.data?.user?.role!==session.user.role||r.data?.org?.status!=='active'||!capabilitiesFromMe(r.data).includes('work.manage')||!capabilitiesFromMe(r.data).includes('work.read'))throw checkpointError('账号或作品权限已变化。','session_changed');return a;}
  async function transferCloud(p,epoch){const a=transferContext(epoch),r=await cloudFetch('GET',p,undefined,30000,a.token,{noRedirect:true,maxResponseBytes:projectTransfer.MAX_ARCHIVE});if(!r.ok)throw Object.assign(Error(r.error?.message||'云端备份不可读取'),{status:r.status,code:r.error?.code});transferContext(epoch);return r.data?.data;}
  function ownedTransferWork(w,a,id){if(!w||!validTransferId(w.id)||(id!==undefined&&w.id!==id)||w.org_id!==a.org||w.user_id!==a.id||w.status==='taken_down')throw checkpointError('不能恢复非本人或已下架的作品。','forbidden',403);return w;}
  ipcMain.handle('projects:cloud-backups',async(_e,{expectedEpoch}={})=>{try{const a=await transferVerified(expectedEpoch),items=await transferCloud(WORK_ROOT+'?scope=mine',expectedEpoch);if(!Array.isArray(items))throw Error('云端备份列表格式不正确。');return {ok:true,data:items.filter(w=>w?.can_edit===true&&w.user_id===a.id&&w.org_id===a.org&&w.status!=='taken_down'&&validTransferId(w.id)&&w.current_revision).map(w=>({id:w.id,title:String(w.title||'未命名作品').slice(0,120),kind:w.kind,updated_at:w.updated_at,current_revision:{id:w.current_revision.id,number:w.current_revision.number},revision_count:w.revision_count}))};}catch(e){return transferFailure(e);}});
  ipcMain.handle('projects:cloud-revisions',async(_e,{workId,expectedEpoch}={})=>{try{if(!validTransferId(workId))throw Error('作品编号不合法。');const a=await transferVerified(expectedEpoch),w=ownedTransferWork(await transferCloud(WORK_ROOT+'/'+workId,expectedEpoch),a,workId);if(w.can_edit!==true||!Array.isArray(w.revisions))throw Error('服务器未确认版本读取权。');return {ok:true,data:w.revisions.filter(r=>r.work_id===workId&&validTransferId(r.id)&&validTransferId(r.number)&&Number.isSafeInteger(r.size_bytes)&&r.size_bytes>=0&&r.size_bytes<=projectTransfer.MAX_TOTAL).map(r=>({id:r.id,number:r.number,size_bytes:r.size_bytes,created_at:r.created_at}))};}catch(e){return transferFailure(e);}});
  async function withTransfer(epoch,fn){let op=null;try{transferContext(epoch);requireCheckpointIdle();op={kind:'transfer',epoch};checkpointOperation=op;const a=await transferVerified(epoch);return await fn(a,()=>{transferContext(epoch);if(checkpointOperation!==op)throw checkpointError('旧作品传输请求已取消。','session_changed');});}catch(e){return transferFailure(e);}finally{if(checkpointOperation===op)checkpointOperation=null;}}
  ipcMain.handle('projects:restore-cloud',async(_e,{workId,revisionId,expectedEpoch}={})=>withTransfer(expectedEpoch,async(a,current)=>{
    if(!validTransferId(workId)||!validTransferId(revisionId))throw Error('请选择准确的云端作品与版本。');const d=await transferCloud(WORK_ROOT+'/'+workId+'/revisions/'+revisionId+'/restore',expectedEpoch);current();
    const w=ownedTransferWork(d?.work,a,workId),rev=d?.revision;if(!rev||rev.id!==revisionId||rev.work_id!==workId||!validTransferId(rev.number))throw Error('云端版本与所选记录不符。');const files=projectTransfer.normalizeFiles(d.files);if(files.reduce((n,f)=>n+f.size,0)!==rev.size_bytes)throw Error('云端版本完整性校验失败。');const classroom=d.classroom===null?null:classroomSource({classroom:d.classroom});await transferVerified(expectedEpoch);current();
    const created=projectTransfer.installProject(projectPath(projectsRoot,{mustExist:true}),{title:String(w.title||'恢复作品').slice(0,25)+'（恢复 r'+rev.number+'）',files,source:{workId,revisionId,number:rev.number},...(classroom?{classroom}:{})});return {ok:true,project:created};
  }));
  ipcMain.handle('projects:export-portable',async(_e,{id,expectedEpoch,expectedGeneration}={})=>withTransfer(expectedEpoch,async(_a,current)=>{
    requireExistingProject(id);requireFileGeneration(id,expectedGeneration);const meta=readMeta(id),files=projectTransfer.collectProject(projectDir(id)),bundle=projectTransfer.portableBundle(meta.title,files),bytes=Buffer.from(JSON.stringify(bundle),'utf8');if(bytes.length>projectTransfer.MAX_ARCHIVE)throw Error('项目包超出安全体积。');if(!dialog?.showSaveDialog)throw Error('当前客户端无法选择保存位置。');const selected=await dialog.showSaveDialog(mainWindow,{title:'导出作品副本（不含聊天、账号信息）',defaultPath:'作品-'+id+'.kaka-project',filters:[{name:'咔咔便携项目',extensions:['kaka-project']}],properties:['showOverwriteConfirmation','createDirectory']});current();if(selected.canceled||!selected.filePath)return{ok:false,canceled:true};await transferVerified(expectedEpoch);current();requireFileGeneration(id,expectedGeneration);
    // A selected existing path is not silently overwritten; the caller may choose a new name.
    const output=selected.filePath.toLowerCase().endsWith('.kaka-project')?selected.filePath:selected.filePath+'.kaka-project';let fd;try{fd=fs.openSync(output,'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}catch(e){if(fd!==undefined)try{fs.unlinkSync(output);}catch{}throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}return {ok:true,filename:path.basename(output),file_count:files.length};
  }));
  ipcMain.handle('projects:import-portable',async(_e,{expectedEpoch}={})=>withTransfer(expectedEpoch,async(_a,current)=>{
    if(!dialog?.showOpenDialog)throw Error('当前客户端无法选择项目文件。');const chosen=await dialog.showOpenDialog(mainWindow,{title:'选择便携项目（将创建独立副本）',properties:['openFile'],filters:[{name:'咔咔便携项目',extensions:['kaka-project']}]});current();if(chosen.canceled||chosen.filePaths?.length!==1)return{ok:false,canceled:true};const selected=chosen.filePaths[0];if(!selected.toLowerCase().endsWith('.kaka-project'))throw Error('请选择 .kaka-project 文件。');const fd=fs.openSync(selected,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;try{const st=fs.fstatSync(fd);if(!st.isFile()||st.size>projectTransfer.MAX_ARCHIVE)throw Error('项目文件不合法或过大。');bytes=fs.readFileSync(fd);}finally{fs.closeSync(fd);}const bundle=projectTransfer.readPortable(bytes);await transferVerified(expectedEpoch);current();return{ok:true,project:projectTransfer.installProject(projectPath(projectsRoot,{mustExist:true}),{title:bundle.title.slice(0,30)+'（导入）',files:bundle.files})};
  }));
  // ---- projects ----
  ipcMain.handle('projects:list', () => {
    requireProject('work.read');
    const blocked=new Set(chatIdle()?recoverAccountLocalRecords(activeAccount).blocked.map(x=>x.projectId):[]);
    const list = [];
    try {
      for (const entry of fs.readdirSync(projectPath(projectsRoot,{mustExist:true}), { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.name)||blocked.has(entry.name)) continue;
        try{const meta=readMeta(entry.name);if(meta)list.push({...meta,files:listProjectFiles(entry.name).map(f=>f.path)});}catch{/* 跳过不安全的项目路径 */}
      }
    } catch { /* empty */ }
    return list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  });
  ipcMain.handle('projects:create', async (_e, { title, meetingId,expectedEpoch } = {}) => {
    requireExpectedEpoch(expectedEpoch);
    requireProject('work.manage');rejectCheckpointWriter();
    const epoch=sessionEpoch;
    // 普通新会话永远不猜测当前课堂；仅显式 meetingId 才查服务器并固定课堂来源。
    let classroom=null;
    if(meetingId!==undefined){
      const context=await currentClassroom(epoch);
      classroom=classroomFromContext(context,meetingId,session.org.id);
    }
    ensureSameSession(epoch,'work.manage');rejectCheckpointWriter();
    const clean = String(title || '').trim().slice(0, 40) || classroom?.title.slice(0,40) || '我的新创意';
    const id = `p-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const ts = nowIso();
    const meta = { id, title: clean, createdAt: ts, updatedAt: ts, cloudWorkId: null, cloudRevision: 0, cloudStatus: 'local', ...(classroom?{classroom}:{}) };
    const dir = projectDir(id); fs.mkdirSync(dir, { recursive: true });
    writeMeta(id, meta);
    atomicWrite(projectPath(path.join(dir,'chats.json')),'[]');
    return { meta, messages: [], files: [],fileGeneration:generationFor(id) };
  });
  ipcMain.handle('projects:get', (_e, { id,expectedEpoch } = {}) => {
    requireExpectedEpoch(expectedEpoch);
    requireProject('work.read');
    const meta = readMeta(id);
    if (!meta) throw new Error('项目不存在或已被删除');
    return { meta, messages: readChats(id), files: listProjectFiles(safeProjectId(id)),fileGeneration:generationFor(id) };
  });
  ipcMain.handle('projects:rename', (_e, { id, title,expectedEpoch,expectedGeneration } = {}) => {
    projectWriter(id,expectedEpoch,expectedGeneration);
    const meta = readMeta(id); if (!meta) throw new Error('项目不存在');
    const clean = String(title || '').trim().slice(0, 40) || meta.title;
    meta.title = clean; meta.updatedAt = nowIso(); writeMeta(id, meta);
    return meta;
  });
  ipcMain.handle('projects:delete', async (_e, { id,expectedEpoch,expectedGeneration } = {}) => {
    projectWriter(id,expectedEpoch,expectedGeneration);
    const epoch=sessionEpoch;
    safeProjectId(id);requireExistingProject(id);
    const pending=registerPendingWrite(id);try{
    stopProjectRunsForProject(id);
    const runtime=hermesRuntime;
    if (runtime) {
      if (runtime.active && runtime.active.projectId === id) await runtime.interrupt();
      ensureSameSession(epoch,'work.manage');
      if(hermesRuntime===runtime)runtime.forgetProject(id);
    }
    ensureSameSession(epoch,'work.manage');projectWriter(id,epoch,expectedGeneration);
    moveProjectToTrash(id);projectGenerations.delete(id);
    return { ok: true };
    }finally{pendingProjectWrites.delete(pending);}
  });
  ipcMain.handle('projects:files', (_e, { id } = {}) => {requireProject('work.read');requireExistingProject(id);return listProjectFiles(safeProjectId(id));});
  ipcMain.handle('projects:delete-file', (_e, { id, path: rel,expectedEpoch,expectedGeneration } = {}) => {
    projectWriter(id,expectedEpoch,expectedGeneration);
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在或已被删除');
    const r = safeRel(rel);
    if (!listProjectFiles(rid).some((f) => f.path === r)) throw new Error('工作区里没有这个文件，可能已经被删除');
    if ([...projectRuns.values()].some((rec) => rec.projectId === rid)) throw new Error('当前有程序正在运行，请先停止再删除文件');
    const result = moveProjectFileToTrash(rid, r);
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return { ...result, updatedAt: meta.updatedAt };
  });
  ipcMain.handle('projects:activate',(_e,envelope)=>activateRunProject(envelope));
  ipcMain.handle('projects:run-file',(_e,envelope={})=>{
    let dirs=null,storage=null,rec=null;
    try{
      if(!envelope||Object.keys(envelope).some(k=>!['id','path','runId','expectedEpoch','expectedGeneration','expectedSourceHash','mode','confirmedNative'].includes(k)))return runFailure('运行请求包含未知字段。','run_invalid');
      const {id,path:rel,runId,expectedEpoch,expectedGeneration,expectedSourceHash,mode='education',confirmedNative}=envelope;
      runIdentity(expectedEpoch,expectedGeneration,id);
      if(!sameRunProject(id,expectedEpoch,expectedGeneration)||activationPending)return runFailure('请先打开当前作品，再运行当前文件。','activation_changed');
      if(!['education','native'].includes(mode)||mode==='education'&&confirmedNative===true)return runFailure('不支持该 Python 运行选择。','run_invalid');
      const rid=projectWriter(id,expectedEpoch,expectedGeneration),meta=requireExistingProject(rid),r=safeRel(rel);
      if(mode==='native'&&!completePythonAllowed(process.platform))return runFailure('Windows x64 暂不提供本机完整 Python：子进程树安全退出尚未经实机验证；可使用默认教学 Python。','native_platform_unavailable');
      if(mode==='native'&&(confirmedNative!==true||!nativeRunAllowed(meta)))return runFailure('本机完整 Python 仅限正常登录且明确确认的教师或机构管理员本人非课堂作品。','forbidden');
      if(!/\.py$/i.test(r))return runFailure('仅支持运行当前作品内的 Python（.py）文件。','source_invalid');
      if(typeof runId!=='string'||!/^[A-Za-z0-9_-]{12,100}$/.test(runId)||usedRunIds.has(runId)||usedRunIds.size>=4096)return runFailure('运行标识无效、已使用或已达到本次登录的运行标识上限。','run_invalid');
      if(typeof expectedSourceHash!=='string'||!/^[a-f0-9]{64}$/.test(expectedSourceHash))return runFailure('请先读取并核对当前源码版本。','source_changed');
      requireCheckpointIdle();
      const root=projectDir(rid),abs=resolveIn(root,r),limit=mode==='education'?EDUCATION_LIMITS:NATIVE_LIMITS;
      const safeFile=projectPath(abs,{mustExist:true}),source=readBoundedSource(safeFile,limit.sourceLimitBytes);
      projectPath(safeFile,{mustExist:true});
      if(source.hash!==expectedSourceHash)return runFailure('源码文件已发生变化，请重新查看并确认运行。','source_changed');
      // Developer and packaged installation are the only trusted interpreter
      // sources. The education runner comes from the application bundle,
      // not from a project file or renderer-supplied command.
      const py=pythonForProjectRun(mode);
      let runner;
      if(mode==='education')try{runner=fs.readFileSync(path.join(__dirname,'education-python.py'),'utf8');}catch{return runFailure('内置教学 Python 解释器不可用，不会退回完整 Python。','runner_unavailable');}
      const launch=buildPythonLaunch({mode,source:source.bytes,runner,filename:safeFile});
      storage=activeAccount;dirs=privateRunDirectory(storage);
      const cwd=mode==='education'?dirs.cwd:projectPath(root,{mustExist:true});
      const env=minimalPythonEnv({mode,home:dirs.home,tmp:dirs.tmp,sitePaths:py.sitePaths,platform:process.platform,systemRoot:process.env.SystemRoot});
      const group=process.platform!=='win32';
      // The only user bytes are pinned source in stdin, never an educational
      // process command-line argument, env value, cwd, or executable path.
      const child=spawn(py.cmd,launch.args,{cwd,env,stdio:['pipe','pipe','pipe'],detached:group,windowsHide:true});
      rec={runId,projectId:rid,path:r,epoch:sessionEpoch,generation:expectedGeneration,mode,sourceHash:source.hash,child,storage,dirs,final:false};
      const controller=new ManagedPythonRun({child,group,limits:launch.limits,onEvent:e=>emitProjectRun(rec,e),onFinish:e=>finishProjectRun(rec,e)});
      rec.controller=controller;projectRuns.set(runId,rec);usedRunIds.set(runId,{projectId:rid,epoch:expectedEpoch,generation:expectedGeneration});
      emitProjectRun(rec,{type:'started',startedAt:controller.startedAt,timeoutMs:limit.timeoutMs,outputLimitBytes:limit.outputLimitBytes});
      controller.start(launch.frame);
      return {ok:true,runId,projectId:rid,path:r,mode,sourceHash:source.hash,timeoutMs:limit.timeoutMs,outputLimitBytes:limit.outputLimitBytes};
    }catch(e){if(dirs&&!rec)cleanupRunDirectory(storage,dirs);return runFailure(e.message||'无法启动当前 Python 运行。',e.code||'run_unavailable');}
  });
  ipcMain.handle('projects:run-input',async(_e,envelope={})=>{
    try{
      if(!envelope||Object.keys(envelope).some(k=>!['runId','projectId','expectedEpoch','expectedGeneration','text'].includes(k)))return runFailure('运行输入包含未知字段。','run_invalid');
      const rec=matchingRun(envelope,true);
      if(!rec?.controller||rec.final)return runFailure('程序已结束，不能再输入。','run_not_accepting_input');
      const result=await rec.controller.writeInput(envelope.text);
      if(!runContextValid(rec)||rec.controller.stopping)return runFailure('作品或登录会话已变化。','activation_changed');
      if(result.ok)emitProjectRun(rec,{type:'input',text:envelope.text+'\n'});
      return result;
    }catch(e){return runFailure(e.message||'无法向此程序发送输入。',e.code||'forbidden');}
  });
  ipcMain.handle('projects:stop-run',async(_e,envelope={})=>{
    try{
      if(!envelope||Object.keys(envelope).some(k=>!['runId','projectId','expectedEpoch','expectedGeneration'].includes(k)))return runFailure('停止请求包含未知字段。','run_invalid');
      const rec=matchingRun(envelope,false);
      if(!rec)return {ok:true,alreadyExited:true};
      const result=await stopProjectRun(rec,'stopped');
      if(!runContextValid(rec,{active:false}))return runFailure('作品或登录会话已变化。','activation_changed');
      return result;
    }catch(e){return runFailure(e.message||'无法停止此程序。',e.code||'forbidden');}
  });
  ipcMain.handle('projects:read',(_e,{id,path:rel,expectedEpoch,expectedGeneration}={})=>{
    requireExpectedEpoch(expectedEpoch);requireProject('work.read');
    const rid=safeProjectId(id);requireExistingProject(rid);const r=safeRel(rel),abs=resolveIn(projectDir(rid),r);
    if(expectedGeneration!==undefined)requireFileGeneration(rid,expectedGeneration);
    const source=readBoundedSource(projectPath(abs,{mustExist:true}),2*1024*1024);projectPath(abs,{mustExist:true});
    let content;
    if(/\.py$/i.test(r)){try{content=new TextDecoder('utf-8',{fatal:true}).decode(source.bytes);}catch{throw new Error('Python 编辑器仅支持 UTF-8 文本源码。');}}
    else content=source.bytes.toString('utf8');
    return {path:r,content,size:source.size,sourceHash:source.hash};
  });
  ipcMain.handle('projects:write', (_e, { id, path: rel,content,expectedEpoch,expectedGeneration } = {}) => {
    projectWriter(id,expectedEpoch,expectedGeneration);
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    const r = safeRel(rel); if (Buffer.byteLength(String(content ?? ''), 'utf8') > 2 * 1024 * 1024) throw new Error('文件太大啦（最多 2MB）');
    const abs = resolveIn(projectDir(rid), r);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    atomicWrite(abs, String(content ?? ''));
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return { ok: true, path: r, savedAt: meta.updatedAt };
  });
  ipcMain.handle('projects:save-media', async (_e, { id, kind,url,expectedEpoch,expectedGeneration } = {}) => {
    if(isStudent())throw studentMediaReview.err('学生云端生成的媒体必须审核通过后，通过受控保存入口获取确切原件。','media_review_ipc_required',403);
    projectWriter(id,expectedEpoch,expectedGeneration);requireProject('ai.use');
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    if (!['image', 'audio', 'video'].includes(kind)) throw new Error('不支持的媒体类型');
    if (typeof url !== 'string' || url.length > 750 * 1024 * 1024) throw new Error('生成媒体数据过大，未保存');
    const epoch=sessionEpoch,pending=registerPendingWrite(rid);try{
    const asset = url.startsWith('data:') ? decodeMediaDataUrl(kind, url) : await downloadMediaUrl(kind, url);
    ensureSameSession(epoch,'work.manage','ai.use');projectWriter(id,epoch,expectedGeneration);
    const currentMeta=requireExistingProject(rid);
    const root=projectDir(rid);projectPath(path.join(root,'assets'));
    const saved=saveMediaAsset(root,kind,asset);
    currentMeta.updatedAt=nowIso();writeMeta(rid,currentMeta);
    return {ok:true,...saved,updatedAt:currentMeta.updatedAt};
    }finally{pendingProjectWrites.delete(pending);}
  });
  ipcMain.handle('projects:mkdir', (_e, { id, path: rel,expectedEpoch,expectedGeneration } = {}) => {
    projectWriter(id,expectedEpoch,expectedGeneration);
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    const r = safeRel(rel); const abs = resolveIn(projectDir(rid), r);
    fs.mkdirSync(abs, { recursive: true });
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return { ok: true, path: r };
  });
  ipcMain.handle('projects:saveMessages', (_e, {id,messages,expectedEpoch,expectedGeneration} = {}) => {
    requireProject('work.manage','work.read');runIdentity(expectedEpoch,expectedGeneration,id);
    const rid=projectWriter(id,expectedEpoch,expectedGeneration),meta=requireExistingProject(rid);
    if(!Array.isArray(messages)||messages.length>CHAT_ARCHIVE_LIMITS.messageCount)throw chatFailureError('会话消息数量超过安全上限；尚未保存，不会自动截断。','chat_archive_limit',400);
    const allowed=['role','content','at','modelLabel','error','interrupted','suggested'];
    const clean=messages.map(m=>{
      if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(k=>!allowed.includes(k))||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||typeof m.at!=='string')
        throw chatFailureError('会话消息格式不合法；尚未保存。','chat_archive_invalid',400);
      return {role:m.role,content:m.content,at:m.at};
    });
    const encoded=encodeCurrentMessages(clean),current=readCurrentChat(activeAccount,rid);
    if(JSON.stringify(clean)===JSON.stringify(current.messages))return {ok:true,currentHash:current.currentHash,messageCount:current.messageCount,updatedAt:meta.updatedAt};
    // Reject corrupt/preparing history instead of treating it as empty.
    atomicWrite(projectPath(path.join(projectDir(rid),'chats.json')),encoded);
    const persisted=currentChatState(activeAccount,rid),expectedHash=crypto.createHash('sha256').update(encoded).digest('hex');
    if(persisted.currentHash!==expectedHash||persisted.messageCount!==clean.length)throw chatFailureError('聊天落盘后校验失败，请重新查看本机记录。','chat_archive_conflict');
    meta.updatedAt=nowIso();writeMeta(rid,meta);
    return {ok:true,currentHash:persisted.currentHash,messageCount:persisted.messageCount,updatedAt:meta.updatedAt};
  });
  ipcMain.handle('projects:setCloud', (_e, { id, cloudWorkId, cloudRevision, cloudPublishedRevision, cloudStatus,expectedEpoch,expectedGeneration } = {}) => {
    projectWriter(id,expectedEpoch,expectedGeneration,{allowSync:true});
    const rid = safeProjectId(id); const meta = readMeta(rid); if (!meta) throw new Error('项目不存在');
    if (cloudWorkId === null || typeof cloudWorkId === 'number') meta.cloudWorkId = cloudWorkId;
    if (typeof cloudRevision === 'number') meta.cloudRevision = cloudRevision;
    if (cloudPublishedRevision === null || typeof cloudPublishedRevision === 'number') meta.cloudPublishedRevision = cloudPublishedRevision;
    if (typeof cloudStatus === 'string' && ['local', 'synced', 'published', 'taken_down', 'unknown_error'].includes(cloudStatus)) meta.cloudStatus = cloudStatus;
    meta.updatedAt = nowIso(); writeMeta(rid, meta);
    return meta;
  });
  ipcMain.handle('projects:read-snapshot', (_e, { id,expectedEpoch,expectedGeneration,lockId } = {}) => {
    projectWriter(id,expectedEpoch,expectedGeneration,{allowSync:true});requireProject('work.read');
    const lease=syncLeases.has(id)||lockId!==undefined?checkedSyncLease(id,expectedEpoch,lockId,'sync'):null;
    // No truncation or implicit UTF-8 conversion of media. Exact bytes, with
    // UTF-8 used only where it round-trips and does not inflate the transport.
    const rid=safeProjectId(id);requireExistingProject(rid);const root=projectDir(rid);
    const files=projectTransfer.collectProject(root,{allowEmpty:true}).map(f=>{const b=Buffer.from(f.content,'base64'),text=b.toString('utf8');return Buffer.from(text,'utf8').equals(b)&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)&&Buffer.byteLength(JSON.stringify(text),'utf8')<=f.content.length+2?{...f,content:text,encoding:'utf8'}:f;});
    if(lease){if(lease.inflight||lease.workId)throw checkpointError('同步过程中不能重新读取快照。','project_sync_busy');lease.snapshotHash=syncSnapshotHash(files);}
    return files;
  });

  ipcMain.handle('projects:begin-sync',(_e,{id,expectedEpoch,expectedGeneration,operation='sync'}={})=>{
    try{
      if(!['sync','publish','unpublish'].includes(operation)||!Number.isSafeInteger(expectedEpoch)||expectedEpoch!==sessionEpoch)throw checkpointError('需要当前登录会话和明确云端操作。','sync_lock_required',400);
      requireCheckpointIdle();projectWriter(id,expectedEpoch,expectedGeneration);requireProject('work.read');requireExistingProject(id);
      const lease={id,epoch:expectedEpoch,generation:generationFor(id),operation,lockId:crypto.randomBytes(20).toString('hex'),inflight:false,ended:false,snapshotHash:null,workId:null};
      syncLeases.set(id,lease);return {ok:true,data:{lockId:lease.lockId}};
    }catch(e){return checkpointFailure(e);}
  });
  ipcMain.handle('projects:end-sync',(_e,{id,expectedEpoch,lockId}={})=>{
    const l=syncLeases.get(id);if(!l||l.epoch!==expectedEpoch||l.epoch!==sessionEpoch||l.lockId!==lockId)return {ok:false,error:{code:'sync_lock_required',message:'同步锁已失效。'}};
    endLease(l);return {ok:true};
  });
  for(const action of ['list','create','preview','restore'])ipcMain.handle('checkpoints:'+action,(_e,envelope)=>checkpointRequest(action,envelope));
  for(const action of ['current','list','read','startNew'])ipcMain.handle('chats:'+action,(_e,envelope)=>chatRequest(action,envelope));

  ipcMain.handle('media-review:request',(_e,envelope)=>mediaReviewRequest(envelope));
  ipcMain.handle('mic:begin',(event,e)=>micBegin(event,e));
  ipcMain.handle('mic:end',(event,e)=>micEnd(event,e));
  ipcMain.handle('reference:config',(_e,e)=>referenceConfig(e));
  ipcMain.handle('reference:generate',(_e,e)=>referenceGenerate(e));
  ipcMain.handle('reference:poll',(_e,e)=>referenceFollow('poll',e));
  ipcMain.handle('reference:save',(_e,e)=>referenceFollow('save',e));
  ipcMain.handle('reference:discard',(_e,e)=>referenceFollow('discard',e));
  ipcMain.handle('asr:config',(_e,envelope)=>asrConfig(envelope));
  ipcMain.handle('asr:transcribe',(_e,envelope)=>asrTranscribe(envelope));

  // ---- owner-only reviewed public sharing ----
  for(const operation of ['list','request','preview','issue','revoke'])ipcMain.handle('sharing:'+operation,(_e,envelope)=>sharingRequest(operation,envelope));

  // ---- official teaching tools and inert skill templates ----
  ipcMain.handle('teaching:catalog',async(_e,{projectId,expectedEpoch}={})=>{
    const operation={projectId,epoch:expectedEpoch};teachingReadOperations.add(operation);
    try{
      teachingProject(projectId,expectedEpoch);
      const catalog=await teachingCatalog(expectedEpoch);
      let data;
      try{const listed=await listOfficialMcp(expectedEpoch);data=intersectMcpTools(catalog,listed);}
      catch(e){ensureSameSession(expectedEpoch,'work.read',TEACHING_CAP);data={...catalog,tools:[],toolsError:e.message||'官方 MCP 列表无法读取。'};}
      teachingProject(projectId,expectedEpoch);
      return {ok:true,data};
    }catch(e){return teachingError(e);}
    finally{teachingReadOperations.delete(operation);}
  });
  ipcMain.handle('teaching:skill',async(_e,{projectId,expectedEpoch,key}={})=>{
    const operation={projectId,epoch:expectedEpoch};teachingReadOperations.add(operation);
    try{
      teachingProject(projectId,expectedEpoch);
      if(!TEACHING_SKILLS.has(key))throw Object.assign(new Error('只允许查看官方文本技能。'),{code:'skill_unavailable',status:404});
      const response=await cloudFetch('GET',TEACHING_ROOT+'/skills/'+key);
      teachingProject(projectId,expectedEpoch);
      if(!response.ok)throw Object.assign(new Error(response.error?.message||'技能当前不可用。'),{code:response.error?.code,status:response.status});
      return {ok:true,data:normalizeSkill(response.data,key)};
    }catch(e){return teachingError(e);}
    finally{teachingReadOperations.delete(operation);}
  });
  ipcMain.handle('teaching:call',async(_e,{projectId,expectedEpoch,name,args,confirmed}={})=>{
    if(teachingOperation)return {ok:false,code:'tool_busy',status:409,error:'正在读取上一项教学工具，请稍候。'};
    const op={epoch:expectedEpoch,projectId};teachingOperation=op;
    try{
      const meta=teachingProject(projectId,expectedEpoch),source=classroomSource(meta);
      const callArgs=prepareToolArguments(name,args,confirmed,source);
      if(source){
        // Read-only means quota and ai.use are not required. Membership and an
        // active classroom are still mandatory, and the server checks again
        // using the strictly injected meeting ID at dispatch.
        const ctx=await currentClassroom(expectedEpoch);
        ensureSameSession(expectedEpoch,'work.read',TEACHING_CAP,'meeting.read');
        checkClassroomContext(ctx,source,session.org.id,{needsQuota:false});
      }
      const catalog=await teachingCatalog(expectedEpoch);
      if(!catalog.tools.some(t=>t.key===name))throw Object.assign(new Error('此官方教学工具已停用或当前无权限，请刷新列表。'),{code:'tool_unavailable',status:403});
      const listed=intersectMcpTools(catalog,await listOfficialMcp(expectedEpoch));
      if(!listed.tools.some(t=>t.key===name))throw Object.assign(new Error('此官方教学工具已停用，请刷新列表。'),{code:'tool_unavailable',status:403});
      const latest=classroomSource(teachingProject(projectId,expectedEpoch));
      if(JSON.stringify([latest?.meetingId,latest?.classId,latest?.lessonId])!==JSON.stringify([source?.meetingId,source?.classId,source?.lessonId]))throw Object.assign(new Error('项目课堂来源变化，请重新选择。'),{code:'invalid_classroom',status:409});
      const result=await mcpRequest('tools/call',{name,arguments:callArgs},expectedEpoch);
      teachingProject(projectId,expectedEpoch);
      return {ok:true,data:normalizeToolResult(name,result,callArgs,source)};
    }catch(e){return teachingError(e);}
    finally{if(teachingOperation===op)teachingOperation=null;}
  });

  // ---- one-shot knowledge answer (never the Hermes file/tool session) ----
  ipcMain.handle('agent:send',async(_e,{projectId,expectedEpoch,expectedGeneration,requestId,instruction,refs,confirmed,confirmedModel}={})=>{
    if(!Number.isSafeInteger(expectedEpoch)||expectedEpoch!==sessionEpoch)return {ok:false,code:'session_changed',error:'登录会话已变更，请重新确认引用。'};
    if(!signedIn('knowledge.search')||!signedIn('ai.use')||!signedIn('work.manage'))return {ok:false,code:'forbidden',error:'当前账号未开通知识引用或 AI 创作权限。'};
    if(typeof projectId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(projectId)||typeof requestId!=='string'||!/^[-A-Za-z0-9._:]{1,120}$/.test(requestId))return {ok:false,code:'project_required',error:'请在当前作品中明确选择引用。'};
    if(checkpointOperation||projectRuns.size||asrOperation||referenceOperation||micPermit.busy()||engineStartOperation||refreshingModels||modelSelectionOperation||hermesRuntime?.active)return {ok:false,code:'engine_busy',error:'请先完成正在进行的创作或模型切换。'};
    try{requireFileGeneration(projectId,expectedGeneration);}catch(e){return {ok:false,code:e.code,error:e.message};}
    const epoch=sessionEpoch,op={epoch,projectId,requestId,cancelled:false,kind:'knowledge'};engineStartOperation=op;
    const current=()=>engineStartOperation===op&&!op.cancelled&&epoch===sessionEpoch&&signedIn('knowledge.search')&&signedIn('ai.use')&&signedIn('work.manage');
    const stopped=()=>({ok:false,code:epoch===sessionEpoch?'cancelled':'session_changed',error:'引用问答已停止；已发送的请求无法保证撤回。'});
    const fail=(r)=>({ok:false,code:r.error?.code||'knowledge_request_failed',error:r.error?.message||'引用问答未能完成，请稍后核对。',status:r.status,engineStatus:currentEngineStatus()});
    try{
      const input=validateKnowledgeSend({instruction,refs,confirmed,confirmedModel});
      await requireStudentScopes(epoch,'external_ai');
      if(!current())return stopped();
      requireProject('work.manage','ai.use','knowledge.search');
      const source=classroomSource(requireExistingProject(projectId));
      // Explicitly confirm the actual selected real provider/slot and binding;
      // the local demo never pretends to provide a real knowledge answer.
      await refreshCloudModelCatalog();
      if(!current())return stopped();
      const cfg=effectiveModelConfig(),binding=(cloudModelCatalog.knowledge_models||[]).find(m=>m.id===cfg.id);
      if(cfg.packageError)return {ok:false,code:cfg.packageError,status:403,error:cfg.error,engineStatus:currentEngineStatus()};
      if(cfg.unavailable||!isRealProviderMode(cfg.mode)||!binding||cloudModelCatalog.error||cloudModelCatalog.source!=='cloud'||cfg.provider!==binding.provider||cfg.upstreamModel!==binding.upstream_model)
        return {ok:false,code:'knowledge_model_required',error:'当前模型不能进行真实引用问答，请主动选择已配置的聊天或编程模型。',engineStatus:currentEngineStatus()};
      if(!samePin(input.pin,binding))return {ok:false,code:'knowledge_model_changed',error:'模型绑定已变化，请重新选择引用并确认服务商。',engineStatus:currentEngineStatus()};
      if(source)await validateProjectClassroom(source,epoch,{needsQuota:true});
      if(!current())return stopped();
      const resolved=await cloudFetch('POST',KNOWLEDGE_ROOT+'/resolve',{references:input.refs});
      if(!current())return stopped();
      if(!resolved.ok)return fail(resolved);
      assertResolvedReferences(resolved.data,input.refs);
      ensureSameSession(epoch,'work.manage','ai.use','knowledge.search');
      const actual=classroomSource(requireExistingProject(projectId));
      if(JSON.stringify([actual?.meetingId,actual?.classId,actual?.lessonId])!==JSON.stringify([source?.meetingId,source?.classId,source?.lessonId]))return {ok:false,code:'invalid_classroom',error:'项目课堂来源已变化，请重新确认。'};
      if(!current())return stopped();
      // Server answer independently re-resolves the exact references and pins
      // the selected binding at dispatch. It constructs bounded untrusted
      // JSON context plus the user question and provides no tool/history input.
      // Desktop sends only the refs and question, never renderer-supplied prose
      // masquerading as knowledge nor any Hermes session history.
      const payload={question:input.question,references:input.refs,confirmed:true,model:binding.id,expected_provider:binding.provider,expected_upstream_model:binding.upstream_model,expected_binding_version:binding.binding_version,...(source?{meeting_id:source.meetingId}:{})};
      const reply=await cloudFetch('POST',knowledgeAnswerPath(source?.meetingId??null),payload,120000);
      if(!current())return stopped();
      ensureSameSession(epoch,'ai.use','work.manage','knowledge.search');requireExistingProject(projectId);
      if(!reply.ok){
        if(reply.error?.code==='knowledge_model_changed'){await refreshCloudModelCatalog();if(!current())return stopped();}
        return fail(reply);
      }
      return {ok:true,data:assertKnowledgeAnswer(reply.data,input.refs,binding)};
    }catch(e){return current()?{ok:false,code:e.code||'knowledge_request_failed',error:e.message||'引用问答未完成。',status:e.status||409,engineStatus:currentEngineStatus()}:stopped();}
    finally{if(engineStartOperation===op)engineStartOperation=null;}
  });

  // ---- engine ----
  ipcMain.handle('engine:status', () => currentEngineStatus());
  ipcMain.handle('engine:start', async (_e, { projectId,instruction,requestId,expectedEpoch,expectedGeneration } = {}) => {
    if(expectedEpoch!=null&&expectedEpoch!==sessionEpoch)return {ok:false,code:'session_changed',error:'登录会话已变更，已停止操作。'};
    if(!signedIn('ai.use')||!signedIn('work.manage'))return aiDenied();
    if(checkpointOperation||projectRuns.size||asrOperation||referenceOperation||micPermit.busy()||engineStartOperation||refreshingModels||modelSelectionOperation||hermesRuntime?.active)return {ok:false,code:'engine_busy',error:'阿飞正在处理上一个创作任务，请稍等。'};
    try{projectWriter(projectId,expectedEpoch,expectedGeneration);}catch(e){return {ok:false,code:e.code||'project_unavailable',error:e.message};}
    if(requestId!==undefined&&(typeof requestId!=='string'||!/^[-A-Za-z0-9._:]{1,120}$/.test(requestId)))return {ok:false,code:'request_invalid',error:'创作请求标识不合法。'};
    const op={epoch:sessionEpoch,projectId,generation:generationFor(projectId),requestId:requestId||'request-native-'+crypto.randomBytes(16).toString('hex'),cancelled:false,pipeline:null,terminal:false};
    engineStartOperation=op;
    const current=()=>engineStartOperation===op&&!op.cancelled&&op.epoch===sessionEpoch&&generationFor(projectId)===op.generation&&signedIn('ai.use')&&signedIn('work.manage');
    const stopped=()=>({ok:false,code:op.epoch===sessionEpoch?'cancelled':'session_changed',error:'本次创作已停止，请在当前作品中重新发送。'});
    try {
      const rid=safeProjectId(projectId),meta=requireExistingProject(rid),source=classroomSource(meta);
      const desired=source?.meetingId??null;
      if(selectedModelId()!==LOCAL_MODEL_OPTION.id){
        if(isStudent()){await requireStudentScopes(op.epoch,'external_ai');if(!current())return stopped();}
        await refreshCloudModelCatalog();
        if(!current())return stopped();
      }
      const config=effectiveModelConfig();
      if(config.unavailable){
        if(runtimeSignature(config)!==appliedModelSignature)await restartRuntimePipeline({start:false});
        if(!current())return stopped();
        return {ok:false,code:config.packageError||'model_unavailable',error:config.error,status:currentEngineStatus()};
      }
      const real=isRealProviderMode(config.mode);
      if(source)await validateProjectClassroom(source,op.epoch,{needsQuota:real});
      if(!current())return stopped();
      const changed=runtimeMeetingId!==desired;runtimeMeetingId=desired;
      // 模型的 URL 在启动时写入配置，因此课堂切换必须结束旧网关；
      // 每个真实模型工具续轮自然走同一条严格服务端课堂路径。
      if(deferredRuntime){
        const drained=await restartRuntimePipeline({start:false});
        if(!current())return stopped();
        if(!drained.ok)return {ok:false,code:'runtime_exit_unconfirmed',error:drained.error};
        deferredRuntime=false;await initRuntimePipeline();
        if(!current())return stopped();
        if(source)await validateProjectClassroom(source,op.epoch,{needsQuota:real});
        if(!current())return stopped();
      }else if(real&&(changed||runtimeSignature(effectiveModelConfig())!==appliedModelSignature)){
        const r=await restartRuntimePipeline();
        if(!r.ok||!current())return stopped();
        if(pipelinePromise)await pipelinePromise;
        if(!current())return stopped();
        if(source)await validateProjectClassroom(source,op.epoch,{needsQuota:true});
        if(!current())return stopped();
      }
      if (!hermesRuntime) {
        const s=currentEngineStatus();
        return {ok:false,code:'runtime_not_ready',error:s.error||'本机 Hermes 运行环境还在准备中，请稍候再试。'};
      }
      const runtime=hermesRuntime,epoch=sessionEpoch;
      // 不接受启动中途的模型替换或错误的旧网关配置。
      if(real&&isStudent()&&(!studentRealSelected||!protection.studentScopeGranted(studentProtection,'external_ai')))throw protection.consentError();
      if(runtimeSignature(effectiveModelConfig())!==appliedModelSignature)return {ok:false,code:'runtime_not_ready',error:'课堂网关尚未就绪，请稍候重试。'};
      const workdir=assertCleanTree(activeAccount,projectDir(rid));
      op.pipeline=pipelineGeneration;
      const context={projectId:rid,epoch:op.epoch,generation:op.generation,requestId:op.requestId};
      const result=await runtime.submit({...context,projectPath:workdir,title:meta.title,text:instruction,shouldContinue:()=>current()&&runtime===hermesRuntime&&(!real||!isStudent()||(studentRealSelected&&protection.studentScopeGranted(studentProtection,'external_ai')))});
      if(!current()||epoch!==sessionEpoch||runtime!==hermesRuntime){
        if(result?.taskId)runtime.interrupt(result.taskId).catch(()=>{});
        return stopped();
      }
      if(result?.ok&&typeof result.taskId==='string'&&!op.terminal&&!engineTaskBindings.has(result.taskId))
        engineTaskBindings.set(result.taskId,{...context,pipeline:op.pipeline});
      return result?.ok?{...result,...context}:result;
    } catch(e) {return current()?{ok:false,code:e.code||'engine_error',error:e.message,status:e.status}:stopped();}
    finally{if(engineStartOperation===op)engineStartOperation=null;}
  });
  ipcMain.handle('engine:cancel', async (_e,{taskId,requestId,expectedEpoch,projectId,expectedGeneration}={})=>{
    if(expectedEpoch!=null&&expectedEpoch!==sessionEpoch)return {ok:true,ignored:true};
    if(!signedIn('ai.use')||!signedIn('work.manage'))return aiDenied();
    const op=engineStartOperation;
    if(op&&op.epoch===sessionEpoch&&op.requestId&&requestId===op.requestId&&(projectId===undefined||projectId===op.projectId)&&(expectedGeneration===undefined||expectedGeneration===op.generation)){
      op.cancelled=true;
      const active=hermesRuntime?.active;
      if(active&&active.projectId===op.projectId&&(!taskId||taskId===active.taskId))return hermesRuntime.interrupt(active.taskId);
      return {ok:true};
    }
    if(!taskId||!hermesRuntime?.active||hermesRuntime.active.taskId!==taskId)return {ok:true,ignored:true};
    const bound=engineTaskBindings.get(taskId),active=hermesRuntime.active;
    if(projectId!==undefined&&projectId!==active.projectId||expectedGeneration!==undefined&&expectedGeneration!==(bound?.generation??active.context?.generation)||requestId!==undefined&&requestId!==(bound?.requestId??active.context?.requestId))return {ok:true,ignored:true};
    return hermesRuntime.interrupt(taskId);
  });
  ipcMain.handle('engine:restart', async () => {
    if(checkpointOperation||projectRuns.size)return {ok:false,code:'run_busy',error:'检查点恢复或 Python 运行正在进行，请稍候。'};
    if(engineStartOperation||modelSelectionOperation||refreshingModels||hermesRuntime?.active)return {ok:false,code:'engine_busy',error:'请先停止正在进行的创作或模型切换。'};
    const epoch=sessionEpoch,selection={epoch};modelSelectionOperation=selection;
    try {
      await refreshCloudModelCatalog();
      if(epoch!==sessionEpoch)return changedSession();
      if(engineStartOperation||hermesRuntime?.active)return {ok:false,code:'engine_busy',error:'请先停止正在进行的创作。'};
      // 恢复网关不启动创作。即使之前的严格课堂路由已经结束，也可以恢复个人空闲网关。
      runtimeMeetingId=null;return await restartRuntimePipeline();
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
    finally{if(modelSelectionOperation===selection)modelSelectionOperation=null;}
  });
  ipcMain.handle('engine:set-model', async (_e, { modelId } = {}) => {
    if(checkpointOperation||projectRuns.size)return {ok:false,code:'run_busy',error:'检查点恢复或 Python 运行正在进行，请稍候。'};
    if(!signedIn('ai.use'))return aiDenied();
    const epoch=sessionEpoch;
    if(modelSelectionOperation||refreshingModels)return {ok:false,code:'models_busy',error:'正在更新模型，请稍候。'};
    const selection={epoch};modelSelectionOperation=selection;
    try {
      if (typeof modelId !== 'string' || !MODEL_ID_RE.test(modelId)) return { ok: false, code: 'invalid_model', error: '模型标识不正确。' };
      if (engineStartOperation||hermesRuntime?.active) return { ok: false, code: 'engine_busy', error: '阿飞正在创作作品，请等它完成或先停止，再切换模型。' };
      await refreshCloudModelCatalog();
      if(epoch!==sessionEpoch)return changedSession();
      if(!signedIn('ai.use'))return aiDenied();
      if(engineStartOperation||hermesRuntime?.active)return {ok:false,code:'engine_busy',error:'请先停止正在进行的创作。'};
      const student=isStudent();
      if(student&&modelId!==LOCAL_MODEL_OPTION.id){await requireStudentScopes(epoch,'external_ai');if(epoch!==sessionEpoch)return changedSession();}
      if(modelId!==LOCAL_MODEL_OPTION.id){
        const blocked=packageModelProblem(cloudModelCatalog.package_entitlement,modelId);
        if(blocked)return {ok:false,code:blocked.code,error:blocked.message,status:currentEngineStatus()};
      }
      const option=modelId===LOCAL_MODEL_OPTION.id?LOCAL_MODEL_OPTION:cloudModelCatalog.models.find(m=>m.id===modelId);
      if (!option||modelId===CODE_MODEL_ID&&cloudModelCatalog.error) {
        if(preferredModelId===CODE_MODEL_ID&&effectiveModelConfig().unavailable&&runtimeSignature(effectiveModelConfig())!==appliedModelSignature)await restartRuntimePipeline();
        if(epoch!==sessionEpoch)return changedSession();
        return {ok:false,code:'model_unavailable',error:'这个模型当前不可用，请刷新模型列表或检查管理后台配置。',status:currentEngineStatus()};
      }
      const previous=preferredModelId,previousRequired=namedSelectionRequired,previousStudentSelected=studentRealSelected,previousPackageRequired=packageSelectionRequired;
      if(student)studentRealSelected=!option.demo;
      runtimeMeetingId=null;
      preferredModelId=modelId;namedSelectionRequired=false;packageSelectionRequired=null;
      savePreferredModel(modelId);
      try { await applyModelRouting({ forceRestart: true }); }
      catch (e) { if(epoch!==sessionEpoch)return changedSession(); preferredModelId=previous;namedSelectionRequired=previousRequired;packageSelectionRequired=previousPackageRequired;studentRealSelected=previousStudentSelected&&protection.studentScopeGranted(studentProtection,'external_ai');savePreferredModel(previous); return { ok: false, error: String(e?.message || e) }; }
      if(epoch!==sessionEpoch)return changedSession();
      const cfg = effectiveModelConfig();
      if(cfg.unavailable)return {ok:false,code:'model_unavailable',error:cfg.error,status:currentEngineStatus()};
      return { ok: true, model: cfg.id, mode: cfg.mode, modelLabel: realModelLabel(cfg) };
    } catch (e) { return { ok: false, code:e.code,status:e.status,error: String(e?.message || e) }; }
    finally{if(modelSelectionOperation===selection)modelSelectionOperation=null;}
  });
  ipcMain.handle('engine:set-reasoning', async (_e, { thinking, effort } = {}) => {
    if(checkpointOperation||projectRuns.size)return {ok:false,code:'run_busy',error:'检查点恢复或 Python 运行正在进行，请稍候。'};
    if(!signedIn('ai.use'))return aiDenied();
    const epoch=sessionEpoch;
    if(modelSelectionOperation||refreshingModels)return {ok:false,code:'models_busy',error:'正在更新模型，请稍候。'};
    const selection={epoch};modelSelectionOperation=selection;
    try {
      if (typeof thinking !== 'boolean') return { ok: false, code: 'invalid_reasoning', error: '思考开关参数不正确。' };
      const selectedEffort = typeof effort === 'string' ? effort.trim().toLowerCase() : '';
      if (!REASONING_EFFORTS.includes(selectedEffort)) return { ok: false, code: 'invalid_reasoning', error: '推理强度不可用，请选择 最小、低、中、高 或 最高。' };
      if (engineStartOperation||hermesRuntime?.active) return { ok: false, code: 'engine_busy', error: '阿飞正在创作作品，请等它完成或先停止，再修改思考设置。' };
      await refreshCloudModelCatalog();
      if(epoch!==sessionEpoch)return changedSession();
      if(!signedIn('ai.use'))return aiDenied();
      if(engineStartOperation||hermesRuntime?.active)return {ok:false,code:'engine_busy',error:'请先停止正在进行的创作。'};
      const current = effectiveModelConfig();
      if(current.unavailable){
        if(runtimeSignature(current)!==appliedModelSignature)await restartRuntimePipeline();
        if(epoch!==sessionEpoch)return changedSession();
        return {ok:false,code:'model_unavailable',error:current.error,status:currentEngineStatus()};
      }
      if (current.mode !== 'deepseek' || !current.supportsReasoning) return { ok: false, code: 'reasoning_unavailable', error: '当前模型不支持思考设置。' };
      const upstream = current.upstreamModel;
      const previousMap = reasoningPreferences;
      const next = normalizeReasoningPreference({ thinking, effort: selectedEffort });
      if (current.reasoning?.thinking === next.thinking && current.reasoning?.effort === next.effort) {
        return { ok: true, reasoning: next, supportsReasoning: true, restarted: false };
      }
      runtimeMeetingId=null;
      reasoningPreferences = { ...reasoningPreferences, [upstream]: next };
      saveReasoningPreferences();
      try { await applyModelRouting({ forceRestart: true }); }
      catch (e) {
        if(epoch!==sessionEpoch)return changedSession();
        reasoningPreferences = previousMap;
        saveReasoningPreferences();
        return { ok: false, error: String(e?.message || e) };
      }
      if(epoch!==sessionEpoch)return changedSession();
      const cfg=effectiveModelConfig();
      if(cfg.unavailable)return {ok:false,code:'model_unavailable',error:cfg.error,status:currentEngineStatus()};
      return { ok: true, reasoning: activeReasoningPreference(upstream), supportsReasoning: true, restarted: true };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
    finally{if(modelSelectionOperation===selection)modelSelectionOperation=null;}
  });
  ipcMain.handle('engine:refresh-models', async () => {
    if(checkpointOperation||projectRuns.size)return {ok:false,code:'run_busy',error:'检查点恢复或 Python 运行正在进行，请稍候。'};
    if(!signedIn('ai.use'))return aiDenied();
    const epoch=sessionEpoch;
    try {
      if (engineStartOperation||hermesRuntime?.active) return { ok: false, code: 'engine_busy', error: '阿飞正在创作作品，请等它完成或先停止，再刷新模型。' };
      if (refreshingModels||modelSelectionOperation) return { ok: false, code: 'models_busy', error: '正在更新模型配置，请稍候。' };
      refreshingModels = true;
      await refreshCloudModelCatalog();
      if(epoch!==sessionEpoch)return changedSession();
      if(!signedIn('ai.use'))return aiDenied();
      if(engineStartOperation||hermesRuntime?.active)return {ok:false,code:'engine_busy',error:'请先停止正在进行的创作。'};
      runtimeMeetingId=null;
      const beforeSig = appliedModelSignature;
      const nextCfg = effectiveModelConfig();
      const nextSig = runtimeSignature(nextCfg);
      if (nextSig !== beforeSig) await restartRuntimePipeline();
      if(epoch!==sessionEpoch)return changedSession();
      return { ok: true, restarted: nextSig !== beforeSig, status: currentEngineStatus() };
    } catch (e) { return { ok: false, error: String(e?.message || '刷新模型失败，请稍后重试。') }; }
    finally { if(epoch===sessionEpoch)refreshingModels=false; }
  });
  ipcMain.handle('runtime:status', () => bootstrapRuntime ? bootstrapRuntime.status() : null);
}

// ---------------------------------------------------------------------------
// 自定义协议：只读地把项目目录中的静态文件喂给预览 iframe
// ---------------------------------------------------------------------------
function registerProjectProtocol() {
  protocol.handle('kaka', async (request) => {
    const epoch=sessionEpoch;
    const denied=()=>new Response('当前账号无权访问本机作品',{status:403,headers:{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'}});
    if(!signedIn('work.read')||!['GET','HEAD'].includes(request.method))return denied();
    try {
      const u = new URL(request.url);
      const id=safeProjectId(u.hostname);requireExistingProject(id);const fileGeneration=generationFor(id),sameFileGeneration=()=>generationFor(id)===fileGeneration&&!checkpointOperation;
      const rel=decodeURIComponent(u.pathname || '/index.html').replace(/^\//,'')||'index.html';
      const norm=safeRel(rel);
      const storage=activeAccount,root=projectDir(id),abs=resolveIn(root,norm);
      if (!fs.existsSync(abs)) return new Response('还没有这个文件，先和阿飞一起做一个吧。', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      const realRoot=await fsp.realpath(root);const realAbs=await fsp.realpath(abs);
      if(!realAbs.startsWith(realRoot+path.sep))return denied();
      const stat = await fsp.stat(realAbs);
      if(epoch!==sessionEpoch||storage!==activeAccount||!signedIn('work.read')||!sameFileGeneration())return denied();
      safeAccountPath(storage,realAbs,{mustExist:true});
      if (!stat.isFile()) return new Response('文件不存在', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      const headers = { 'Content-Type': mimeOf(abs), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      const range = request.headers.get('range') || '';
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
        if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${stat.size}` } });
        let start; let end;
        if (!match[1]) {
          const suffix = Number(match[2]);
          if (!Number.isSafeInteger(suffix) || suffix <= 0) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${stat.size}` } });
          start = Math.max(0, stat.size - suffix); end = stat.size - 1;
        } else {
          start = Number(match[1]); end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
        }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= stat.size || end < start) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${stat.size}` } });
        const length = end - start + 1; const chunk = Buffer.alloc(length); const handle=await fsp.open(realAbs,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
        try { await handle.read(chunk, 0, length, start); } finally { await handle.close(); }
        if(epoch!==sessionEpoch||!signedIn('work.read')||!sameFileGeneration())return denied();
        return new Response(chunk, { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(length) } });
      }
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': String(stat.size) } });
      const handle=await fsp.open(realAbs,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      let data;try{data=await handle.readFile();}finally{await handle.close();}
      if(epoch!==sessionEpoch||!signedIn('work.read')||!sameFileGeneration())return denied();
      return new Response(data, { status: 200, headers: { ...headers, 'Content-Length': String(data.length) } });
    } catch {
      return new Response('作品文件不可用', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  });
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
function createWindow() {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1120, minHeight: 700, show: false,
  backgroundColor: '#f2f6ff', title: BRAND.name,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 20, y: 22 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false,
      sandbox: true, webSecurity: true, spellcheck: false, backgroundThrottling: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { if(courseAssetOperation)courseAssetOperation.controller.abort();if(creativeTransferOperation)creativeTransferOperation.controller.abort();retireLocalMultimodal();mainWindow = null;activeRunProject=null;activationSequence++;activationPending=null;pythonRunDrain=stopProjectRunsForProject(null,'activation_changed'); });
  const devUrl = app.isPackaged?null:process.env.KAKA_DEV_URL;
  // The only media permission path is a short main-process microphone
  // lease for the current trusted top-level workbench. No camera/screens.
  const wc=mainWindow.webContents;
  wc.session.setPermissionCheckHandler((contents,permission,origin,details)=>micPermit.check(contents,permission,origin,details));
  wc.session.setPermissionRequestHandler((contents,permission,callback,details)=>callback(micPermit.request(contents,permission,details)));
  wc.session.setDisplayMediaRequestHandler?.((_request,callback)=>callback({}));
  wc.on('did-start-navigation',(_event,_url,_sameDocument,isMainFrame)=>{if(isMainFrame)retireLocalMultimodal();});
  wc.on('render-process-gone',()=>retireLocalMultimodal());
  if (devUrl) mainWindow.loadURL(devUrl);
  else mainWindow.loadFile(path.join(RENDERER_DIST, 'index.html'));
  const appOrigin = devUrl ? new URL(devUrl).origin : 'file://';
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!allowed) { event.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url).catch(() => {}); }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (process.env.KAKA_DEVTOOLS === '1') mainWindow.webContents.openDevTools({ mode: 'detach' });
  return mainWindow;
}

app.whenReady().then(async () => {
  try { app.setAboutPanelOptions({ applicationName: BRAND.name, applicationVersion: app.getVersion(), copyright: BRAND.en+' · 本机创意工作台' }); } catch { /* ignore */ }
  userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  if(brandStartup.userData&&fs.realpathSync.native(userData)!==fs.realpathSync.native(brandStartup.userData))throw Error('本机品牌数据目录绑定失败。');
  verifyBrandStorage(userData,BRAND_CONFIG);
  if(!profileLocked){try{profileState=institutionProfile.readProfile(userData,BRAND_CONFIG);if(profileState)API_BASE=profileState.origin;}catch{profileInvalid=true;profileState=null;}}
  projectsRoot=null;activeAccount=null; // 旧共同目录只保留，直至经授权另行迁移。
  if(!profileInvalid)restoreSession();
  preferredModelId = loadPreferredModel();
  reasoningPreferences = loadReasoningPreferences();
  try { await refreshCloudModelCatalog(); } catch { cloudModelCatalog = localModelCatalog('fallback', '读取云端模型配置失败；本机已回退到 kaka-local 本地演示模型。'); }
  registerProjectProtocol();
  registerIpc();
  initRuntimePipeline();
  try {
    const isMac = process.platform === 'darwin';
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' }] : []),
      { role: 'editMenu' },
      { label: '创作', submenu: [{ role: 'reload', label: '刷新界面' }, { role: 'togglefullscreen', label: '切换全屏' }] },
      { role: 'windowMenu' },
    ]));
  } catch { /* ignore */ }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', (event) => {
  retireLocalMultimodal();
  if(projectRuns.size){
    event.preventDefault();
    if(!quitRunDrainPending){
      quitRunDrainPending=true;shuttingDown=true;activeRunProject=null;activationSequence++;activationPending=null;
      stopProjectRunsForProject(null,'stopped').then(result=>{
        quitRunDrainPending=false;
        if(result.ok&&!projectRuns.size)app.quit();
        else{shuttingDown=false;try{mainWindow?.webContents.send('engine:event',{type:'gateway',state:'error',error:result.error,stage:'Python 进程仍待退出'});}catch{}}
      });
    }
    return;
  }
  shuttingDown = true;
  pipelineGeneration += 1;
  stopProjectRunsForProject();
  try { bootstrapRuntime?.cancel(); } catch { /* ignore */ }
  try { Promise.resolve(hermesRuntime?.shutdown()).catch(()=>{}); } catch { /* ignore */ }
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
