#!/usr/bin/env node
// 云端 API 只读契约冒烟：平台管理员 / 机构管理员 / 老师 / 学员四类身份的登录与关键接口。
// 用法：KAKA_API_BASE=http://127.0.0.1:8787 node scripts/verify-cloud.mjs
const BASE = (process.env.KAKA_API_BASE || 'http://127.0.0.1:8787').replace(/\/$/, '');
const ACCOUNTS = [
  { role: 'platform_admin', account: '13800000000', password: 'kaka123456' },
  { role: 'org_admin', account: '13800000001', password: 'org123456' },
  { role: 'teacher', account: '13800000002', password: 'teacher123' },
  { role: 'student', account: '13800000003', password: 'student123' },
];
const PATHS = {
  platform_admin: ['/api/auth/me', '/api/admin/overview', '/api/admin/orgs?page_size=200', '/api/admin/users?page_size=200', '/api/admin/courses?page_size=100', '/api/admin/works?page_size=200', '/api/admin/hackathon-submissions?page_size=200', '/api/admin/hackathon-settings', '/api/admin/usage/overview', '/api/admin/settings', '/api/admin/ai-models', '/api/admin/login-logs?page_size=50', '/api/admin/mp-visitors?page_size=200', '/api/admin/access-events?page_size=200', '/api/admin/rate-limits?page_size=200', '/api/admin/billing-packages?page_size=200', '/api/admin/recharge-orders?page_size=200', '/api/admin/inbox-messages?page_size=200', '/api/admin/teacher-trainings?page_size=200', '/api/admin/knowledge-bases?page_size=200', '/api/admin/creative-materials?page_size=200', '/api/admin/material-categories?page_size=200', '/api/admin/promo-materials?page_size=200', '/api/admin/mcp-connectors?page_size=200', '/api/admin/usage-records?page_size=200', '/api/admin/orgs/1/summary'],
  org_admin: ['/api/auth/me', '/api/org/home', '/api/org/accounts?page_size=100', '/api/org/classes?status=all', '/api/org/classes/1', '/api/org/courses?page_size=100', '/api/org/courses/1', '/api/org/courses/3', '/api/org/lessons/1/prompt-board', '/api/org/works?page_size=100', '/api/org/works/analytics', '/api/org/works/community?page_size=48', '/api/org/billing-packages?page_size=100', '/api/org/student-orders', '/api/org/recharge-orders', '/api/org/usage/overview', '/api/org/usage/records', '/api/org/teacher-trainings', '/api/org/teacher-trainings/1', '/api/org/promo-materials', '/api/org/knowledge-bases', '/api/org/notify-settings', '/api/org/inbox-messages', '/api/org/hackathon/settings', '/api/org/hackathon/submissions', '/api/org/ai/models', '/api/org/meetings'],
  teacher: ['/api/auth/me', '/api/org/home', '/api/org/classes?status=all', '/api/org/courses?page_size=100', '/api/org/courses/1', '/api/org/lessons/1/prompt-board', '/api/org/works?page_size=100', '/api/org/teacher-trainings', '/api/org/meetings'],
  student: ['/api/auth/me', '/api/org/home', '/api/org/classes', '/api/org/courses?page_size=100', '/api/org/courses/1', '/api/org/works?page_size=100', '/api/org/works/community?page_size=48', '/api/org/works/community/1', '/api/org/hackathon/settings', '/api/org/hackathon/submissions', '/api/org/ai/models', '/api/org/meetings/current'],
};
const results = [];
const request = async (p, token) => {
  const res = await fetch(`${BASE}${p}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: res.status, json, text };
};
const health = await request('/api/health');
if (health.status !== 200 || !health.json?.ok) { console.error('云端 API 不可用：', BASE); process.exit(1); }
results.push({ name: 'GET /api/health', ok: true });
for (const acc of ACCOUNTS) {
  const res = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account: acc.account, password: acc.password }) });
  const body = await res.json().catch(() => ({}));
  const okLogin = res.status === 200 && body.token && body.user?.role === acc.role;
  results.push({ name: `POST /api/auth/login (${acc.role})`, ok: !!okLogin, detail: okLogin ? '' : `status=${res.status} ${body?.error?.message || ''}` });
  if (!okLogin) continue;
  for (const p of PATHS[acc.role]) {
    const r = await request(p, body.token);
    const leaked = /password_hash/.test(r.text);
    const badError = /"error"\s*:/.test(r.text) && r.status >= 400;
    results.push({ name: `${acc.role} GET ${p}`, ok: r.status === 200 && !leaked && !badError, detail: r.status === 200 ? (leaked ? '响应泄漏 password_hash' : (r.json?.data !== undefined || r.json?.ok ? '' : '缺少 data')) : `HTTP ${r.status} ${r.json?.error?.message || ''}` });
  }
}
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
console.log(`\n=== 云端 API 只读契约冒烟：${results.length - failed.length}/${results.length} 通过（${BASE}）===`);
process.exit(failed.length ? 1 : 0);
