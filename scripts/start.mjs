#!/usr/bin/env node
// Only the local development launcher. Production uses the documented service manager.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLOUD = path.join(ROOT, 'cloud-api');
const RUN = path.join(ROOT, '.run');
const PID_FILE = path.join(RUN, 'cloud.pid');
const LOG_FILE = path.join(RUN, 'cloud.log');
const DEFAULT_DATA = path.join(CLOUD, 'data');
const MARKER = '.kaka-dev-data-identity.json';
const MAX_ENTRIES = 100000;
class StartError extends Error {}
const fail = message => { throw new StartError(message); };
const lstat = file => {
  try { return fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};
const safeAbsolute = value => typeof value === 'string' && value.length <= 4096 &&
  path.isAbsolute(value) && path.normalize(value) === value && !/[\x00-\x1f\x7f]/.test(value);
function within(parent, candidate) {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}
function ordinary(stat, dir) {
  return stat && !stat.isSymbolicLink() && (dir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1);
}
// Check every ancestor without resolving an alias. For a not-yet-created directory
// only its final component may be absent; no recursive mkdir through unknown paths.
function physical(file, { dir, missing = false } = {}) {
  if (!safeAbsolute(file)) fail('开发路径必须是规范的绝对物理路径，不能使用链接或别名。');
  const root = path.parse(file).root;
  const parts = path.relative(root, file).split(path.sep).filter(Boolean);
  let cursor = root, stat;
  for (let i = 0; i < parts.length; i++) {
    cursor = path.join(cursor, parts[i]);
    stat = lstat(cursor);
    const last = i === parts.length - 1;
    if (!stat && last && missing) return null;
    if (!ordinary(stat, last ? dir : true) || fs.realpathSync.native(cursor) !== cursor)
      fail('开发路径包含链接、异常文件或别名；未启动服务。');
  }
  if (!parts.length) fail('不能直接使用文件系统根目录作为开发数据。');
  return stat;
}
function auditTree(dir, rootStat) {
  let count = 0;
  const identities = new Set();
  function walk(current, depth) {
    if (depth > 128) fail('开发数据目录过深，未启动服务。');
    const names = fs.readdirSync(current), folded = new Set();
    for (const name of names) {
      if (++count > MAX_ENTRIES) fail('开发数据目录超出安全检查范围，未启动服务。');
      const key = name.normalize('NFC').toLowerCase();
      if (folded.has(key) || /[\x00-\x1f\x7f]/.test(name)) fail('开发数据存在异常文件名或别名。');
      folded.add(key);
      const file = path.join(current, name), stat = lstat(file);
      if (!stat || stat.dev !== rootStat.dev || !ordinary(stat, stat.isDirectory()) ||
          fs.realpathSync.native(file) !== file) fail('开发数据包含链接、跨设备文件或异常类型。');
      const identity = stat.dev + ':' + stat.ino;
      if (identities.has(identity)) fail('开发数据存在重复文件身份。');
      identities.add(identity);
      if (stat.isDirectory()) walk(file, depth + 1);
    }
  }
  walk(dir, 0);
}
function markerBytes() {
  return JSON.stringify({ schema:1, purpose:'development-only', checkout:crypto.createHash('sha256').update(ROOT).digest('hex') })+'\n';
}
function inspectData(dataDir, dbPath, custom, { create = false } = {}) {
  let stat = physical(dataDir, { dir:true, missing:true });
  if (stat) {
    auditTree(dataDir, stat);
    // The database and known sidecars must be files, not directories.
    for (const file of [dbPath, dbPath+'-wal', dbPath+'-shm', dbPath+'-journal'])
      physical(file, { dir:false, missing:true });
    physical(path.join(dataDir, 'cloud'), { dir:true, missing:true });
  }
  if (custom) {
    if (stat && ((typeof process.getuid === 'function' && stat.uid !== process.getuid()) ||
        (process.platform !== 'win32' && (stat.mode & 0o077)))) fail('自定义开发数据目录必须由当前用户独占（POSIX 0700）。');
    const marker = path.join(dataDir, MARKER), expected = markerBytes();
    const current = stat ? physical(marker, { dir:false, missing:true }) : null;
    if (current) {
      if (current.size !== Buffer.byteLength(expected) ||
          fs.readFileSync(marker, 'utf8') !== expected) fail('开发数据身份标记不匹配，请改用新的私有空目录。');
    } else if (stat && fs.readdirSync(dataDir).length) {
      fail('拒绝认领已有非空的自定义数据目录；请改用新的私有空目录。');
    }
    if (create && !current) {
      if (!stat) { fs.mkdirSync(dataDir, { mode:0o700 }); stat = physical(dataDir, { dir:true }); }
      if (fs.readdirSync(dataDir).length) fail('自定义开发数据已变化，未启动服务。');
      fs.writeFileSync(marker, expected, { mode:0o600, flag:'wx' });
    }
  }
}
function inspectRun() {
  const stat = physical(RUN, { dir:true, missing:true });
  if (!stat) return;
  auditTree(RUN, stat);
  physical(PID_FILE, { dir:false, missing:true });
  physical(LOG_FILE, { dir:false, missing:true });
}
async function reserveProbe(port, host, ipv6Only) {
  const probe = net.createServer(socket => socket.destroy()); // no HTTP request or response
  try {
    await new Promise((resolve,reject) => {
      probe.once('error',reject);
      probe.listen({ port,host,ipv6Only,exclusive:true },resolve);
    });
    return probe;
  } catch (error) {
    if (ipv6Only && ['EAFNOSUPPORT','EADDRNOTAVAIL'].includes(error.code)) return null;
    fail('指定端口不可用或已被占用；不会查询、复用或停止现有服务。');
  }
}
async function assertPortFree(port) {
  // On BSD/macOS, a wildcard with SO_REUSEADDR can coexist with an already
  // bound specific address. Probe each actual local address, plus wildcard
  // and both loopbacks; close each before the next. No network connections
  // to listeners; the actual child only listens on 127.0.0.1.
  const addresses = new Map([['127.0.0.1',false],['::1',true],['0.0.0.0',false],['::',true]]);
  for (const [name,entries] of Object.entries(os.networkInterfaces())) for (const item of entries || []) {
    const v6 = item.family === 'IPv6' || item.family === 6;
    const address = v6 && item.scopeid && !item.address.includes('%') ? item.address+'%'+name : item.address;
    addresses.set(address,v6);
  }
  for (const [host,v6] of addresses) {
    const probe=await reserveProbe(port,host,v6);
    if(probe)await new Promise(resolve=>probe.close(resolve));
  }
}
function openLog() {
  const before = physical(LOG_FILE, { dir:false, missing:true });
  const flag = fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0) |
    (before ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL);
  const fd = fs.openSync(LOG_FILE,flag,0o600);
  const stat = fs.fstatSync(fd), after = lstat(LOG_FILE);
  if (!ordinary(stat,false) || !ordinary(after,false) ||
      stat.ino !== after.ino || stat.dev !== after.dev ||
      (before && (before.ino !== stat.ino || before.dev !== stat.dev))) {
    fs.closeSync(fd); fail('开发日志路径已变化，未启动服务。');
  }
  return fd;
}
function publishPid(pid) {
  physical(PID_FILE, { dir:false, missing:true });
  const tmp = path.join(RUN,'.cloud.pid-'+crypto.randomBytes(12).toString('hex'));
  let owned = false;
  try {
    fs.writeFileSync(tmp,String(pid),{flag:'wx',mode:0o600}); owned=true;
    physical(PID_FILE, { dir:false, missing:true });
    fs.renameSync(tmp,PID_FILE); owned=false;
  } finally { if (owned) fs.unlinkSync(tmp); }
}
function waitForOwnListen(child, port) {
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{
      clearTimeout(timer); child.off('message',onMessage); child.off('exit',onExit);
      child.off('error',onError); child.off('disconnect',onDisconnect);
    };
    const finish=(ok)=>{cleanup();ok?resolve():reject(new StartError('开发服务未确认自身监听；请检查私有开发日志。'));};
    const onMessage=message=>{
      if (message?.type==='kaka-cloud-listening') finish(message.port===port && message.pid===child.pid);
    };
    const onExit=()=>finish(false), onError=()=>finish(false), onDisconnect=()=>finish(false);
    const timer=setTimeout(()=>finish(false),16000);
    child.on('message',onMessage);child.once('exit',onExit);
    child.once('error',onError);child.once('disconnect',onDisconnect);
  });
}

