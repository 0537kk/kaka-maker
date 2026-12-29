// 启动入口：显式 NODE_ENV=production|development|test；只有开发/测试环境可自动导入演示数据。
import { buildApp, VERSION } from './app.js';
import { openDb, DATA_DIR, CLOUD_DIR } from './db.js';
import { assertAuthConfig } from './auth.js';
import { trustedProxyConfig } from './ops-config.js';
import { prepareInitialUsers } from './bootstrap.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
let db, app;
try {
  // Do not initialize a database or allow a listener through an unspecified deployment mode.
  if(!['production','development','test'].includes(process.env.NODE_ENV))throw Error('server_environment_forbidden: 启动服务前须明确 NODE_ENV=production、development 或 test。');
  assertAuthConfig();
  trustedProxyConfig(); // validate ingress before migration or initialization
  db = openDb();
  const initialized = prepareInitialUsers(db, CLOUD_DIR);
  if (initialized.seeded) {
    console.log('[kaka-cloud] 首次开发启动：已写入合成演示数据，不输出账号和口令。');
  } else if (initialized.bootstrapped) console.log('[kaka-cloud] 已安全初始化平台总管理员；请从部署环境移除初始密码变量。');
  app = await buildApp({ db });
  await app.listen({ port: PORT, host: HOST });
  // Local launcher must acknowledge only our own successful listener (no credentials).
  if(typeof process.send==='function'&&process.connected)process.send({type:'kaka-cloud-listening',port:app.server.address().port,pid:process.pid},()=>{});
  console.log(`[kaka-cloud] v${VERSION} 已启动：http://${HOST}:${PORT}  (数据目录 ${DATA_DIR})`);
  console.log(`[kaka-cloud] 管理后台：http://${HOST}:${PORT}/admin/  （根地址会自动跳转到这里）`);
} catch (err) {
  console.error('[kaka-cloud] 启动失败：', err.message);
  try { await app?.close(); db?.close(); } catch {}
  process.exit(1);
}
const shutdown = async () => { try { await app.close(); db.close(); } catch {} process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
