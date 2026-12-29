// 平台管理端 /api/admin/*（平台超管）
import { rows, row, run, tx, now, insertRow, updateRow, parseJson, addPoints } from '../db.js';
import { guard, hashPassword, publicUser } from '../auth.js';
import { HttpError, registerCrud, boolInt } from '../crud.js';
import { payRechargeOrder } from '../billing.js';
import { publicProviderConfig, saveProviderConfig, saveModelBinding, testProviderConnection, discoverProviderModels, ensureProvider } from '../ai-provider.js';

export default async function adminRoutes(app, { db }) {
  const admin = guard(db, ['platform_admin']);
  ensureProvider(db);

  // ---------- 机构管理 ----------
  registerCrud(app, db, {
    base: '/api/admin/orgs', table: 'orgs', preHandler: admin, touch: true,
    allowed: ['name', 'code', 'contact', 'phone', 'region', 'address', 'status', 'plan', 'seats_teacher', 'seats_student', 'balance_points', 'contract_start', 'contract_end', 'notes'],
    filters: ['status', 'region', 'plan'], searchFields: ['name', 'code', 'contact', 'phone'],
    hooks: {
      async validate(data, req, existing) {
        if (!existing && !String(data.name || '').trim()) throw new HttpError(400, '请填写机构名称', 'invalid_name');
      },
      async afterCreate(org, req) {
        run(db, 'INSERT OR IGNORE INTO account_policies (org_id, unified_activation, updated_at) VALUES (?, 0, ?)', [org.id, now()]);
        run(db, 'INSERT OR IGNORE INTO hackathon_settings (org_id, season, reward_points, student_entry_enabled, status, updated_at) VALUES (?, ?, 100, 1, \'active\', ?)', [org.id, `${new Date().getFullYear()} 创意黑客松`, now()]);
        run(db, 'INSERT OR IGNORE INTO org_notify_settings (org_id, master_enabled, bound, updated_at) VALUES (?, 0, 0, ?)', [org.id, now()]);
        run(db, 'INSERT OR IGNORE INTO rate_limits (org_id, scope, max_per_minute, enabled, updated_at) VALUES (?, ?, 120, 1, ?)', [org.id, '课程访问', now()]);
        run(db, 'INSERT INTO billing_packages (org_id, name, monthly_points, monthly_price, features_json, sort, active, created_at) VALUES (?,?,?,?,?,?,1,?)', [org.id, '体验套餐', 1000, 0, JSON.stringify(['生图', '视频', '播客', '配音']), 1, now()]);
        const adminPhone = req.body?.admin_phone;
        if (adminPhone) {
          if (row(db, 'SELECT id FROM users WHERE phone = ?', [adminPhone])) throw new HttpError(409, '管理员手机号已存在', 'phone_taken');
          insertRow(db, 'users', { phone: adminPhone, name: req.body?.admin_name || `${org.name} 管理员`, role: 'org_admin', org_id: org.id, password_hash: hashPassword(req.body?.admin_password || '123456'), status: 'active', created_at: now() });
        }
      },
    },
  });

  app.post('/api/admin/orgs/:id/admins', { preHandler: admin }, async (req, reply) => {
    const org = row(db, 'SELECT * FROM orgs WHERE id = ?', [req.params.id]);
    if (!org) throw new HttpError(404, '机构不存在', 'not_found');
    const { phone, name, password = '123456' } = req.body || {};
    if (!/^1\d{10}$/.test(String(phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
    if (row(db, 'SELECT id FROM users WHERE phone = ?', [phone])) throw new HttpError(409, '该手机号已存在', 'phone_taken');
    const id = insertRow(db, 'users', { phone, name: name || `${org.name} 管理员`, role: 'org_admin', org_id: org.id, password_hash: hashPassword(password), status: 'active', created_at: now() });
    return reply.code(201).send({ data: publicUser(row(db, 'SELECT * FROM users WHERE id = ?', [id])) });
  });

  app.get('/api/admin/orgs/:id/summary', { preHandler: admin }, async (req) => {
    const org = row(db, 'SELECT * FROM orgs WHERE id = ?', [req.params.id]);
    if (!org) throw new HttpError(404, '机构不存在', 'not_found');
    const n = (sql, p = [req.params.id]) => Number(row(db, sql, p).n);
    return {
      data: {
        org,
        stats: {
          teachers: n("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'teacher' AND status NOT IN ('deleted')"),
          students: n("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'student' AND status NOT IN ('deleted')"),
          classes: n('SELECT COUNT(*) AS n FROM classes WHERE org_id = ?'),
          school_courses: n("SELECT COUNT(*) AS n FROM course_series WHERE org_id = ? AND source = 'school'"),
          published_works: n("SELECT COUNT(*) AS n FROM works WHERE org_id = ? AND status = 'published'"),
          usage_points: Number(row(db, 'SELECT COALESCE(SUM(points),0) AS n FROM usage_records WHERE org_id = ?', [req.params.id]).n),
        },
        ledger: rows(db, 'SELECT * FROM point_ledger WHERE org_id = ? ORDER BY id DESC LIMIT 10', [req.params.id]),
      },
    };
  });

  // ---------- 平台用户 / 管理员 / 登录日志 ----------
  registerCrud(app, db, {
    base: '/api/admin/users', table: 'users', preHandler: admin,
    allowed: ['phone', 'name', 'role', 'org_id', 'status', 'package_id', 'package_expire_at', 'valid_until', 'deleted_at'],
    filters: ['role', 'org_id', 'status'], searchFields: ['phone', 'name'], order: 'id DESC',
    hooks: {
      async beforeCreate(data, req) {
        const b = req.body || {};
        if (!/^1\d{10}$/.test(String(b.phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
        if (!b.name) throw new HttpError(400, '请填写姓名', 'invalid_name');
        if (!['platform_admin', 'org_admin', 'teacher', 'student'].includes(b.role)) throw new HttpError(400, '角色不合法', 'invalid_role');
        if (['org_admin', 'teacher', 'student'].includes(b.role) && !b.org_id) throw new HttpError(400, '该角色必须归属机构', 'org_required');
        if (row(db, 'SELECT id FROM users WHERE phone = ?', [b.phone])) throw new HttpError(409, '手机号已存在', 'phone_taken');
        data.password_hash = hashPassword(String(b.password || '123456'));
        data.role = b.role; data.status = b.status || 'active'; data.org_id = b.org_id || null; data.created_at = now();
        return data;
      },
      async beforeUpdate(data, req, existing) {
        const b = req.body || {};
        if (existing.id === req.user.id) {
          if (data.status && data.status !== 'active') throw new HttpError(400, '不能停用自己的平台管理员账号', 'self_lock');
          if (data.role && data.role !== 'platform_admin') throw new HttpError(400, '不能修改自己的平台管理员角色', 'self_lock');
        }
        if (b.password) data.password_hash = hashPassword(String(b.password));
        if (data.status && ['disabled', 'deleted'].includes(data.status)) data.token_version = Number(existing.token_version || 0) + 1;
        return data;
      },
    },
  });
  // 以上通用 CRUD 响应会带 password_hash，下面统一在序列化层删除（preSerialization 见 app.js）

  registerCrud(app, db, {
    base: '/api/admin/login-logs', table: 'login_logs', preHandler: admin, readOnly: true,
    filters: ['result', 'role', 'org_id'], searchFields: ['phone', 'ip', 'reason'], order: 'id DESC',
  });

  registerCrud(app, db, {
    base: '/api/admin/ai-models', table: 'ai_models', preHandler: admin,
    allowed: ['name', 'provider', 'base_url', 'modality', 'input_price', 'output_price', 'price_per_call', 'currency', 'enabled', 'is_default'],
    filters: ['modality', 'enabled', 'provider'], searchFields: ['name', 'provider'], order: 'id ASC',
    hooks: {
      async afterUpdate(updated) { if (updated.is_default) run(db, "UPDATE ai_models SET is_default = 0 WHERE id <> ? AND modality = ?", [updated.id, updated.modality]); },
      async afterCreate(created) { if (created.is_default) run(db, "UPDATE ai_models SET is_default = 0 WHERE id <> ? AND modality = ?", [created.id, created.modality]); },
    },
  });

  // ---------- 真实大模型供应商（DeepSeek / 豆包）配置 ----------
  // API Key 只接受写入；GET 永远只返回是否已配置与末四位提示。
  app.get('/api/admin/ai-provider', { preHandler: admin }, async () => ({ data: publicProviderConfig(db) }));
  app.put('/api/admin/ai-provider', { preHandler: admin }, async (req) => ({ data: saveProviderConfig(db, req.body || {}) }));
  app.post('/api/admin/ai-provider/test', { preHandler: admin }, async (req) => ({ data: await testProviderConnection(db, req.body?.provider) }));
  // 输入 Key 自动获取模型：只返回目录与建议映射，不落库、不记 Key。
  app.post('/api/admin/ai-provider/discover', { preHandler: admin }, async (req) => ({ data: await discoverProviderModels(db, req.body || {}) }));
  // 每个模型行直接保存真实供应商/上游模型；识别出的 Key 加密保存，空 Key 沿用同供应商已存凭据。
  app.put('/api/admin/ai-models/:id/integration', { preHandler: admin }, async (req) => ({ data: saveModelBinding(db, { ...(req.body || {}), id: req.params.id }) }));

  // ---------- 平台设置（计费系数 / 短信 / 支付模式等） ----------
  app.get('/api/admin/settings', { preHandler: admin }, async () => {
    const out = {};
    for (const r of rows(db, 'SELECT * FROM platform_settings')) out[r.key] = parseJson(r.value_json, null);
    return { data: out };
  });
  app.put('/api/admin/settings', { preHandler: admin }, async (req) => {
    const body = req.body || {};
    const data = body.settings && typeof body.settings === 'object' ? body.settings : body;
    for (const [k, v] of Object.entries(data)) {
      // ai.mode 由供应商配置（API Key / 启用状态）决定，禁止从通用设置绕过；密钥类字段也不能落明文。
      if (k === 'ai.mode' || /(api[_-]?key|secret|token)/i.test(k)) continue;
      run(db, `INSERT INTO platform_settings (key, value_json, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`, [k, JSON.stringify(v), now()]);
    }
    const out = {}; for (const r of rows(db, 'SELECT * FROM platform_settings')) out[r.key] = parseJson(r.value_json, null);
    return { data: out };
  });

  // ---------- 平台概览 ----------
  app.get('/api/admin/overview', { preHandler: admin }, async () => {
    const one = (sql, p = []) => row(db, sql, p);
    const usage = one('SELECT COALESCE(SUM(points),0) AS points, COUNT(*) AS calls FROM usage_records');
    return {
      data: {
        orgs: one("SELECT COUNT(*) AS total, SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active FROM orgs"),
        users: { total: one("SELECT COUNT(*) AS n FROM users WHERE status <> 'deleted'").n, ...Object.fromEntries(rows(db, "SELECT role, COUNT(*) AS n FROM users WHERE status <> 'deleted' GROUP BY role").map(r => [r.role, r.n])) },
        classes: one('SELECT COUNT(*) AS n FROM classes').n,
        courses: one('SELECT COUNT(*) AS n FROM course_series').n,
        plaza_pending: one("SELECT COUNT(*) AS n FROM course_series WHERE plaza_status = 'pending'").n,
        works: one("SELECT COUNT(*) AS n FROM works WHERE status = 'published'").n,
        hackathon_pending: one("SELECT COUNT(*) AS n FROM hackathon_submissions WHERE status = 'pending'").n,
        points: { balance_total: one('SELECT COALESCE(SUM(balance_points),0) AS n FROM orgs').n, usage_points: usage.points, calls: usage.calls, recharge_total: one("SELECT COALESCE(SUM(amount),0) AS n FROM recharge_orders WHERE status='paid'").n },
        logins_today: one("SELECT COUNT(*) AS n FROM login_logs WHERE result='success' AND date(created_at) = date('now')").n,
        recent_logins: rows(db, 'SELECT * FROM login_logs ORDER BY id DESC LIMIT 8'),
      },
    };
  });

  // ---------- 平台作品库 / 下架 ----------
  registerCrud(app, db, {
    base: '/api/admin/works', table: 'works', preHandler: admin, readOnly: true,
    filters: ['status', 'kind', 'org_id'], searchFields: ['title', 'description'], order: 'id DESC',
  });
  app.post('/api/admin/works/:id/takedown', { preHandler: admin }, async (req) => {
    const w = row(db, 'SELECT * FROM works WHERE id = ?', [req.params.id]);
    if (!w) throw new HttpError(404, '作品不存在', 'not_found');
    if (w.status !== 'published') throw new HttpError(409, '仅已发布作品可下架', 'invalid_state');
    run(db, "UPDATE works SET status = 'taken_down', takedown_reason = ?, updated_at = ? WHERE id = ?", [req.body?.reason || '平台审核下架', now(), w.id]);
    return { data: row(db, 'SELECT * FROM works WHERE id = ?', [w.id]) };
  });
  app.post('/api/admin/works/:id/restore', { preHandler: admin }, async (req) => {
    const w = row(db, 'SELECT * FROM works WHERE id = ?', [req.params.id]);
    if (!w) throw new HttpError(404, '作品不存在', 'not_found');
    if (w.status !== 'taken_down') throw new HttpError(409, '仅已下架作品可恢复', 'invalid_state');
    run(db, "UPDATE works SET status = 'published', takedown_reason = NULL, updated_at = ? WHERE id = ?", [now(), w.id]);
    return { data: row(db, 'SELECT * FROM works WHERE id = ?', [w.id]) };
  });

  // ---------- 黑客松审核 ----------
  registerCrud(app, db, {
    base: '/api/admin/hackathon-submissions', table: 'hackathon_submissions', preHandler: admin, readOnly: true,
    filters: ['status', 'org_id'], searchFields: ['title'], order: 'id DESC',
  });
  app.post('/api/admin/hackathon-submissions/:id/review', { preHandler: admin }, async (req) => {
    const s = row(db, 'SELECT * FROM hackathon_submissions WHERE id = ?', [req.params.id]);
    if (!s) throw new HttpError(404, '提交记录不存在', 'not_found');
    if (s.status !== 'pending') throw new HttpError(409, '该提交已审核', 'already_reviewed');
    const action = req.body?.action;
    if (!['approve', 'reject'].includes(action)) throw new HttpError(400, 'action 仅支持 approve / reject', 'invalid_action');
    tx(db, () => {
      let points = 0;
      if (action === 'approve') {
        const setting = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [s.org_id]);
        points = Number(req.body?.points_awarded ?? setting?.reward_points ?? 0);
        if (points > 0) addPoints(db, s.org_id, { userId: s.user_id, kind: 'hackathon_reward', points, note: `黑客松获奖：${s.title}`, refType: 'hackathon_submission', refId: s.id });
      }
      run(db, 'UPDATE hackathon_submissions SET status = ?, review_note = ?, points_awarded = ?, reviewed_at = ? WHERE id = ?', [action === 'approve' ? 'approved' : 'rejected', req.body?.note || '', points, now(), s.id]);
    });
    return { data: row(db, 'SELECT * FROM hackathon_submissions WHERE id = ?', [s.id]) };
  });

  // ---------- 通用经营资源 ----------
  registerCrud(app, db, { base: '/api/admin/creative-materials', table: 'creative_materials', preHandler: admin, allowed: ['org_id', 'category_id', 'title', 'type', 'url', 'cover', 'tags', 'status', 'downloads'], filters: ['status', 'type', 'category_id', 'org_id'], searchFields: ['title'], touch: true });
  registerCrud(app, db, { base: '/api/admin/material-categories', table: 'material_categories', preHandler: admin, allowed: ['name', 'sort'], searchFields: ['name'], order: 'sort ASC, id ASC' });
  registerCrud(app, db, { base: '/api/admin/promo-materials', table: 'promo_materials', preHandler: admin, allowed: ['org_id', 'title', 'usage', 'cover', 'description', 'url', 'sort', 'downloads', 'status'], filters: ['status', 'org_id'], searchFields: ['title', 'usage'], order: 'sort ASC, id ASC', touch: true });
  registerCrud(app, db, { base: '/api/admin/knowledge-bases', table: 'knowledge_bases', preHandler: admin, allowed: ['org_id', 'name', 'description', 'doc_count', 'status'], filters: ['status', 'org_id'], searchFields: ['name'], touch: true });
  registerCrud(app, db, { base: '/api/admin/knowledge-docs', table: 'knowledge_docs', preHandler: admin, allowed: ['kb_id', 'title', 'content'], filters: ['kb_id'], searchFields: ['title'], order: 'id DESC' });
  registerCrud(app, db, { base: '/api/admin/teacher-trainings', table: 'teacher_trainings', preHandler: admin, allowed: ['org_id', 'title', 'description', 'cover', 'minutes', 'status', 'created_by'], filters: ['status', 'org_id'], searchFields: ['title'], touch: true });
  registerCrud(app, db, { base: '/api/admin/training-lessons', table: 'training_lessons', preHandler: admin, allowed: ['training_id', 'position', 'title', 'summary', 'minutes', 'resource_url'], filters: ['training_id'], searchFields: ['title'], order: 'position ASC, id ASC' });
  registerCrud(app, db, { base: '/api/admin/mcp-connectors', table: 'mcp_connectors', preHandler: admin, allowed: ['name', 'description', 'category', 'transport', 'endpoint', 'enabled'], filters: ['category', 'enabled'], searchFields: ['name', 'description'], order: 'id ASC' });
  registerCrud(app, db, { base: '/api/admin/mp-visitors', table: 'mp_visitors', preHandler: admin, readOnly: true, filters: ['city'], searchFields: ['nickname', 'city'], order: 'id DESC' });
  registerCrud(app, db, { base: '/api/admin/access-events', table: 'access_events', preHandler: admin, readOnly: true, filters: ['kind', 'org_id', 'region'], searchFields: ['detail', 'ip'], order: 'id DESC' });
  registerCrud(app, db, { base: '/api/admin/rate-limits', table: 'rate_limits', preHandler: admin, allowed: ['org_id', 'scope', 'max_per_minute', 'enabled'], filters: ['org_id', 'enabled'], searchFields: ['scope'], touch: true });
  registerCrud(app, db, { base: '/api/admin/usage-records', table: 'usage_records', preHandler: admin, readOnly: true, filters: ['org_id', 'modality', 'model'], order: 'id DESC' });
  registerCrud(app, db, { base: '/api/admin/student-orders', table: 'student_orders', preHandler: admin, readOnly: true, filters: ['org_id', 'status', 'kind'], searchFields: ['note'], order: 'id DESC' });
  registerCrud(app, db, { base: '/api/admin/billing-packages', table: 'billing_packages', preHandler: admin, allowed: ['org_id', 'name', 'monthly_points', 'monthly_price', 'features_json', 'sort', 'active'], filters: ['org_id', 'active'], searchFields: ['name'], order: 'sort ASC, id ASC' });
  // hackathon_settings 以 org_id 为主键（没有 id 列），不能用通用 CRUD 的 /:id 与 ORDER BY id
  app.get('/api/admin/hackathon-settings', { preHandler: admin }, async (req) => {
    const orgId = req.query?.org_id ? Number(req.query.org_id) : null;
    const list = orgId
      ? rows(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId])
      : rows(db, 'SELECT * FROM hackathon_settings ORDER BY org_id ASC');
    return { data: list };
  });
  app.put('/api/admin/hackathon-settings/:orgId', { preHandler: admin }, async (req) => {
    const orgId = Number(req.params.orgId);
    const s = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]);
    if (!s) throw new HttpError(404, '该机构尚未开启黑客松设置', 'not_found');
    const b = req.body || {};
    run(db, 'UPDATE hackathon_settings SET season = ?, reward_points = ?, student_entry_enabled = ?, status = ?, updated_at = ? WHERE org_id = ?', [
      b.season ?? s.season, Math.max(0, Number(b.reward_points ?? s.reward_points) || 0),
      b.student_entry_enabled === undefined ? s.student_entry_enabled : boolInt(b.student_entry_enabled), b.status ?? s.status, now(), orgId,
    ]);
    return { data: row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]) };
  });

  registerCrud(app, db, {
    base: '/api/admin/recharge-orders', table: 'recharge_orders', preHandler: admin, readOnly: true,
    filters: ['status', 'org_id', 'pay_method'], searchFields: ['out_trade_no'], order: 'id DESC',
  });
  app.post('/api/admin/recharge-orders/:id/pay-simulate', { preHandler: admin }, async (req) => {
    return { data: payRechargeOrder(db, req.params.id) };
  });

  // ---------- 站内信（平台广播） ----------
  registerCrud(app, db, { base: '/api/admin/inbox-messages', table: 'inbox_messages', preHandler: admin, allowed: ['user_id', 'org_id', 'title', 'body', 'kind', 'read_at'], filters: ['org_id', 'kind', 'user_id'], searchFields: ['title', 'body'], order: 'id DESC' });
  app.post('/api/admin/inbox/broadcast', { preHandler: admin }, async (req, reply) => {
    const { org_ids, title, body, kind = 'system' } = req.body || {};
    if (!title || !body) throw new HttpError(400, '标题与正文不能为空', 'invalid_message');
    const targets = Array.isArray(org_ids) && org_ids.length ? org_ids.map(Number) : rows(db, "SELECT id FROM orgs WHERE status = 'active'").map(o => o.id);
    let inserted = 0;
    tx(db, () => {
      for (const oid of targets) {
        const admins = rows(db, "SELECT id FROM users WHERE org_id = ? AND role = 'org_admin' AND status = 'active'", [oid]);
        for (const a of admins) { insertRow(db, 'inbox_messages', { user_id: a.id, org_id: oid, title, body, kind, created_at: now() }); inserted++; }
      }
    });
    return reply.code(201).send({ inserted, org_ids: targets });
  });

  // ---------- 用量聚合 ----------
  app.get('/api/admin/usage/overview', { preHandler: admin }, async () => {
    return {
      data: {
        totals: row(db, 'SELECT COUNT(*) AS calls, COALESCE(SUM(points),0) AS points, COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, COALESCE(SUM(upstream_cost),0) AS upstream_cost FROM usage_records'),
        by_modality: rows(db, 'SELECT modality, COUNT(*) AS calls, COALESCE(SUM(points),0) AS points FROM usage_records GROUP BY modality'),
        by_org: rows(db, 'SELECT u.org_id, o.name AS org_name, COUNT(*) AS calls, COALESCE(SUM(u.points),0) AS points FROM usage_records u LEFT JOIN orgs o ON o.id = u.org_id GROUP BY u.org_id ORDER BY points DESC'),
      },
    };
  });
}
