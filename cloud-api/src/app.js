// 咔咔创客 · 云端 API 入口（Fastify）
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, CLOUD_DIR } from './db.js';
import { guard, assertAuthConfig } from './auth.js';
import authRoutes from './routes/auth.js';
import {registerInstitutionReports} from './routes/institution-reports.js';
import {registerAccountBatchRoutes} from './routes/account-batches.js';
import {registerAcademicRoutes} from './routes/academic.js';
import {registerPrivacyRoutes} from './routes/privacy.js';
import adminRoutes from './routes/admin.js';
import orgRoutes from './routes/org.js';
import worksRoutes from './routes/works.js';
import assignmentRoutes from './routes/assignments.js';
import knowledgeRoutes from './routes/knowledge.js';
import teachingFeatureRoutes from './routes/teaching-features.js';
import publicWorkShareRoutes from './routes/public-work-shares.js';
import aiRoutes from './routes/ai.js';
import { runtimeConfigForClient } from './ai-provider.js';
import { HttpError } from './crud.js';
import { registerPaymentRoutes } from './routes/payments.js';
import { registerInvoiceRoutes } from './routes/invoices.js';
import { registerContractRoutes } from './routes/contracts.js';
import { registerStudentProtectionRoutes } from './routes/student-protection.js';
import {registerCommercialRoutes} from './routes/commercial.js';
import { registerStudentMediaReviewRoutes } from './routes/student-media-review.js';
import { registerSafetyReportRoutes } from './routes/safety-reports.js';
import { registerCourseRoutes } from './routes/courses.js';
import { trustedProxyConfig } from './ops-config.js';
import { operationsMonitor } from './operations.js';
import { maintenanceStatus } from './maintenance.js';
import { openRuntimeFile } from './runtime-file.js';
import { installOrgRateRoutes } from './org-rate-limits.js';
import registerCourseAssetRoutes from './routes/course-assets.js';
import registerCreativeMaterialRoutes from './routes/creative-materials.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// A deployer can pin an independent build identifier (for example a Git SHA)
// so a healthy process can be tied to the exact artifact that was rolled out.
export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export const BUILD_COMMIT = /^[a-f0-9]{7,64}$/i.test(process.env.KAKA_BUILD_COMMIT || '') ? process.env.KAKA_BUILD_COMMIT : null;
export const SERVICE_STARTED_AT = new Date().toISOString();

/** 递归剥除密码哈希等敏感字段，避免任何接口泄露。 */
export function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (['password_hash', 'api_key', 'api_key_enc', 'key_enc', 'secret_key', 'private_key', 'token_version','token_digest'].includes(k)) continue;
      out[k] = stripSecrets(v);
    }
    return out;
  }
  return value;
}