let child;
try {
  // Reject before any mkdir, file write, external connection, or child process.
  if (process.env.NODE_ENV != null && !['','development'].includes(process.env.NODE_ENV))
    fail('仅供本地开发：NODE_ENV 必须未设置或为 development；正式部署请使用生产入口。');
  const rawPort = process.env.PORT ?? '8787';
  if (!/^[1-9][0-9]{0,4}$/.test(rawPort) || Number(rawPort)>65535)
    fail('PORT 必须是 1–65535 的规范十进制端口。');
  const port = Number(rawPort), base = 'http://127.0.0.1:'+port;
  const dataDir = process.env.KAKA_DATA_DIR || DEFAULT_DATA;
  const dbPath = process.env.KAKA_DB || path.join(dataDir,'kaka.sqlite');
  const custom = dataDir !== DEFAULT_DATA;
  if (!safeAbsolute(dataDir) || !safeAbsolute(dbPath) ||
      path.dirname(dbPath)!==dataDir || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,95}\.(?:db|sqlite|sqlite3)$/.test(path.basename(dbPath)) ||
      within(dataDir,ROOT) || within(dataDir,CLOUD) || within(dataDir,RUN) || within(RUN,dataDir) ||
      (custom && ['.git','admin-web','desktop','engine','scripts','docs','releases','deploy'].some(name=>within(path.join(ROOT,name),dataDir))) ||
      (custom && within(CLOUD,dataDir))) fail('开发数据库必须是专用数据目录内的普通 SQLite 文件；请勿指向源代码或生产数据。');
  inspectData(dataDir,dbPath,custom);
  inspectRun();
  // The port probe precedes all writes, including creation of the dev-only marker.
  await assertPortFree(port);
  if (!fs.existsSync(path.join(CLOUD,'node_modules','fastify'))) fail('缺少云端依赖，请在开发目录安装锁定依赖。');
  if (!fs.existsSync(path.join(ROOT,'admin-web','dist','index.html'))) console.warn('提示：管理后台尚未构建，请先构建开发版。');
  inspectData(dataDir,dbPath,custom,{create:true});
  inspectData(dataDir,dbPath,custom);
  inspectRun();
  if (!lstat(RUN)) fs.mkdirSync(RUN,{mode:0o700});
  inspectRun();
  const out=openLog();
  try {
    child=spawn(process.execPath,['src/server.js'],{
      cwd:CLOUD,detached:true,stdio:['ignore',out,out,'ipc'],
      env:{...process.env,PORT:String(port),HOST:'127.0.0.1',NODE_ENV:'development',
        KAKA_DATA_DIR:dataDir,KAKA_DB:dbPath,KAKA_DEMO_ACCOUNTS_ENABLED:'true',
        KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'disabled',KAKA_WXPAY_REFUNDS_ENABLED:'false'}
    });
  } finally {fs.closeSync(out);}
  await waitForOwnListen(child,port);
  publishPid(child.pid);
  if (child.connected) child.disconnect();
  child.unref();
  console.log('本地开发云端已启动：'+base);
  console.log('管理后台：'+base+'/login（请使用你自己的授权开发账号）');
  console.log('已禁用正式支付、退款和短信；登录凭据不会打印。');
} catch (error) {
  // Never signal an arbitrary PID read from storage. Only terminate our own child.
  if (child && child.exitCode === null && child.signalCode === null) {
    try { child.kill('SIGTERM'); } catch {}
    try { if(child.connected)child.disconnect(); } catch {}
    child.unref();
  }
  // Unexpected OS/library errors can contain paths or configuration; no raw echo.
  console.error(error instanceof StartError ? error.message : '开发启动安全检查失败；未确认启动，请人工核对本地配置。');
  process.exitCode=1;
}
