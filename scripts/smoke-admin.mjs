#!/usr/bin/env node
// 管理后台路由冒烟：真实浏览器登录 → 逐个访问机构/平台路由 → 检查渲染、控制台错误与失败请求。
// 用法：node scripts/smoke-admin.mjs   （云端 API 需已在 KAKA_API_BASE，默认 http://127.0.0.1:8787 运行；可选 KAKA_SHOTS_DIR 保存每页截图）
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import {readDemoStatus} from '../admin-web/src/pages/demo-status.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(ROOT, 'admin-web/node_modules/playwright-core'));
const BASE = (process.env.KAKA_API_BASE || 'http://127.0.0.1:8787').replace(/\/$/, '');
const CHROME = process.env.KAKA_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// This smoke is for an explicitly enabled local synthetic service, never a
// remote/production admin account (even if the remote URL is HTTPS).
const local=new URL(BASE);
if(local.origin!==BASE||!['localhost','127.0.0.1','[::1]'].includes(local.hostname)||!['http:','https:'].includes(local.protocol))throw Error('冒烟脚本仅允许隔离本机合成服务。');
if(!await readDemoStatus({href:BASE+'/login'},(relative,options)=>fetch(BASE+relative,options)))throw Error('本机服务未明确启用合成演示账号，已停止冒烟。');
const SHOTS = process.env.KAKA_SHOTS_DIR || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const ORG_ROUTES = ['/org', '/org/accounts', '/org/classes', '/org/classes/1', '/org/courses', '/org/courses/1', '/org/courses/1/learn', '/org/library/3', '/org/billing-packages', '/org/student-orders', '/org/recharge', '/org/teacher-training', '/org/teacher-training/1', '/org/promo-materials', '/org/works', '/org/works/data', '/org/hackathon', '/org/inbox', '/org/mp-notify'];
const ADMIN_ROUTES = ['/admin', '/admin/orgs', '/admin/orgs/1', '/admin/org-region-accounts', '/admin/users', '/admin/platform-admins', '/admin/courses', '/admin/courses/1', '/admin/plaza', '/admin/teacher-trainings', '/admin/teacher-trainings/1', '/admin/knowledge-bases', '/admin/creative-materials', '/admin/promo-materials', '/admin/works', '/admin/hackathon', '/admin/inbox', '/admin/mcp-connectors', '/admin/usage-records', '/admin/recharge', '/admin/billing', '/admin/login-logs', '/admin/mp-visitors', '/admin/wechat-mini', '/admin/region-watch', '/admin/course-access-anomalies', '/admin/risk-disabled-users', '/admin/course-access-rate-limits', '/admin/shared-ip'];

const report = { base: BASE, started_at: new Date().toISOString(), accounts: [], problems: [], routes: [] };
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
try {
  for (const [role, fixture, routes] of [['org_admin',['13800000001','org123456'],ORG_ROUTES],['platform_admin',['13800000000','kaka123456'],ADMIN_ROUTES]]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    const page = await ctx.newPage();
    const errors = [];
    let current = 'login';
    page.on('pageerror', (e) => errors.push(`[${current}] pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${current}] console: ${m.text()}`); });
    page.on('response', (res) => { if (res.status() >= 400 && !res.url().includes('/api/auth/me')) errors.push(`[${current}] HTTP ${res.status()} ${res.url()}`); });
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[placeholder="请输入手机号"]').fill(fixture[0],{timeout:15000});
    await page.locator('input[type=password]').fill(fixture[1]);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(role === 'org_admin' ? /\/org$/ : /\/admin$/, { timeout: 15000 });
    await page.waitForSelector('.page', { timeout: 6000 }).catch(() => {});
    report.accounts.push({ role, url: page.url(), title: (await page.locator('h1, h2').allInnerTexts().catch(() => []))[0] || '' });
    for (const r of routes) {
      current = r;
      const before = errors.length;
      // 实际 history 路由：机构工作台 /org/*，平台管理端 /admin/*（均在同一个 SPA 内）。
      const resp = await page.goto(`${BASE}${r}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.page', { timeout: 6000 }).catch(() => {});
      // 等待异步数据/图表稳定
      await page.waitForTimeout(r === '/admin' ? 1000 : 550);
      const status = resp ? resp.status() : 0;
      const h1 = (await page.locator('h1, h2').allInnerTexts().catch(() => []))[0] || '';
      const body = await page.locator('body').innerText({ timeout: 3000 }).catch(() => '');
      const hasLoadingError = /加载失败|接口不存在|服务器内部错误|Cannot read|undefined is not|Network Error/.test(body);
      const newErrors = errors.slice(before);
      // 有些工作台页面用 .hero-card/.ph 作标题而不使用 h1；以真实正文渲染长度 ≥ 80 为准。
      const stayedOnRoute = new URL(page.url()).pathname.replace(/\/+$/, '') === r.replace(/\/+$/, '');
      const ok = status === 200 && stayedOnRoute && !!h1 && body.trim().length > 80 && !hasLoadingError && newErrors.length === 0;
      report.routes.push({ role, route: r, ok, status, title: h1, errors: newErrors.slice(0, 3) });
      if (!ok) report.problems.push({ role, route: r, status, title: h1, url: page.url(), stayedOnRoute, snippet: body.slice(0, 200), errors: newErrors.slice(0, 3) });
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${role}${r.replace(/\//g, '-')}.png`), fullPage: true }).catch(() => {});
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${role.padEnd(14)} ${r.padEnd(36)} ${h1}${ok ? '' : '   ⟵ ' + JSON.stringify(newErrors.slice(0, 2))}`);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
}
report.finished_at = new Date().toISOString();
const okCount = report.routes.filter((r) => r.ok).length;
report.summary = { total: report.routes.length, passed: okCount, failed: report.routes.length - okCount };
const outFile = process.env.KAKA_SMOKE_REPORT || path.join(ROOT, 'docs', 'admin-smoke-report.json');
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\n=== 管理后台冒烟：${okCount}/${report.routes.length} 通过，报告 ${outFile} ===`);
if (report.problems.length) { console.log(JSON.stringify(report.problems, null, 2)); process.exit(1); }