export async function buildApp({ db, cloudDir = CLOUD_DIR, logger = false, paymentFetchImpl } = {}) {
  if(paymentFetchImpl!==undefined&&(process.env.NODE_ENV!=='test'||typeof paymentFetchImpl!=='function'))throw new Error('Payment transport injection is test-only');
  assertAuthConfig();
  const trustProxy = trustedProxyConfig();
  const database = db || openDb();
  const production = process.env.NODE_ENV === 'production';
  // Production exposes aggregate operational metrics rather than raw request
  // logs: even exceptional framework messages can contain share tokens/URLs.
  // The existing server entrypoint already defaults to logger:false.
  const app = Fastify({ logger: production ? false : logger, bodyLimit: 32 * 1024 * 1024, trustProxy });
  const distDir = path.resolve(__dirname, '..', '..', 'admin-web', 'dist');
  const operations = operationsMonitor({db:database,cloudDir,adminWebDir:distDir,version:VERSION});
  app.addHook('onResponse', async (_req,reply) => { operations.record(reply.statusCode); });
  // No legacy visitor routes are registered. Also prevent the remaining
  // admin/org SPA wildcards from serving HTML at a retired visitor pathname.
  // No raw retired URLs, credentials or body content are reflected.
  app.addHook('onRequest',async(req,reply)=>{
    let pathname=String(req.url||'').split('?')[0];
    try{for(let i=0;i<2;i++){const v=decodeURIComponent(pathname);if(v===pathname)break;pathname=v;}}catch{/* malformed path follows normal routing */}
    const parts=pathname.toLowerCase().split('/').filter(Boolean);
    if(parts[0]==='api')parts.shift();
    const visitor=name=>name==='guardian'||name?.startsWith('guardian-')||name==='wechat-notify'||name==='wechat-subscription'||name==='notify-settings'||['mp-notify','mp-visitors','wechat-mini'].includes(name);
    if(visitor(parts[0])||['org','admin'].includes(parts[0])&&visitor(parts[1]))return reply.header('Cache-Control','private, no-store, max-age=0').code(404).send({error:{code:'not_found',message:'接口不存在'}});
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    exposedHeaders: ['Content-Disposition','X-Content-SHA256','Content-Length','Retry-After'],
    credentials: false,
    maxAge: 600,
  });

  app.addHook('preSerialization', async (req, reply, payload) => {
    try { return stripSecrets(payload); } catch { return payload; }
  });

  app.setErrorHandler((err, req, reply) => {
    const status = Number(err.statusCode) || (err.code === 'FST_ERR_CTP_BODY_TOO_LARGE' ? 413 : 500);
    if(err.code==='org_rate_limited' && status===429 && Number.isSafeInteger(err.retryAfter) && err.retryAfter>0)reply.header('Retry-After',String(err.retryAfter));
    if (status >= 500) req.log?.error?.(err);
    const code = err.code && typeof err.code === 'string' ? err.code : (status === 500 ? 'internal_error' : 'request_error');
    // 只有服务端显式构造的 HttpError 才可在 5xx 时展示其已审计的友好文案；
    // 其它未知异常（数据库、网络栈等）仍统一折叠，避免泄漏内部信息。
    const message = status >= 500 && !(err instanceof HttpError) ? '服务器内部错误' : (err.message || '请求错误');
    if (!reply.sent) reply.code(status).send({ error: { message, code } });
  });
  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({ error: { message: production ? '接口不存在' : `接口不存在：${req.method} ${req.url}`, code: 'not_found' } });
  });

  app.get('/api/health', async () => {
    let aiMode = 'demo';
    let schemaVersion = null;
    try { aiMode = runtimeConfigForClient(database).mode; } catch { /* 旧库尚未迁移时仍报告离线演示 */ }
    try { schemaVersion = Number(database.prepare('PRAGMA user_version').get().user_version); } catch { /* expose null rather than guessing */ }
    return { ok: true, service: 'kaka-cloud', version: VERSION, schema_version: schemaVersion, build_commit: BUILD_COMMIT,
      started_at: SERVICE_STARTED_AT, time: new Date().toISOString(), ai_mode: aiMode };
  });

  const noStore = async (_req,reply) => { reply.header('Cache-Control','no-store, max-age=0'); };
  app.get('/api/ready',{onRequest:noStore},async (_req,reply)=>{
    const ready=operations.readiness().ready;
    return reply.code(ready?200:503).send({ok:ready,service:'kaka-cloud'});
  });
  const operationsGuard=guard(database,['platform_admin'],'operations.read');
  app.get('/api/admin/operations/status',{onRequest:noStore,preHandler:async(req,reply)=>{
    // A closed/unavailable database cannot establish a current platform identity.
    try{return await operationsGuard(req,reply);}catch{return reply.code(503).send({error:{message:'运行状态暂不可用',code:'operations_unavailable'}});}
  }},async ()=>({data:operations.status()}));
  app.get('/api/admin/operations/maintenance',{onRequest:noStore,preHandler:operationsGuard},async (_req,reply)=>{
    try{return {data:maintenanceStatus(database)};}catch{return reply.code(503).send({error:{code:'maintenance_unavailable',message:'维护状态暂不可用'}});}
  });

  await app.register(async (instance) => {
    installOrgRateRoutes(instance,database);
    await authRoutes(instance, { db: database });
    registerInstitutionReports(instance,database);
    registerAccountBatchRoutes(instance,database);
    registerAcademicRoutes(instance,database);
    registerPrivacyRoutes(instance,database,cloudDir);
    // 课程内容：机构侧 / 平台侧
    // 课程中心面向机构内所有已登录角色：学员可以浏览学习，教师可查看备课提示词，管理员可维护课包。
    // 写权限在 routes/courses.js 内按角色与课程来源再做细分校验。
    registerCourseRoutes(instance, database, { base: '/api/org', preHandler: guard(database, ['org_admin', 'teacher', 'student'], 'course.read'), scope: 'org',cloudDir });
    registerCourseRoutes(instance, database, { base: '/api/admin', preHandler: guard(database, ['platform_admin'], 'course.read'), scope: 'platform',cloudDir });
    await instance.register(async child=>registerCourseAssetRoutes(child,{db:database,cloudDir}));
    await instance.register(async child=>registerCreativeMaterialRoutes(child,{db:database,cloudDir}));
    await adminRoutes(instance, { db: database });
    await orgRoutes(instance, { db: database });
    await registerPaymentRoutes(instance,{db:database,paymentFetchImpl});
    await registerInvoiceRoutes(instance,{db:database});
    await registerContractRoutes(instance,{db:database});
    registerCommercialRoutes(instance,database);
    await registerStudentProtectionRoutes(instance,{db:database});
    await registerStudentMediaReviewRoutes(instance,{db:database});
    await registerSafetyReportRoutes(instance,{db:database});
    await worksRoutes(instance, { db: database, cloudDir });
    await assignmentRoutes(instance, { db: database, cloudDir });
    await knowledgeRoutes(instance,{db:database});
    await teachingFeatureRoutes(instance,{db:database});
    await publicWorkShareRoutes(instance,{db:database,cloudDir});
    await aiRoutes(instance, { db: database });
  });

  // 咔咔自营运行时镜像：桌面端首次启动/环境损坏时在这里下载 Hermes + Python 归档。
  // 只读、无需登录、仅允许 releases/runtime-mirror 下的单层普通文件名；不放行目录/穿越。
  // 部署时可用 KAKA_RUNTIME_DIR 指向本机静态目录或独立 CDN 挂载点。
  const runtimeDir = path.resolve(process.env.KAKA_RUNTIME_DIR || path.join(__dirname, '..', '..', 'releases', 'runtime-mirror'));
  app.get('/runtime/*', async (req, reply) => {
    let rel;
    try { rel = decodeURIComponent(String(req.params['*'] || '')); } catch { return reply.code(400).send({ error: { message: '非法的运行时文件路径', code: 'bad_runtime_path' } }); }
    if (!rel || rel !== path.basename(rel) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(rel) || rel.includes('..')) {
      return reply.code(400).send({ error: { message: '非法的运行时文件路径', code: 'bad_runtime_path' } });
    }
    const opened = openRuntimeFile(runtimeDir,rel);
    if (!opened) return reply.code(404).send({ error: { message: '运行时文件不存在或不可用', code: 'runtime_not_found' } });
    const st=opened.stat;
    const isJson = rel.endsWith('.json');
    reply.header('content-type', isJson ? 'application/json; charset=utf-8' : rel.endsWith('.gz') ? 'application/gzip' : 'application/octet-stream');
    reply.header('content-length', String(st.size));
    reply.header('cache-control', rel === 'runtime-manifest.json' ? 'no-store' : 'public, max-age=31536000, immutable');
    reply.header('accept-ranges', 'bytes');
    reply.header('etag', `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`);
    return reply.send(opened.stream);
  });

  // 可选：把构建好的管理后台挂到 /admin（开发时用 Vite dev server 亦可）
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    // 根地址即产品入口：进入云端控制台，避免直接访问 http://127.0.0.1:8787/ 看到 API 404。
    app.get('/', async (req, reply) => reply.redirect('/admin/'));
    app.get('/admin', async (req, reply) => reply.redirect('/admin/'));
    app.get('/admin/*', async (req, reply) => {
      let rel = decodeURIComponent(String(req.params['*'] || ''));
      if (rel.includes('..') || rel.includes('\0')) return reply.code(400).send('bad path');
      let abs = path.join(distDir, rel);
      if (!abs.startsWith(distDir)) return reply.code(400).send('bad path');
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) abs = path.join(distDir, 'index.html');
      const ext = path.extname(abs).toLowerCase();
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };
      reply.header('content-type', types[ext] || 'application/octet-stream');
      reply.header('cache-control', ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable');
      return reply.send(fs.createReadStream(abs));
    });
    // 管理后台的机构工作台路由在 /org/*（React Router history 路由）。
    // 直接访问或刷新这些地址时同样返回 SPA 入口，静态资源仍由上面的 /admin/assets/* 提供。
    const sendIndex = (req, reply) => {
      reply.header('content-type', 'text/html; charset=utf-8');
      reply.header('cache-control', 'no-cache');
      return reply.send(fs.createReadStream(path.join(distDir, 'index.html')));
    };
    app.get('/org', sendIndex);
    app.get('/org/*', sendIndex);
    app.get('/login', sendIndex);
  }

  app.decorate('db', database);
  return app;
}
