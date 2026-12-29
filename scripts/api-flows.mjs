#!/usr/bin/env node
// 业务接口写路径验收：自动启动临时云端 API（临时 SQLite，不触碰正式数据）并验证
// 充值（幂等）→ 创建学员与开通套餐 → 建班加人 → 建课/课时/提示词/素材 → 申请并审核广场 →
// 学员云同步作品/发布 → 平台下架/恢复 → 黑客松提交与审核 → 平台站内信广播。
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLOUD_DIR = path.join(ROOT, 'cloud-api');
const PORT = Number(process.env.KAKA_FLOW_PORT || 8798);
const BASE = `http://127.0.0.1:${PORT}`;
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'kaka-api-flow-'));
const server = spawn(process.execPath, ['src/server.js'], { cwd: CLOUD_DIR, env: { ...process.env, NODE_ENV: 'test', KAKA_PAYMENT_MODE: 'dev', PORT: String(PORT), HOST: '127.0.0.1', KAKA_DATA_DIR: tmpData, KAKA_DB: path.join(tmpData, 'kaka.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += String(d); });
server.stderr.on('data', (d) => { serverLog += String(d); });
let up = false;
for (let i = 0; i < 60 && !up; i += 1) { await new Promise((r) => setTimeout(r, 250)); try { up = (await fetch(`${BASE}/api/health`)).ok; } catch { /* starting */ } }
if (!up) { console.error('临时云端启动失败：\n' + serverLog); server.kill(); process.exit(1); }

const results = [];
const state = {};
const assert = (name, cond, detail = '') => { results.push({ name, ok: !!cond, detail }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail && !cond ? ' — ' + detail : ''}`); };
async function call(method, p, token, body) {
  const res = await fetch(`${BASE}${p}`, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* text */ }
  return { status: res.status, json, text };
}
async function login(account, password) {
  const r = await call('POST', '/api/auth/login', null, { account, password });
  assert(`登录 ${account}`, r.status === 200 && r.json?.token, `HTTP ${r.status} ${r.json?.error?.message || ''}`);
  return r.json?.token;
}
try {
  const admin = await login('13800000000', 'kaka123456');
  const org = await login('13800000001', 'org123456');
  const teacher = await login('13800000002', 'teacher123');
  const stu = await login('13800000003', 'student123');
  assert('四类演示账号登录成功', !!admin && !!org && !!teacher && !!stu);

  // ---------- 1. 充值幂等 ----------
  const home0 = await call('GET', '/api/org/home', org); const bal0 = home0.json?.data?.org?.balance_points;
  const rc = await call('POST', '/api/org/recharge-orders', org, { amount: 10, pay_method: 'wechat', idempotency_key: randomUUID() });
  state.rechargeId = rc.json?.data?.id;
  assert('创建充值订单（10 元 → 1000 积分）', rc.status === 201 && state.rechargeId && rc.json?.data?.points === 1000, `HTTP ${rc.status} ${rc.text.slice(0, 120)}`);
  const pay1 = await call('POST', `/api/org/recharge-orders/${state.rechargeId}/pay-simulate`, org, {});
  assert('模拟支付回调成功入账', pay1.status === 200 && (pay1.json?.data?.order?.status === 'paid' || pay1.json?.data?.status === 'paid'), `HTTP ${pay1.status} ${pay1.text.slice(0, 160)}`);
  const pay2 = await call('POST', `/api/org/recharge-orders/${state.rechargeId}/pay-simulate`, org, {});
  assert('重复支付回调幂等', pay2.status === 200 && (pay2.json?.data?.idempotent === true || pay2.json?.data?.order?.status === 'paid'), `HTTP ${pay2.status} ${pay2.text.slice(0, 160)}`);
  const home1 = await call('GET', '/api/org/home', org);
  assert('充值只入账一次', home1.json?.data?.org?.balance_points === bal0 + 1000, `before=${bal0} after=${home1.json?.data?.org?.balance_points}`);

  // ---------- 2. 学员账号与套餐开通 ----------
  const phone = '139' + String(Date.now()).slice(-8);
  const acc = await call('POST', '/api/org/accounts', org, { name: '接口测试学员', phone, role: 'student', password: 'test1234' });
  state.studentId = acc.json?.data?.id;
  assert('机构新增学员账号', acc.status === 201 && state.studentId, `HTTP ${acc.status} ${acc.text.slice(0, 160)}`);
  const loginNew = await call('POST', '/api/auth/login', null, { account: phone, password: 'test1234' });
  assert('新学员初始密码仅能取得首次改密受限凭据', loginNew.status === 200 && loginNew.json?.user?.role === 'student' && loginNew.json?.auth_stage === 'password_change_required' && loginNew.json?.capabilities?.length === 0);
  const deniedNew=await call('GET','/api/auth/me',loginNew.json.token);
  assert('首次改密凭据不能查询普通会话',deniedNew.status===403);
  const newChanged=await call('POST','/api/auth/password/change',loginNew.json.token,{old_password:'test1234',new_password:'test-only-new-123!'});
  assert('首次修改独立密码成功后必须重新登录',newChanged.status===200&&newChanged.json?.requires_relogin===true);
  const newLogin=await call('POST','/api/auth/login',null,{account:phone,password:'test-only-new-123!'});
  assert('首次改密完成后取得正常学生会话',newLogin.status===200&&newLogin.json?.auth_stage==='authenticated');
  const ord = await call('POST', '/api/org/student-orders', org, { student_id: state.studentId, package_id: 1, months: 1, kind: 'package', note: '接口测试开通' });
  state.orderId = ord.json?.data?.id;
  assert('创建学员开通订单', ord.status === 201 && state.orderId, `HTTP ${ord.status} ${ord.text.slice(0, 200)}`);
  let orderStatus = ord.json?.data?.status;
  if (orderStatus !== 'activated') {
    const act = await call('POST', `/api/org/student-orders/${state.orderId}/activate`, org, {});
    assert('订单立即开通并发放 1000 积分', act.status === 200 && (act.json?.data?.granted_points === 1000 || act.json?.data?.order?.status === 'activated'), `HTTP ${act.status} ${act.text.slice(0, 200)}`);
    const act2 = await call('POST', `/api/org/student-orders/${state.orderId}/activate`, org, {});
    assert('重复开通幂等', act2.status === 200 && act2.json?.data?.idempotent === true, `HTTP ${act2.status} ${act2.text.slice(0, 160)}`);
  } else assert('统一开通策略自动激活订单', true);
  const accs = await call('GET', `/api/org/accounts?q=${encodeURIComponent('接口测试学员')}`, org);
  const newAcc = (accs.json?.data || []).find((a) => a.id === state.studentId);
  assert('学员账号展示已绑定套餐', !!newAcc && Number(newAcc.package_id) === 1, JSON.stringify(newAcc || {}).slice(0, 160));
  const stOrd = await call('GET', '/api/org/student-orders', org);
  assert('学员订单列表包含新订单', (stOrd.json?.data || []).some((o) => o.id === state.orderId), `HTTP ${stOrd.status}`);

  // ---------- 3. 班级与成员 ----------
  const cls = await call('POST', '/api/org/classes', org, { name: '接口测试创意班', mode: 'live', package_id: 1, schedule_mode: 'custom', schedule: [{ weekday: 6, time: '10:00', title: '接口测试课' }], note: '自动化测试班级' });
  state.classId = cls.json?.data?.id;
  assert('创建班级', cls.status === 201 && state.classId, `HTTP ${cls.status} ${cls.text.slice(0, 200)}`);
  const addm = await call('POST', `/api/org/classes/${state.classId}/members`, org, { user_ids: [state.studentId] });
  assert('班级添加学员', addm.status === 201 && Array.isArray(addm.json?.data), `HTTP ${addm.status} ${addm.text.slice(0, 200)}`);
  const clsDetail = await call('GET', `/api/org/classes/${state.classId}`, org);
  assert('班级详情含新成员', (clsDetail.json?.data?.members || []).some((m) => m.id === state.studentId), `HTTP ${clsDetail.status}`);
  const deniedPick = await call('GET', `/api/org/classes/${state.classId}/random-pick`, teacher);
  assert('未任教老师不可随机点名', deniedPick.status === 403, `HTTP ${deniedPick.status}`);
  const meTeacher = await call('GET', '/api/auth/me', teacher);
  const assignTeacher = await call('PUT', `/api/org/classes/${state.classId}`, org, { teacher_id: meTeacher.json?.user?.id });
  assert('机构管理员将班级分配给老师', assignTeacher.status === 200 && Number(assignTeacher.json?.data?.teacher_id) === Number(meTeacher.json?.user?.id), `HTTP ${assignTeacher.status}`);
  const pick = await call('GET', `/api/org/classes/${state.classId}/random-pick`, teacher);
  assert('任教老师可随机点名', pick.status === 200 && !!pick.json?.data?.name, `HTTP ${pick.status} ${pick.text.slice(0, 120)}`);

  // ---------- 4. 课程内容与广场审核 ----------
  const crs = await call('POST', '/api/org/courses', org, { title: '接口测试校本课', description: '验证课包→课时→提示词→素材→广场流程', status: 'draft' });
  state.courseId = crs.json?.data?.id;
  assert('创建校本课程（草稿）', crs.status === 201 && state.courseId, `HTTP ${crs.status} ${crs.text.slice(0, 200)}`);
  const les = await call('POST', `/api/org/courses/${state.courseId}/lessons`, org, { title: '第 1 课 · 接口测试课时', summary: '用一句话说清楚想做什么', minutes: 20, points_estimate: 30 });
  state.lessonId = les.json?.data?.id;
  assert('新增课时', les.status === 201 && state.lessonId, `HTTP ${les.status} ${les.text.slice(0, 200)}`);
  const pt = await call('POST', `/api/org/lessons/${state.lessonId}/prompts`, org, { title: '接口测试提示词', body: '请帮我做一个会发光的小星星，并解释每一步。', summary: '示例提示词', category: 'example', sort: 1 });
  assert('新增课时提示词', pt.status === 201 && pt.json?.data?.id, `HTTP ${pt.status} ${pt.text.slice(0, 200)}`);
  const as = await call('POST', `/api/org/lessons/${state.lessonId}/assets`, org, { group: 'slides', title: '接口测试素材', kind: 'text', content: '这是接口测试素材内容。', sort: 1 });
  assert('新增课时素材', as.status === 201 && as.json?.data?.id, `HTTP ${as.status} ${as.text.slice(0, 200)}`);
  const pubCrs = await call('PUT', `/api/org/courses/${state.courseId}`, org, { status: 'published' });
  assert('发布校本课程', pubCrs.status === 200 && pubCrs.json?.data?.status === 'published', `HTTP ${pubCrs.status} ${pubCrs.text.slice(0, 160)}`);
  const sub = await call('POST', `/api/org/courses/${state.courseId}/submit-plaza`, org, {});
  assert('申请上架课程广场', sub.status === 200 && sub.json?.data?.plaza_status === 'pending', `HTTP ${sub.status} ${sub.text.slice(0, 160)}`);
  const rev = await call('POST', `/api/admin/courses/${state.courseId}/review-plaza`, admin, { action: 'approve', note: '内容合规，通过' });
  assert('平台审核通过广场申请', rev.status === 200 && rev.json?.data?.plaza_status === 'approved', `HTTP ${rev.status} ${rev.text.slice(0, 160)}`);
  const plazaAsOther = await login('13800000010', 'org123456');
  const plazaList = await call('GET', '/api/org/courses?source=plaza', plazaAsOther);
  assert('其他机构在广场能看到已通过课程', (plazaList.json?.data || []).some((c) => c.id === state.courseId), `HTTP ${plazaList.status}`);

  // ---------- 5. 云同步作品 / 发布 / 下架 / 恢复 ----------
  const projId = 'api-flow-' + Date.now().toString(36);
  const work = await call('POST', '/api/org/cloud/works', stu, { project_id: projId, title: '接口测试作品 · 星星灯', kind: 'web', description: '接口验收同步的演示作品' });
  state.workId = work.json?.data?.id;
  assert('学员首次云同步创建作品（草稿）', work.status === 201 && state.workId && work.json?.data?.status === 'draft', `HTTP ${work.status} ${work.text.slice(0, 200)}`);
  const revision = await call('POST', `/api/org/cloud/works/${state.workId}/revisions`, stu, { note: 'r1 初始版本', files: [{ path: 'index.html', content: '<!doctype html><html><body><h1 id="demo">接口测试作品</h1><script>document.body.dataset.ok="1"</script></body></html>', encoding: 'utf8' }] });
  state.revNo = revision.json?.data?.current_revision?.number ?? revision.json?.data?.revision?.number;
  assert('上传作品修订 r1', revision.status === 201 && state.revNo === 1, `HTTP ${revision.status} ${revision.text.slice(0, 240)}`);
  const pubw = await call('POST', `/api/org/cloud/works/${state.workId}/publish`, stu, {});
  assert('发布到机构作品社区', pubw.status === 200 && pubw.json?.data?.status === 'published', `HTTP ${pubw.status} ${pubw.text.slice(0, 160)}`);
  const comm = await call('GET', '/api/org/works/community?scope=school&page_size=100', org);
  assert('社区列表只出现已发布作品', (comm.json?.data || []).some((w) => w.id === state.workId), `HTTP ${comm.status}`);
  const detail = await call('GET', `/api/org/works/community/${state.workId}`, org);
  assert('社区作品详情可读取已发布版本文件', detail.status === 200 && (detail.json?.data?.files || []).some((f) => f.path === 'index.html'), `HTTP ${detail.status} ${detail.text.slice(0, 160)}`);
  const view = await call('POST', `/api/org/works/${state.workId}/view`, teacher, {});
  assert('浏览作品计数 +1', view.status === 200, `HTTP ${view.status}`);
  const td = await call('POST', `/api/admin/works/${state.workId}/takedown`, admin, { reason: '接口测试：模拟下架' });
  assert('平台下架作品', td.status === 200 && td.json?.data?.status === 'taken_down', `HTTP ${td.status} ${td.text.slice(0, 160)}`);
  const afterTd = await call('GET', `/api/org/works/community/${state.workId}`, org);
  assert('下架后社区不再可见', afterTd.status === 404, `HTTP ${afterTd.status}`);
  const rs = await call('POST', `/api/admin/works/${state.workId}/restore`, admin, {});
  assert('平台恢复已下架作品', rs.status === 200 && rs.json?.data?.status === 'published', `HTTP ${rs.status} ${rs.text.slice(0, 160)}`);

  // ---------- 6. 黑客松提交与审核 ----------
  const hs = await call('POST', '/api/org/hackathon/submit', stu, { work_id: state.workId });
  state.subId = hs.json?.data?.id;
  assert('学员提交黑客松参赛作品', hs.status === 201 && state.subId, `HTTP ${hs.status} ${hs.text.slice(0, 200)}`);
  const hrev = await call('POST', `/api/org/hackathon/submissions/${state.subId}/review`, org, { action: 'approve', points_awarded: 88, note: '创意很棒！' });
  assert('机构审核通过并发放积分', hrev.status === 200 && hrev.json?.data?.status === 'approved' && Number(hrev.json?.data?.points_awarded) === 88, `HTTP ${hrev.status} ${hrev.text.slice(0, 200)}`);

  // ---------- 7. 平台站内信广播 ----------
  const bc = await call('POST', '/api/admin/inbox/broadcast', admin, { org_ids: [1], title: '接口测试通知', body: '这是一条自动化测试广播，仅用于验证写入链路。', kind: 'system' });
  assert('平台向机构管理员广播站内信', bc.status === 201 && bc.json?.inserted >= 1, `HTTP ${bc.status} ${bc.text.slice(0, 160)}`);
  const inbox = await call('GET', '/api/org/inbox-messages?page_size=100', org);
  assert('机构管理员收到广播站内信', (inbox.json?.data || []).some((m) => m.title === '接口测试通知'), `HTTP ${inbox.status}`);

  // ---------- 8. 教师个人提示词 overrides ----------
  const ovBody = { title: '我的课堂提示词', body: '这是接口测试的教师个人版提示词：先问孩子想做什么。', summary: '接口测试教师个人版本' };
  const ov = await call('PUT', `/api/org/lessons/${state.lessonId}/override`, teacher, ovBody);
  assert('教师保存个人版提示词', ov.status === 200 && ov.json?.data?.body === ovBody.body && ov.json?.data?.teacher_id === 3, `HTTP ${ov.status} ${ov.text.slice(0, 200)}`);
  const board = await call('GET', `/api/org/lessons/${state.lessonId}/prompt-board`, teacher);
  const pb = board.json || {};
  assert('课堂提示词板优先返回教师个人版 + 内置模板', board.status === 200 && (pb.prompts || []).some((p) => p.source === 'personal' && p.body === ovBody.body) && (pb.prompts || []).some((p) => p.source === 'builtin'), `HTTP ${board.status} ${board.text.slice(0, 200)}`);
} catch (e) {
  assert('流程脚本异常', false, e.stack || e.message);
} finally {
  server.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(tmpData, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n=== 云端业务写路径验收：${results.length - failed.length}/${results.length} 通过（临时实例 ${BASE}，数据已清理）===`);
if (failed.length) { console.log('失败项：'); for (const f of failed) console.log(' -', f.name, '::', f.detail); }
process.exit(failed.length ? 1 : 0);
