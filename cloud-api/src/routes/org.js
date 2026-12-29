// 机构工作台 /api/org/*：班级、账号、开通、充值、用量、培训、物料、站内信、提醒、黑客松、课堂
import crypto from 'node:crypto';
import { rows, row, run, tx, now, insertRow, updateRow, parseJson, pick, addPoints } from '../db.js';
import { guard, hashPassword, publicUser } from '../auth.js';
import { HttpError, registerCrud } from '../crud.js';
import { auditAction } from '../permissions.js';
import { payRechargeOrder, activateStudentOrder, validateOrderScope } from '../billing.js';

const COURSE_KINDS = ['web', 'game', 'python', 'cpp', 'arduino', 'microbit', 'image', 'video', 'audio', 'doc'];

export default async function orgRoutes(app, { db }) {
  const orgAdmin = guard(db, ['org_admin']);
  const orgStaff = guard(db, ['org_admin', 'teacher']);
  const orgAny = guard(db, ['org_admin', 'teacher', 'student']);
  const audit = (req, action, type, id, detail = {}) => auditAction(db, req, { action, target_type: type, target_id: id, org_id: Number(req.user.org_id), detail, result: 'success' });
  const accountTarget = (req, u) => { if (!['teacher','student'].includes(u.role) || Number(u.id) === Number(req.user.id)) throw new HttpError(403, '仅可管理本机构教师及学员账号', 'forbidden'); };
  const checkAccountPackage = (req, id) => { if (id != null && !row(db, 'SELECT id FROM billing_packages WHERE id = ? AND org_id = ?', [id, req.user.org_id])) throw new HttpError(400, '积分套餐不存在', 'invalid_package'); };
  const validAccountStatus = (s) => { if (s !== undefined && !['active','disabled','deleted'].includes(s)) throw new HttpError(400,'账号状态不合法','invalid_status'); };
  const checkRoleChange = (u, role) => {
    if (role === undefined || u.role === role) return;
    if (row(db, 'SELECT id FROM classes WHERE teacher_id = ? LIMIT 1', [u.id]) || row(db,'SELECT id FROM class_members WHERE user_id = ? LIMIT 1',[u.id]) || row(db,"SELECT id FROM meetings WHERE opened_by = ? AND state='live' LIMIT 1",[u.id])) throw new HttpError(409,'请先解除现有班级或授课关系再修改角色','role_in_use');
  };
  const ownClassWork = (alias='w') => `(${alias}.user_id = ? OR EXISTS (SELECT 1 FROM classes tc JOIN class_members cm ON cm.class_id=tc.id AND cm.user_id=${alias}.user_id WHERE tc.id=${alias}.class_id AND tc.org_id=${alias}.org_id AND tc.teacher_id=?))`;
  const requireOrg = (req) => { if (!req.user.org_id) throw new HttpError(403, '账号未归属机构', 'no_org'); return Number(req.user.org_id); };
  const staffWrap = (h) => async (req, reply) => { requireOrg(req); return h(req, reply); };
  const anyWrap = (h) => async (req, reply) => { requireOrg(req); return h(req, reply); };

  // ======================= 积分套餐 =======================
  registerCrud(app, db, {
    base: '/api/org/billing-packages', table: 'billing_packages', preHandler: guard(db,['org_admin'],['billing.manage']), scope: 'org', atomic:true,
    allowed: ['name', 'monthly_points', 'monthly_price', 'features_json', 'sort', 'active'], filters: ['active'], searchFields: ['name'], order: 'sort ASC, id ASC',
    hooks: {
      validate(data, req, existing) {
        const name = data.name ?? existing?.name;
        if (!name) throw new HttpError(400, '请填写套餐名称', 'invalid_name');
        if (data.monthly_points !== undefined && Number(data.monthly_points) < 0) throw new HttpError(400, '月积分不能为负', 'invalid_points');
        if (data.monthly_price !== undefined && Number(data.monthly_price) < 0) throw new HttpError(400, '月价不能为负', 'invalid_price');
      },
      beforeCreate(data) { data.created_at = now(); return data; },
      beforeDelete(existing) { if(row(db,'SELECT id FROM users WHERE package_id=? LIMIT 1',[existing.id]) || row(db,'SELECT id FROM classes WHERE package_id=? LIMIT 1',[existing.id]) || row(db,'SELECT id FROM student_orders WHERE package_id=? LIMIT 1',[existing.id])) throw new HttpError(409,'套餐已有账号、班级或订单关联，请停用而非删除','package_in_use'); },
      afterCreate(v,req) { audit(req,'billing.package.create','billing_package',v.id); },
      afterUpdate(v,req) { audit(req,'billing.package.update','billing_package',v.id); },
      afterDelete(v,req) { audit(req,'billing.package.delete','billing_package',v.id); },
    },
  });

  // ======================= 机构账号（老师 / 学员 / 回收站） =======================
  registerCrud(app, db, {
    base: '/api/org/accounts', table: 'users', preHandler: guard(db,['org_admin'],['account.manage']), scope: 'org', atomic: true,
    allowed: ['name', 'phone', 'role', 'status', 'package_id', 'package_expire_at', 'valid_until'],
    filters: ['role', 'status', 'package_id'], searchFields: ['name', 'phone'], order: 'id DESC',
    softDelete: () => ({ status: 'deleted', deleted_at: now() }),
    hooks: {
      where(req) {
        const scope = "role IN ('teacher','student')";
        return { sql: scope + (!req.query.status && !req.query.include_deleted ? " AND status <> 'deleted'" : ''), params: [] };
      },
      assertTarget: accountTarget,
      beforeCreate(data, req) {
        const b = req.body || {};
        if (!String(b.name || '').trim()) throw new HttpError(400, '请填写姓名', 'invalid_name');
        if (!/^1\d{10}$/.test(String(b.phone || ''))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
        if (!['teacher', 'student'].includes(b.role)) throw new HttpError(400, '只能开通老师或学员账号', 'invalid_role');
        if (row(db, 'SELECT id FROM users WHERE phone = ?', [b.phone])) throw new HttpError(409, '该手机号已存在', 'phone_taken');
        if(b.org_id!==undefined && Number(b.org_id)!==Number(req.user.org_id)) throw new HttpError(403,'不能指定其他机构','forbidden');
        validAccountStatus(b.status); checkAccountPackage(req,b.package_id);
        data.password_hash = hashPassword(String(b.password || '123456'));
        data.role = b.role; data.status = b.status && b.status !== 'deleted' ? b.status : 'active'; data.created_at = now();
        data.org_id = Number(req.user.org_id);
        return data;
      },
      beforeUpdate(data, req, existing) {
        accountTarget(req,existing);
        const b = req.body || {};
        if(b.org_id!==undefined && Number(b.org_id)!==Number(req.user.org_id)) throw new HttpError(403,'不能更换机构归属','forbidden');
        if (data.role !== undefined && !['teacher', 'student'].includes(data.role)) throw new HttpError(400, '不能在该入口修改为管理角色', 'invalid_role');
        if (data.phone !== undefined) {
          if (!/^1\d{10}$/.test(String(data.phone))) throw new HttpError(400, '手机号格式不正确', 'invalid_phone');
          if (row(db, 'SELECT id FROM users WHERE phone = ? AND id <> ?', [data.phone, existing.id])) throw new HttpError(409, '该手机号已存在', 'phone_taken');
        }
        checkAccountPackage(req,data.package_id); validAccountStatus(data.status); checkRoleChange(existing,data.role);
        if (b.password) data.password_hash = hashPassword(String(b.password));
        if (b.password || ['role','phone','status','valid_until'].some(k => data[k] !== undefined && data[k] !== existing[k])) data.token_version = Number(existing.token_version || 0) + 1;
        if (data.status === 'active') data.deleted_at = null;
        if (data.status === 'deleted') data.deleted_at = now();
        return data;
      },
      beforeDelete(existing, req) {
        accountTarget(req,existing);
        run(db, 'UPDATE users SET token_version = token_version + 1 WHERE id = ?', [existing.id]);
      },
      afterCreate(u, req) { audit(req,'account.create','user',u.id,{role:u.role}); },
      afterUpdate(u, req) { audit(req,'account.update','user',u.id,{role:u.role,status:u.status}); },
      afterDelete(u, req) { audit(req,'account.delete','user',u.id); },
    },
  });

  // 回收站恢复
  app.post('/api/org/accounts/:id/restore', { preHandler: guard(db,['org_admin'],'account.manage') }, staffWrap(async (req) => {
    const uid = req.params.id;
    const u = row(db, 'SELECT * FROM users WHERE id = ? AND org_id = ?', [uid, req.user.org_id]);
    if (!u) throw new HttpError(404, '账号不存在', 'not_found');
    accountTarget(req,u);
    if (u.status !== 'deleted') throw new HttpError(409, '账号不在回收站', 'not_deleted');
    tx(db,()=>{run(db, "UPDATE users SET status = 'active', deleted_at = NULL, token_version=token_version+1 WHERE id = ?", [uid]); audit(req,'account.restore','user',u.id);});
    return { data: publicUser(row(db, 'SELECT * FROM users WHERE id = ?', [uid])) };
  }));

  // 开通 / 续期（老师或学员）
  app.post('/api/org/accounts/:id/activate', { preHandler: guard(db,['org_admin'],'account.manage') }, staffWrap(async (req) => {
    const orgId = requireOrg(req);
    const stu = row(db, 'SELECT * FROM users WHERE id = ? AND org_id = ?', [req.params.id, orgId]);
    if (!stu) throw new HttpError(404, '账号不存在', 'not_found');
    accountTarget(req,stu);
    if (stu.status === 'deleted') throw new HttpError(409,'已删除账号不能开通','invalid_state');
    const b = req.body || {};
    const pkg = b.package_id ? row(db, 'SELECT * FROM billing_packages WHERE id = ? AND org_id = ?', [b.package_id, orgId]) : null;
    if (b.package_id && !pkg) throw new HttpError(400, '积分套餐不存在', 'invalid_package');
    const months = Math.max(1, Math.min(36, Number(b.months) || 1));
    const amount = b.amount !== undefined ? Number(b.amount) : (pkg ? Number(pkg.monthly_price) * months : 0);
    if(!Number.isFinite(amount)||amount<0) throw new HttpError(400,'金额不合法','invalid_amount');
    const scope = validateOrderScope(db,orgId,b.scope || {});
    let orderId, res;
    tx(db, () => {
      orderId = insertRow(db, 'student_orders', { org_id: orgId, student_id: stu.id, package_id: pkg?.id ?? null, kind: b.kind === 'booster' ? 'booster' : 'package', months, amount, status: 'draft', scope_json: JSON.stringify(scope), note: b.note || '账号开通', created_at: now() });
      res=activateStudentOrder(db,orderId,{withinTransaction:true}); audit(req,'account.activate','user',stu.id,{order_id:orderId});
    });
    return { data: { order: res.order, granted_points: res.granted_points || 0, account: publicUser(row(db, 'SELECT * FROM users WHERE id = ?', [stu.id])) } };
  }));

  // ======================= 学员开通订单 =======================
  const decorateOrder = (o) => ({ ...o, student_name: o.student_name, class_name: o.class_name });
  app.get('/api/org/student-orders', { preHandler: guard(db,['org_admin'],'billing.read') }, staffWrap(async (req) => {
    const orgId = requireOrg(req); const q = req.query || {};
    const where = ['o.org_id = ?']; const params = [orgId];
    if (q.status && q.status !== 'all') { where.push('o.status = ?'); params.push(q.status); }
    if (q.student_id) { where.push('o.student_id = ?'); params.push(Number(q.student_id)); }
    if (q.kind && q.kind !== 'all') { where.push('o.kind = ?'); params.push(q.kind); }
    if (q.q) { where.push('(u.name LIKE ? OR u.phone LIKE ?)'); params.push(`%${q.q}%`, `%${q.q}%`); }
    const list = rows(db, `SELECT o.*, u.name AS student_name, p.name AS package_name FROM student_orders o LEFT JOIN users u ON u.id=o.student_id AND u.org_id=o.org_id LEFT JOIN billing_packages p ON p.id=o.package_id AND p.org_id=o.org_id WHERE ${where.join(' AND ')} ORDER BY o.id DESC LIMIT 500`, params);
    const policy = row(db, 'SELECT * FROM account_policies WHERE org_id = ?', [orgId]);
    return { data: list.map(decorateOrder), total: list.length, policy: policy || { org_id: orgId, unified_activation: 0 } };
  }));

  app.post('/api/org/student-orders', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req, reply) => {
    const orgId = requireOrg(req); const b = req.body || {};
    const firstStudent=b.student_id ?? (Array.isArray(b.student_ids)?b.student_ids[0]:null);
    const stu = row(db, 'SELECT * FROM users WHERE id = ? AND org_id = ?', [firstStudent, orgId]);
    if (!stu || stu.role !== 'student' || stu.status==='deleted') throw new HttpError(400, '请选择本机构的学员', 'invalid_student');
    const pkg = row(db, 'SELECT * FROM billing_packages WHERE id = ? AND org_id = ?', [b.package_id, orgId]);
    if (!pkg) throw new HttpError(400, '请选择积分套餐', 'invalid_package');
    const months = Math.max(1, Math.min(36, Number(b.months) || 1));
    const kind = ['package', 'booster', 'combo'].includes(b.kind) ? b.kind : 'package';
    const amount = b.amount !== undefined ? Number(b.amount) : Number(pkg.monthly_price) * months;
    if(!Number.isFinite(amount)||amount<0) throw new HttpError(400,'金额不合法','invalid_amount');
    const policy = row(db, 'SELECT * FROM account_policies WHERE org_id = ?', [orgId]);
    const unified = Number(policy?.unified_activation || 0) === 1;
    const note = b.note || '';
    // 所选范围：兼容 scope 为 {class_id} 或 {class_ids:[]}；统一开通开启时并入班级（若指定）
    const scope = validateOrderScope(db,orgId,b.scope || {});
    const ids_inserted = tx(db, () => {
      const targets = [...new Set(Array.isArray(b.student_ids) && b.student_ids.length ? b.student_ids.map(Number) : [stu.id])];
      const out = [];
      for (const sid of targets) {
        const s = row(db, 'SELECT * FROM users WHERE id = ? AND org_id = ?', [sid, orgId]);
        if (!s || s.role !== 'student' || s.status === 'deleted') throw new HttpError(400, '所选学员不合法', 'invalid_student');
        if (unified && s.status !== 'active') throw new HttpError(409,'仅启用学员可加入班级','invalid_state');
        if (unified) for(const classId of (scope.class_ids || (scope.class_id ? [scope.class_id] : []))) { run(db, 'INSERT OR IGNORE INTO class_members (class_id, user_id, joined_at) VALUES (?,?,?)', [classId, sid, now()]); run(db, 'UPDATE classes SET revision=revision+1,updated_at=? WHERE id=?',[now(),classId]); }
        const oid = insertRow(db, 'student_orders', { org_id: orgId, student_id: sid, package_id: pkg.id, kind, months, amount, status: unified ? 'paid' : 'draft', scope_json: JSON.stringify(scope), note: note || (unified ? '统一开通' : ''), created_at: now() });
        if (unified) activateStudentOrder(db, oid,{withinTransaction:true});
        audit(req,'student_order.create','student_order',oid,{student_id:sid,unified});
        out.push(oid);
      }
      return out;
    });
    if (!ids_inserted.length) throw new HttpError(400, '没有有效的学员', 'invalid_student');
    const list = rows(db, `SELECT o.*, u.name AS student_name, p.name AS package_name FROM student_orders o LEFT JOIN users u ON u.id=o.student_id AND u.org_id=o.org_id LEFT JOIN billing_packages p ON p.id=o.package_id AND p.org_id=o.org_id WHERE o.id IN (${ids_inserted.map(() => '?').join(',')}) ORDER BY o.id`, ids_inserted);
    return reply.code(201).send({ data: list[0], orders: list, unified_activation: unified });
  }));

  const loadOrgOrder = (req, id) => {
    const orgId = requireOrg(req);
    const o = row(db, 'SELECT * FROM student_orders WHERE id = ? AND org_id = ?', [id, orgId]);
    if (!o) throw new HttpError(404, '开通订单不存在', 'not_found');
    return o;
  };
  app.post('/api/org/student-orders/:id/activate', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req) => {
    const o = loadOrgOrder(req, req.params.id);
    return { data: tx(db,()=>{const out=activateStudentOrder(db,o.id,{withinTransaction:true}); if(!out.idempotent) audit(req,'student_order.activate','student_order',o.id); return out;}) };
  }));
  app.post('/api/org/student-orders/:id/cancel', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req) => {
    const o = loadOrgOrder(req, req.params.id);
    if (o.status === 'activated') throw new HttpError(409, '已开通的订单不能取消', 'invalid_state');
    if (o.status === 'void') return { data: o };
    tx(db,()=>{run(db, "UPDATE student_orders SET status = 'void' WHERE id = ?", [o.id]);audit(req,'student_order.cancel','student_order',o.id);});
    return { data: row(db, 'SELECT * FROM student_orders WHERE id = ?', [o.id]) };
  }));
  app.delete('/api/org/student-orders/:id', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req) => {
    const o = loadOrgOrder(req, req.params.id);
    if (!['draft', 'void'].includes(o.status)) throw new HttpError(409, '仅草稿或已作废订单可删除', 'invalid_state');
    tx(db,()=>{run(db, 'DELETE FROM student_orders WHERE id = ?', [o.id]);audit(req,'student_order.delete','student_order',o.id);});
    return { ok: true };
  }));
  app.get('/api/org/student-orders/export.csv', { preHandler: guard(db,['org_admin'],'billing.read') }, staffWrap(async (req, reply) => {
    const orgId = requireOrg(req);
    const list = rows(db, 'SELECT o.id, u.name AS student_name, u.phone, p.name AS package_name, o.kind, o.months, o.amount, o.status, o.note, o.created_at, o.activated_at FROM student_orders o LEFT JOIN users u ON u.id=o.student_id AND u.org_id=o.org_id LEFT JOIN billing_packages p ON p.id=o.package_id AND p.org_id=o.org_id WHERE o.org_id = ? ORDER BY o.id DESC', [orgId]);
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['订单号', '学员', '手机号', '套餐', '类型', '月数', '金额', '状态', '备注', '创建时间', '开通时间'];
    const csv = '\ufeff' + [header.map(esc).join(','), ...list.map(r => [r.id, r.student_name, r.phone, r.package_name, r.kind, r.months, r.amount, r.status, r.note, r.created_at, r.activated_at].map(esc).join(','))].join('\r\n');
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="student-orders.csv"');
    return csv;
  }));

  app.put('/api/org/account-policies/activation', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req) => {
    const orgId = requireOrg(req);
    const unified = req.body?.unified_activation ? 1 : 0;
    tx(db,()=>{run(db, `INSERT INTO account_policies (org_id, unified_activation, updated_at) VALUES (?,?,?)
      ON CONFLICT(org_id) DO UPDATE SET unified_activation=excluded.unified_activation, updated_at=excluded.updated_at`, [orgId, unified, now()]);audit(req,'account.policy','org',orgId);});
    return { data: row(db, 'SELECT * FROM account_policies WHERE org_id = ?', [orgId]) };
  }));

  // ======================= 在线充值（模拟支付回调，幂等） =======================
  app.get('/api/org/recharge-orders', { preHandler: guard(db,['org_admin'],'billing.read') }, staffWrap(async (req) => {
    const orgId = requireOrg(req);
    return { data: rows(db, 'SELECT * FROM recharge_orders WHERE org_id = ? ORDER BY id DESC LIMIT 200', [orgId]) };
  }));
  app.post('/api/org/recharge-orders', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req, reply) => {
    const orgId = requireOrg(req); const b = req.body || {};
    const amount = Number(b.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, '充值金额必须大于 0', 'invalid_amount');
    if (!['wechat', 'alipay'].includes(b.pay_method || 'wechat')) throw new HttpError(400, '支付方式仅支持微信或支付宝（演示）', 'invalid_pay_method');
    const points = Math.round(amount * Number(parseJson(row(db, "SELECT value_json FROM platform_settings WHERE key = 'billing.points_per_yuan'")?.value_json, 100)));
    const out = `KK${Date.now()}${crypto.randomInt(1000, 9999)}`;
    const id = insertRow(db, 'recharge_orders', { org_id: orgId, user_id: req.user.id, amount, points, status: 'pending', pay_method: b.pay_method || 'wechat', channel: 'mock', out_trade_no: out, created_at: now() });
    return reply.code(201).send({ data: row(db, 'SELECT * FROM recharge_orders WHERE id = ?', [id]) });
  }));
  const loadRecharge = (req) => {
    const o = row(db, 'SELECT * FROM recharge_orders WHERE id = ?', [req.params.id]);
    if (!o || Number(o.org_id) !== requireOrg(req)) throw new HttpError(404, '充值订单不存在', 'not_found');
    return o;
  };
  app.post('/api/org/recharge-orders/:id/pay-simulate', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req) => {
    const o = loadRecharge(req);
    const result=payRechargeOrder(db,o.id);if(!result.idempotent) audit(req,'billing.recharge','recharge_order',o.id);return {data:result};
  }));
  app.post('/api/org/recharge-orders/:id/close', { preHandler: guard(db,['org_admin'],'billing.manage') }, staffWrap(async (req) => {
    const o = loadRecharge(req);
    if (o.status === 'pending') run(db, "UPDATE recharge_orders SET status = 'closed' WHERE id = ?", [o.id]);
    return { data: row(db, 'SELECT * FROM recharge_orders WHERE id = ?', [o.id]) };
  }));

  // ======================= 积分用量 =======================
  const usageRange = (q) => {
    const where = []; const params = [];
    if (q.from) { where.push('u.created_at >= ?'); params.push(q.from.length <= 10 ? `${q.from} 00:00:00` : q.from); }
    if (q.to) { where.push('u.created_at <= ?'); params.push(q.to.length <= 10 ? `${q.to} 23:59:59` : q.to); }
    return { where, params };
  };
  app.get('/api/org/usage/overview', { preHandler: guard(db,['org_admin'],'billing.read') }, staffWrap(async (req) => {
    const orgId = requireOrg(req); const r = usageRange(req.query || {});
    const where = ['u.org_id = ?', ...r.where]; const params = [orgId, ...r.params];
    const totals = row(db, `SELECT COUNT(*) AS calls, COALESCE(SUM(u.points),0) AS points, COALESCE(SUM(u.input_tokens),0) AS input_tokens, COALESCE(SUM(u.output_tokens),0) AS output_tokens FROM usage_records u WHERE ${where.join(' AND ')}`, params);
    const by_modality = rows(db, `SELECT u.modality, COUNT(*) AS calls, COALESCE(SUM(u.points),0) AS points FROM usage_records u WHERE ${where.join(' AND ')} GROUP BY u.modality`, params);
    const by_model = rows(db, `SELECT u.model, COUNT(*) AS calls, COALESCE(SUM(u.points),0) AS points FROM usage_records u WHERE ${where.join(' AND ')} GROUP BY u.model`, params);
    const by_member = rows(db, `SELECT u.user_id, us.name AS user_name, us.role, COUNT(*) AS calls, COALESCE(SUM(u.points),0) AS points FROM usage_records u LEFT JOIN users us ON us.id=u.user_id AND us.org_id=u.org_id WHERE ${where.join(' AND ')} GROUP BY u.user_id ORDER BY points DESC LIMIT 50`, params);
    const by_class = rows(db, `SELECT m.class_id, c.name AS class_name, COUNT(*) AS calls, COALESCE(SUM(u.points),0) AS points FROM usage_records u JOIN meetings m ON m.id=u.meeting_id AND m.org_id=u.org_id LEFT JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE ${where.join(' AND ')} GROUP BY m.class_id ORDER BY points DESC`, params);
    const org = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
    const ledger = rows(db, 'SELECT l.*, us.name AS user_name FROM point_ledger l LEFT JOIN users us ON us.id=l.user_id AND us.org_id=l.org_id WHERE l.org_id = ? ORDER BY l.id DESC LIMIT 20', [orgId]);
    return { data: { balance_points: Number(org?.balance_points || 0), totals, by_modality, by_model, by_member, by_class, ledger } };
  }));

  app.get('/api/org/usage/records', { preHandler: guard(db,['org_admin'],'billing.read') }, staffWrap(async (req) => {
    const orgId = requireOrg(req); const q = req.query || {}; const r = usageRange(q);
    const where = ['u.org_id = ?', ...r.where]; const params = [orgId, ...r.params];
    if (q.modality && q.modality !== 'all') { where.push('u.modality = ?'); params.push(q.modality); }
    if (q.user_id && q.user_id !== 'all') { where.push('u.user_id = ?'); params.push(Number(q.user_id)); }
    if (q.class_id && q.class_id !== 'all') { where.push('m.class_id = ?'); params.push(Number(q.class_id)); }
    const page = Math.max(1, Number(q.page) || 1); const pageSize = Math.min(200, Math.max(1, Number(q.page_size) || 30));
    const base = `FROM usage_records u LEFT JOIN users us ON us.id=u.user_id AND us.org_id=u.org_id LEFT JOIN meetings m ON m.id=u.meeting_id AND m.org_id=u.org_id LEFT JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE ${where.join(' AND ')}`;
    const total = row(db, `SELECT COUNT(*) AS n ${base}`, params).n;
    const list = rows(db, `SELECT u.*, us.name AS user_name, m.class_id, c.name AS class_name ${base} ORDER BY u.id DESC LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]);
    return { data: list, total, page, page_size: pageSize };
  }));

  // ======================= 班级管理 =======================
  const classDto = (c) => ({
    ...c, schedule: parseJson(c.schedule_json, []), teacher_name: c.teacher_name,
    student_count: Number(c.student_count ?? row(db, 'SELECT COUNT(*) AS n FROM class_members WHERE class_id = ?', [c.id]).n),
    package_name: c.package_name ?? null,
  });
  const classMember = (classId, userId, orgId) => row(db, "SELECT 1 AS ok FROM class_members cm JOIN users u ON u.id=cm.user_id JOIN classes c ON c.id=cm.class_id WHERE cm.class_id=? AND cm.user_id=? AND c.org_id=? AND u.org_id=c.org_id AND u.role='student' AND u.status='active'",[classId,userId,orgId]);
  const classFor = (req,c) => { if (req.user.role !== 'student') return classDto(c); const d=classDto(c); for(const k of ['package_id','package_name','note']) delete d[k]; return d; };
  const roster = (req,c) => {
    const staffFields = req.user.role==='org_admin' ? ',u.phone,u.role,u.package_id,u.package_expire_at,u.valid_until' : '';
    const onlySelf=req.user.role==='student' ? ' AND u.id=?' : '';
    const p=[c.id,c.org_id,...(onlySelf?[req.user.id]:[])];
    return rows(db, `SELECT u.id,u.name,u.status,cm.joined_at${staffFields} FROM class_members cm JOIN users u ON u.id=cm.user_id WHERE cm.class_id=? AND u.org_id=? AND u.role='student'${onlySelf} ORDER BY cm.id`,p);
  };
  const loadClass = (req, id) => {
    const orgId = requireOrg(req);
    const c = row(db, `SELECT c.*, t.name AS teacher_name, p.name AS package_name, (SELECT COUNT(*) FROM class_members cm JOIN users mu ON mu.id=cm.user_id AND mu.org_id=c.org_id AND mu.role='student' WHERE cm.class_id=c.id) AS student_count
      FROM classes c LEFT JOIN users t ON t.id=c.teacher_id AND t.org_id=c.org_id LEFT JOIN billing_packages p ON p.id=c.package_id AND p.org_id=c.org_id WHERE c.id = ? AND c.org_id = ?`, [id, orgId]);
    if (!c) throw new HttpError(404, '班级不存在', 'not_found');
    if (req.user.role==='teacher' && Number(c.teacher_id)!==Number(req.user.id)) throw new HttpError(403,'只能访问自己负责的班级','forbidden');
    if (req.user.role==='student' && !classMember(c.id,req.user.id,orgId)) throw new HttpError(403,'你不在该班级','forbidden');
    return c;
  };
  const assertClassTeacher = (req, c) => {
    if (req.user.role === 'teacher' && Number(c.teacher_id) !== Number(req.user.id)) throw new HttpError(403, '只能操作自己负责的班级', 'forbidden');
  };
  app.get('/api/org/classes', { preHandler: guard(db,['org_admin','teacher','student'],'class.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req); const q = req.query || {};
    const where = ['c.org_id = ?']; const params = [orgId];
    const st = q.status || 'active';
    if (st !== 'all') { where.push('c.status = ?'); params.push(st); }
    if (q.q) { where.push('c.name LIKE ?'); params.push(`%${q.q}%`); }
    if (req.user.role === 'teacher') { where.push('c.teacher_id = ?'); params.push(req.user.id); }
    if (req.user.role === 'student') { where.push('EXISTS (SELECT 1 FROM class_members cm WHERE cm.class_id = c.id AND cm.user_id = ?)'); params.push(req.user.id); }
    const list = rows(db, `SELECT c.*, t.name AS teacher_name, p.name AS package_name, (SELECT COUNT(*) FROM class_members cm JOIN users mu ON mu.id=cm.user_id AND mu.org_id=c.org_id AND mu.role='student' WHERE cm.class_id=c.id) AS student_count
      FROM classes c LEFT JOIN users t ON t.id=c.teacher_id AND t.org_id=c.org_id LEFT JOIN billing_packages p ON p.id=c.package_id AND p.org_id=c.org_id WHERE ${where.join(' AND ')} ORDER BY CASE c.status WHEN 'active' THEN 0 ELSE 1 END, c.id DESC${req.user.role === 'org_admin' ? ' LIMIT 300' : ''}`, params);
    return { data: list.map(c=>classFor(req,c)), total: list.length };
  }));

  app.post('/api/org/classes', { preHandler: guard(db,['org_admin','teacher'],'class.manage') }, staffWrap(async (req, reply) => {
    const orgId = requireOrg(req); const b = req.body || {};
    if (!String(b.name || '').trim()) throw new HttpError(400, '请填写班级名称', 'invalid_name');
    let teacherId = b.teacher_id ? Number(b.teacher_id) : req.user.id;
    if (req.user.role === 'teacher') { if (b.teacher_id != null && Number(b.teacher_id)!==Number(req.user.id)) throw new HttpError(403,'教师不能给其他老师建班','forbidden'); if (b.package_id != null) throw new HttpError(403,'教师不能设置积分套餐','forbidden'); teacherId = req.user.id; }
    const teacher = row(db, "SELECT * FROM users WHERE id = ? AND org_id = ? AND role IN ('teacher','org_admin') AND status = 'active'", [teacherId, orgId]);
    if (!teacher) throw new HttpError(400, '请选择本机构在职老师', 'invalid_teacher');
    if (b.package_id && !row(db, 'SELECT id FROM billing_packages WHERE id = ? AND org_id = ?', [b.package_id, orgId])) throw new HttpError(400, '积分套餐不存在', 'invalid_package');
    const id = tx(db,()=>{const classId=insertRow(db, 'classes', {
      org_id: orgId, name: String(b.name).trim(), teacher_id: teacherId, mode: b.mode === 'online' ? 'online' : 'live', status: 'active', package_id: b.package_id || null,
      schedule_mode: b.schedule_mode === 'fixed' ? 'fixed' : 'custom', schedule_json: JSON.stringify(b.schedule ?? []), note: b.note ?? '', revision: 1, created_at: now(), updated_at: now(),
    });
    audit(req,'class.create','class',classId);return classId;});return reply.code(201).send({data: classDto(loadClass(req,id))});
  }));

  app.get('/api/org/classes/:id', { preHandler: guard(db,['org_admin','teacher','student'],'class.read') }, anyWrap(async (req) => {
    const c = loadClass(req, req.params.id);
    return { data: { ...classFor(req,c), members:roster(req,c) } };
  }));

  app.put('/api/org/classes/:id', { preHandler: guard(db,['org_admin','teacher'],'class.manage') }, staffWrap(async (req) => {
    const orgId = requireOrg(req); const c = loadClass(req, req.params.id); assertClassTeacher(req, c);
    const b = pick(req.body || {}, ['name', 'teacher_id', 'mode', 'package_id', 'schedule_mode', 'schedule', 'note', 'status']);
    if (b.name !== undefined && !String(b.name).trim()) throw new HttpError(400, '班级名称不能为空', 'invalid_name');
    if (req.user.role==='teacher' && b.package_id !== undefined && (b.package_id==null ? null:Number(b.package_id))!==(c.package_id==null ? null:Number(c.package_id))) throw new HttpError(403,'教师不能修改积分套餐','forbidden');
    if (b.teacher_id !== undefined) {
      if (req.user.role === 'teacher' && Number(b.teacher_id) !== Number(req.user.id)) throw new HttpError(403, '教师不能更换班主任', 'forbidden');
      if (!row(db, "SELECT id FROM users WHERE id = ? AND org_id = ? AND role IN ('teacher','org_admin') AND status='active'", [b.teacher_id, orgId])) throw new HttpError(400, '老师不存在', 'invalid_teacher');
    }
    if (b.package_id && !row(db, 'SELECT id FROM billing_packages WHERE id = ? AND org_id = ?', [b.package_id, orgId])) throw new HttpError(400, '积分套餐不存在', 'invalid_package');
    if (b.status !== undefined && !['active','archived'].includes(b.status)) throw new HttpError(400,'班级状态不合法','invalid_status');
    if ((b.status==='archived' || (b.teacher_id!=null && Number(b.teacher_id)!==Number(c.teacher_id))) && row(db,"SELECT id FROM meetings WHERE class_id=? AND state='live'",[c.id])) throw new HttpError(409,'课堂进行中，请先结束课堂','class_in_meeting');
    if (b.schedule !== undefined) { b.schedule_json = JSON.stringify(b.schedule); delete b.schedule; }
    b.updated_at = now();
    tx(db,()=>{updateRow(db,'classes',c.id,b);run(db,'UPDATE classes SET revision=revision+1 WHERE id=?',[c.id]);audit(req,'class.update','class',c.id);});
    return { data: classDto(loadClass(req, c.id)) };
  }));

  app.post('/api/org/classes/:id/archive', { preHandler: guard(db,['org_admin','teacher'],'class.manage') }, staffWrap(async (req) => {
    const c = loadClass(req, req.params.id); assertClassTeacher(req, c);
    if(row(db,"SELECT id FROM meetings WHERE class_id=? AND state='live'",[c.id])) throw new HttpError(409,'课堂进行中，请先结束课堂','class_in_meeting');
    tx(db,()=>{run(db,"UPDATE classes SET status='archived',archived_at=?,updated_at=?,revision=revision+1 WHERE id=?",[now(),now(),c.id]);audit(req,'class.archive','class',c.id);});
    return { data: classDto(loadClass(req, c.id)) };
  }));
  app.post('/api/org/classes/:id/restore', { preHandler: guard(db,['org_admin','teacher'],'class.manage') }, staffWrap(async (req) => {
    const c = loadClass(req, req.params.id); assertClassTeacher(req, c);
    tx(db,()=>{run(db,"UPDATE classes SET status='active',archived_at=NULL,updated_at=?,revision=revision+1 WHERE id=?",[now(),c.id]);audit(req,'class.restore','class',c.id);});
    return { data: classDto(loadClass(req, c.id)) };
  }));
  app.delete('/api/org/classes/:id', { preHandler: guard(db,['org_admin'],'class.manage') }, staffWrap(async (req) => {
    const c = loadClass(req, req.params.id);
    tx(db,()=>{
      if (row(db, 'SELECT id FROM meetings WHERE class_id=? LIMIT 1',[c.id]) || row(db,'SELECT id FROM works WHERE class_id=? LIMIT 1',[c.id]) || row(db,'SELECT id FROM assignments WHERE class_id=? LIMIT 1',[c.id])) throw new HttpError(409,'班级已有关联课堂、作品或作业，请归档而非删除','class_in_use');
      run(db,'DELETE FROM class_members WHERE class_id=?',[c.id]);run(db,'DELETE FROM classes WHERE id=?',[c.id]);audit(req,'class.delete','class',c.id);
    });
    return { ok: true };
  }));

  app.post('/api/org/classes/:id/members', { preHandler: guard(db,['org_admin','teacher'],'class.manage') }, staffWrap(async (req, reply) => {
    const orgId = requireOrg(req); const c = loadClass(req, req.params.id); assertClassTeacher(req, c);
    let ids = Array.isArray(req.body?.user_ids) ? req.body.user_ids.map(Number) : [];
    if (req.body?.phone) { const u = row(db, "SELECT id FROM users WHERE phone = ? AND org_id = ? AND role = 'student' AND status = 'active'", [req.body.phone, orgId]); if (u) ids.push(u.id); else throw new HttpError(404, '未找到该手机号的学员', 'not_found'); }
    if(c.status!=='active') throw new HttpError(409,'已归档班级不能添加学员','class_archived');
    if (!ids.length) throw new HttpError(400,'请选择学员','invalid_student');
    let added=0;
    tx(db,()=>{for(const uid of new Set(ids)) { if(!row(db,"SELECT id FROM users WHERE id=? AND org_id=? AND role='student' AND status='active'",[uid,orgId])) throw new HttpError(400,'所选学员不合法','invalid_student'); added+=Number(run(db,'INSERT OR IGNORE INTO class_members(class_id,user_id,joined_at) VALUES(?,?,?)',[c.id,uid,now()]).changes||0); }
      run(db,'UPDATE classes SET revision=revision+1,updated_at=? WHERE id=?',[now(),c.id]);audit(req,'class.member.add','class',c.id,{added});});
    return reply.code(201).send({added,data:roster(req,c)});
  }));

  app.delete('/api/org/classes/:id/members/:userId', { preHandler: guard(db,['org_admin','teacher'],'class.manage') }, staffWrap(async (req) => {
    const c = loadClass(req, req.params.id); assertClassTeacher(req, c);
    tx(db,()=>{run(db,'DELETE FROM class_members WHERE class_id=? AND user_id=?',[c.id,req.params.userId]);run(db,'UPDATE classes SET revision=revision+1,updated_at=? WHERE id=?',[now(),c.id]);audit(req,'class.member.remove','class',c.id,{student_id:Number(req.params.userId)});});
    return { ok: true };
  }));

  app.get('/api/org/classes/:id/random-pick', { preHandler: guard(db,['org_admin','teacher'],'class.manage') }, staffWrap(async (req) => {
    const c = loadClass(req, req.params.id);
    const members = rows(db, "SELECT u.id, u.name FROM class_members cm JOIN users u ON u.id = cm.user_id WHERE cm.class_id = ? AND u.status = 'active' AND u.org_id=? AND u.role='student'", [c.id,c.org_id]);
    if (!members.length) throw new HttpError(404, '班级暂无学员', 'empty_class');
    return { data: members[crypto.randomInt(0, members.length)] };
  }));

  // ======================= 课堂（开课 → 学生加入 → 提示词板 → 下课） =======================
  const promptBoardFor = (lessonId, teacherId) => {
    const override = row(db, 'SELECT * FROM prompt_overrides WHERE lesson_id = ? AND teacher_id = ?', [lessonId, teacherId]);
    const builtin = rows(db, 'SELECT id, title, body, summary, category, sort FROM prompt_templates WHERE lesson_id = ? ORDER BY sort, id', [lessonId]).map(p => ({ ...p, source: 'builtin' }));
    return override ? [{ id: 'personal', source: 'personal', title: override.title || '我的提示词', body: override.body, summary: override.summary || '' }, ...builtin] : builtin;
  };
  const meetingDto = (m) => {
    const cls = row(db, 'SELECT id, name, org_id, teacher_id FROM classes WHERE id = ?', [m.class_id]);
    const lesson = row(db, 'SELECT id, series_id, position, title, summary, minutes FROM lessons WHERE id = ?', [m.lesson_id]);
    const opener = row(db, 'SELECT name FROM users WHERE id = ?', [m.opened_by]);
    return { ...m, class_name: cls?.name || '', lesson_title: lesson?.title || '', lesson_summary: lesson?.summary || '', opened_by_name: opener?.name || '', attendees: Number(row(db, 'SELECT COUNT(*) AS n FROM meeting_members WHERE meeting_id = ?', [m.id]).n) };
  };
  const meetingContext = (m, req) => {
    const cls = row(db, 'SELECT id, name, org_id, teacher_id FROM classes WHERE id = ?', [m.class_id]);
    const lesson = row(db, 'SELECT * FROM lessons WHERE id = ?', [m.lesson_id]);
    const course = lesson ? row(db, 'SELECT id, title, source, org_id,status,plaza_status FROM course_series WHERE id = ?', [lesson.series_id]) : null;
    if(!course || lesson.status!=='published' || course.status!=='published' || !(course.source==='official' || course.source==='school' && Number(course.org_id)===Number(req.user.org_id) || ['school','plaza'].includes(course.source) && course.plaza_status==='approved')) throw new HttpError(403,'该课堂课时已不可见','course_unavailable');
    const opener = row(db, 'SELECT id, name FROM users WHERE id = ?', [m.opened_by]);
    const assets = lesson ? rows(db, 'SELECT id, "group" AS group_name, title, kind, url, content FROM lesson_assets WHERE lesson_id = ? ORDER BY "group", sort, id', [lesson.id]) : [];
    const note = lesson && req.user.role!=='student' && Number(m.opened_by)===Number(req.user.id) ? row(db, 'SELECT body FROM lesson_notes WHERE lesson_id = ? AND teacher_id = ?', [lesson.id, m.opened_by]) : null;
    const used = row(db, 'SELECT COUNT(*) AS n FROM usage_records WHERE meeting_id = ? AND user_id = ?', [m.id, req.user.id]).n;
    return {
      meeting: m, class: cls, lesson, course, teacher_name: opener?.name || '', assets,
      prompts: lesson ? promptBoardFor(lesson.id, m.opened_by) : [], note: note?.body || '',
      my_usage: { used: Number(used), cap: m.cap_per_student, remaining: Math.max(0, Number(m.cap_per_student) - Number(used)) },
    };
  };
  const loadMeeting = (req, id) => {
    const m = row(db, 'SELECT * FROM meetings WHERE id = ?', [id]);
    const orgId=requireOrg(req);
    if (!m || Number(m.org_id) !== orgId) throw new HttpError(404, '课堂不存在', 'not_found');
    const cls=row(db,'SELECT * FROM classes WHERE id=? AND org_id=?',[m.class_id,orgId]);
    if(!cls) throw new HttpError(404,'课堂班级不存在','not_found');
    if(req.user.role==='teacher' && Number(cls.teacher_id)!==Number(req.user.id)) throw new HttpError(403,'只能访问任教班级课堂','forbidden');
    if(req.user.role==='student' && (!classMember(cls.id, req.user.id,orgId) || !row(db,'SELECT 1 FROM meeting_members WHERE meeting_id=? AND user_id=?',[m.id,req.user.id]))) throw new HttpError(403,'你不在该课堂','forbidden');
    return m;
  };

  app.get('/api/org/meetings', { preHandler: guard(db,['org_admin','teacher'],'meeting.read') }, staffWrap(async (req) => {
    const orgId = requireOrg(req); const q = req.query || {};
    const where = ['m.org_id = ?']; const params = [orgId];
    if (q.class_id && q.class_id !== 'all') { where.push('m.class_id = ?'); params.push(Number(q.class_id)); }
    if (q.state && q.state !== 'all') { where.push('m.state = ?'); params.push(q.state); }
    if (req.user.role === 'teacher') { where.push('c.teacher_id = ? AND c.org_id=m.org_id'); params.push(req.user.id); }
    const list = rows(db, `SELECT m.*, c.name AS class_name, l.title AS lesson_title, u.name AS opened_by_name,
      (SELECT COUNT(*) FROM meeting_members mm WHERE mm.meeting_id = m.id) AS attendees
      FROM meetings m LEFT JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id LEFT JOIN lessons l ON l.id = m.lesson_id LEFT JOIN users u ON u.id=m.opened_by AND u.org_id=m.org_id
      WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 100`, params);
    return { data: list, total: list.length };
  }));

  app.post('/api/org/meetings', { preHandler: guard(db,['org_admin','teacher'],'meeting.manage') }, staffWrap(async (req, reply) => {
    const orgId = requireOrg(req); const b = req.body || {};
    const cls = row(db, 'SELECT * FROM classes WHERE id = ? AND org_id = ?', [b.class_id, orgId]);
    if (!cls) throw new HttpError(404, '班级不存在', 'not_found');
    if (cls.status !== 'active') throw new HttpError(409, '已归档班级不能开课', 'class_archived');
    if (req.user.role === 'teacher' && Number(cls.teacher_id) !== Number(req.user.id)) throw new HttpError(403, '只能给自己负责的班级开课', 'forbidden');
    const lesson = row(db, 'SELECT * FROM lessons WHERE id = ?', [b.lesson_id]);
    if (!lesson) throw new HttpError(404, '课时不存在', 'not_found');
    const course = row(db, 'SELECT * FROM course_series WHERE id = ?', [lesson.series_id]);
    const okCourse = course && course.status==='published' && (course.source === 'official' || course.source==='school' && Number(course.org_id)===orgId || (['school','plaza'].includes(course.source) && course.plaza_status==='approved'));
    if (!okCourse) throw new HttpError(403, '该课时对当前机构不可见', 'course_unavailable');
    if (lesson.status !== 'published') throw new HttpError(409, '该课时未发布或已归档', 'lesson_archived');
    const cap = b.cap_per_student===undefined?5:b.cap_per_student;
    if(!Number.isSafeInteger(cap)||cap<1||cap>100)throw new HttpError(400,'AI次数必须为1到100的整数','invalid_cap');
    let joinCode,id;
    tx(db, () => {
      if(row(db,"SELECT id FROM meetings WHERE org_id=? AND class_id=? AND state='live'",[orgId,cls.id]))throw new HttpError(409,'本班已有进行中的课堂，请先结束或进入该课堂','class_in_meeting');
      for(let attempt=0;attempt<20;attempt++){const candidate=String(crypto.randomInt(100000,1000000));if(!row(db,"SELECT id FROM meetings WHERE join_code=? AND state='live'",[candidate])){joinCode=candidate;break;}}
      if(!joinCode)throw new HttpError(503,'暂时无法分配课堂码，请重试','join_code_unavailable');
      id = insertRow(db, 'meetings', { org_id: orgId, class_id: cls.id, lesson_id: lesson.id, opened_by: req.user.id, title: b.title || `${cls.name} · ${lesson.title}`, state: 'live', join_code: joinCode, cap_per_student: cap, revision: 1, started_at: now() });
      audit(req,'meeting.open','meeting',id,{class_id:cls.id});
    });
    return reply.code(201).send({ data: meetingDto(row(db, 'SELECT * FROM meetings WHERE id = ?', [id])) });
  }));

  app.get('/api/org/meetings/current', { preHandler: guard(db,['org_admin','teacher','student'],'meeting.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    const roleFilter=req.user.role==='student'?' AND EXISTS(SELECT 1 FROM class_members cm WHERE cm.class_id=m.class_id AND cm.user_id=mm.user_id)':req.user.role==='teacher'?' AND c.teacher_id=mm.user_id':'';
    const isHandoff=req.auth?.scope==='meeting';
    const m=row(db,`SELECT m.* FROM meetings m JOIN meeting_members mm ON mm.meeting_id=m.id JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE m.org_id=? AND m.state='live' AND c.status='active' AND mm.user_id=? ${roleFilter} ${isHandoff?'AND m.id=?':''} ORDER BY m.started_at DESC,m.id DESC LIMIT 1`,[orgId,req.user.id,...(isHandoff?[req.auth.meeting_id]:[])]);
    if (!m) return { data: null };
    loadMeeting(req,m.id);
    return { data: meetingContext(m, req) };
  }));

  app.get('/api/org/meetings/:id', { preHandler: guard(db,['org_admin','teacher','student'],'meeting.read') }, anyWrap(async (req) => {
    const m = loadMeeting(req, req.params.id);
    if (req.user.role === 'student' && !row(db, 'SELECT 1 AS ok FROM meeting_members WHERE meeting_id = ? AND user_id = ?', [m.id, req.user.id])) throw new HttpError(403, '你尚未加入该课堂', 'forbidden');
    return { data: { ...meetingDto(m), context: meetingContext(m, req) } };
  }));

  // 教师课堂工作台：仅当前任教班/本机构管理员；签到以真实加入记录为准。
  // 当前名单不是开课时历史名单，移出班级的已签到学员仍保留为历史记录。
  app.get('/api/org/meetings/:id/attendance', { preHandler: guard(db,['org_admin','teacher'],'meeting.read') }, staffWrap(async req=>{
    const m=loadMeeting(req,req.params.id);
    const members=rows(db,`WITH audience(user_id) AS (
      SELECT user_id FROM class_members WHERE class_id=?
      UNION SELECT user_id FROM meeting_members WHERE meeting_id=?
    ), usage AS (
      SELECT user_id,COUNT(*) AS used FROM usage_records WHERE org_id=? AND meeting_id=? GROUP BY user_id
    )
    SELECT u.id AS user_id,u.name,u.status,cm.user_id IS NOT NULL AS in_current_roster,
      mm.user_id IS NOT NULL AS joined,mm.joined_at,COALESCE(x.used,0) AS used
      FROM audience a JOIN users u ON u.id=a.user_id AND u.org_id=? AND u.role='student'
      LEFT JOIN class_members cm ON cm.class_id=? AND cm.user_id=u.id
      LEFT JOIN meeting_members mm ON mm.meeting_id=? AND mm.user_id=u.id
      LEFT JOIN usage x ON x.user_id=u.id
      ORDER BY in_current_roster DESC,joined DESC,u.id`,[m.class_id,m.id,m.org_id,m.id,m.org_id,m.class_id,m.id])
      .map(x=>({...x,in_current_roster:Boolean(x.in_current_roster),joined:Boolean(x.joined),used:Number(x.used),
        cap:Number(m.cap_per_student),remaining:Math.max(0,Number(m.cap_per_student)-Number(x.used))}));
    return {data:{
      meeting_id:m.id,class_id:m.class_id,state:m.state,revision:m.revision,cap_per_student:m.cap_per_student,
      expected_scope:'current_roster',
      current_roster_count:members.filter(x=>x.in_current_roster).length,
      active_roster_count:members.filter(x=>x.in_current_roster&&x.status==='active').length,
      joined_count:members.filter(x=>x.joined).length,
      current_joined_count:members.filter(x=>x.in_current_roster&&x.status==='active'&&x.joined).length,
      historical_joined_count:members.filter(x=>!x.in_current_roster&&x.joined).length,
      members,
    }};
  }));

  app.put('/api/org/meetings/:id/cap',{preHandler:guard(db,['org_admin','teacher'],'meeting.manage')},staffWrap(async req=>{
    return tx(db,()=>{
      const m=loadMeeting(req,req.params.id);
      if(m.state!=='live'||!row(db,"SELECT id FROM classes WHERE id=? AND org_id=? AND status='active'",[m.class_id,m.org_id])) throw new HttpError(409,'课堂已结束或班级已归档','meeting_ended');
      const b=req.body||{};
      const cap=b.cap_per_student;
      const revision=b.revision??b.expected_revision;
      if(!Number.isSafeInteger(cap)||cap<1||cap>100)throw new HttpError(400,'AI次数必须为1到100的整数','invalid_cap');
      if(!Number.isSafeInteger(revision)||revision<1||(b.revision!==undefined&&b.expected_revision!==undefined&&b.revision!==b.expected_revision))throw new HttpError(400,'缺少有效的课堂版本号','invalid_revision');
      if(Number(m.revision)!==revision)throw new HttpError(409,'课堂已被更新，请刷新后再调整','stale_revision');
      if(Number(m.cap_per_student)!==cap){
        const changed=run(db,"UPDATE meetings SET cap_per_student=?,revision=revision+1 WHERE id=? AND org_id=? AND revision=? AND state='live'",[cap,m.id,m.org_id,revision]);
        if(Number(changed.changes)!==1)throw new HttpError(409,'课堂已被更新，请刷新后再调整','stale_revision');
        // 调低已用次数时只限制新的调用，不退积分、不清历史用量。
        audit(req,'meeting.cap.update','meeting',m.id,{old_cap:Number(m.cap_per_student),new_cap:cap,revision:revision+1});
      }
      return {data:meetingDto(row(db,'SELECT * FROM meetings WHERE id=? AND org_id=?',[m.id,m.org_id]))};
    });
  }));

  app.post('/api/org/meetings/join', { preHandler: guard(db,['org_admin','teacher','student'],'meeting.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req); const code = String(req.body?.join_code || '').trim();
    const m = row(db, "SELECT * FROM meetings WHERE join_code = ? AND state = 'live' AND org_id = ?", [code, orgId]);
    if (!m) throw new HttpError(404, '课堂码无效或课堂已结束', 'invalid_join_code');
    if (req.user.role === 'student') {
      if (!classMember(m.class_id,req.user.id,orgId)) throw new HttpError(403, '你不在该班级，不能加入课堂', 'not_in_class');
    } else { loadMeeting(req,m.id); }
    if(!row(db,"SELECT id FROM classes WHERE id=? AND org_id=? AND status='active'",[m.class_id,orgId])) throw new HttpError(409,'班级未启用','class_archived');
    const context=meetingContext(m,req);
    run(db,'INSERT OR IGNORE INTO meeting_members(meeting_id,user_id,joined_at) VALUES(?,?,?)',[m.id,req.user.id,now()]);
    return {data:context};
  }));

  app.post('/api/org/meetings/:id/end', { preHandler: guard(db,['org_admin','teacher'],'meeting.manage') }, staffWrap(async (req) => {
    const m = loadMeeting(req, req.params.id);
    if (m.state === 'live') tx(db,()=>{run(db,"UPDATE meetings SET state='ended',ended_at=?,revision=revision+1 WHERE id=?",[now(),m.id]);audit(req,'meeting.end','meeting',m.id);});
    return { data: meetingDto(row(db, 'SELECT * FROM meetings WHERE id = ?', [m.id])) };
  }));

  app.post('/api/org/meetings/:id/handoff', { preHandler: guard(db,['org_admin','teacher'],'meeting.manage') }, staffWrap(async (req, reply) => {
    const m = loadMeeting(req, req.params.id);
    if (m.state !== 'live' || !row(db,"SELECT 1 FROM classes WHERE id=? AND org_id=? AND status='active'",[m.class_id,m.org_id])) throw new HttpError(409, '课堂已结束或班级已归档', 'meeting_ended');
    const stu = row(db, "SELECT * FROM users WHERE id = ? AND org_id = ? AND role = 'student' AND status = 'active'", [req.body?.student_id, req.user.org_id]);
    if (!stu) throw new HttpError(404, '学员不存在', 'not_found');
    if(!classMember(m.class_id,stu.id,Number(req.user.org_id))) throw new HttpError(403,'学员不在该班级','not_in_class');
    const token = crypto.randomBytes(24).toString('hex');
    const expires = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    tx(db,()=>{insertRow(db,'handoffs',{token,user_id:stu.id,meeting_id:m.id,expires_at:expires,used:0,issued_by:req.user.id,user_token_version:Number(stu.token_version||0),created_at:now()});audit(req,'meeting.handoff','meeting',m.id,{student_id:stu.id});});
    return reply.code(201).send({ data: { token, expires_at: expires, student_id: stu.id, meeting_id: m.id } });
  }));

  app.get('/api/org/meetings/:id/prompts', { preHandler: guard(db,['org_admin','teacher','student'],'meeting.read') }, anyWrap(async (req) => {
    const m = loadMeeting(req, req.params.id);
    if (req.user.role === 'student' && !row(db, 'SELECT 1 AS ok FROM meeting_members WHERE meeting_id = ? AND user_id = ?', [m.id, req.user.id])) throw new HttpError(403, '你尚未加入该课堂', 'forbidden');
    const sql = req.user.role === 'student'
      ? 'SELECT p.*, u.name AS user_name FROM meeting_prompts p LEFT JOIN users u ON u.id = p.user_id WHERE p.meeting_id = ? AND p.user_id = ? ORDER BY p.id DESC LIMIT 100'
      : 'SELECT p.*, u.name AS user_name FROM meeting_prompts p LEFT JOIN users u ON u.id = p.user_id WHERE p.meeting_id = ? ORDER BY p.id DESC LIMIT 200';
    const params = req.user.role === 'student' ? [m.id, req.user.id] : [m.id];
    return { data: rows(db, sql, params) };
  }));

  app.post('/api/org/meetings/:id/prompts', { preHandler: guard(db,['org_admin','teacher','student'],'meeting.read') }, anyWrap(async (req, reply) => {
    const m = loadMeeting(req, req.params.id);
    if (m.state !== 'live' || !row(db,"SELECT id FROM classes WHERE id=? AND org_id=? AND status='active'",[m.class_id,m.org_id])) throw new HttpError(409,'课堂已结束或班级已归档','meeting_ended');
    if (!row(db, 'SELECT 1 AS ok FROM meeting_members WHERE meeting_id = ? AND user_id = ?', [m.id, req.user.id])) throw new HttpError(403, '请先加入课堂', 'not_joined');
    const content = String(req.body?.content || '').trim();
    if (!content) throw new HttpError(400, '提示词内容不能为空', 'invalid_prompt');
    const id = insertRow(db, 'meeting_prompts', { meeting_id: m.id, user_id: req.user.id, content: content.slice(0, 4000), created_at: now() });
    return reply.code(201).send({ data: row(db, 'SELECT * FROM meeting_prompts WHERE id = ?', [id]) });
  }));

  // ======================= 师资培训 =======================
  app.get('/api/org/teacher-trainings', { preHandler: guard(db,['org_admin','teacher'],'training.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    const list = rows(db, `SELECT t.*, (SELECT COUNT(*) FROM training_lessons l WHERE l.training_id = t.id) AS lesson_count,
      (SELECT COUNT(*) FROM training_lessons l JOIN training_progress p ON p.lesson_id = l.id AND p.user_id = ? AND p.status = 'completed' WHERE l.training_id = t.id) AS completed_count
      FROM teacher_trainings t WHERE t.status = 'published' AND (t.org_id IS NULL OR t.org_id = ?) ORDER BY t.id`, [req.user.id, orgId]);
    return { data: list, total: list.length };
  }));
  app.get('/api/org/teacher-trainings/:id', { preHandler: guard(db,['org_admin','teacher'],'training.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    const t = row(db, "SELECT * FROM teacher_trainings WHERE id = ? AND status = 'published' AND (org_id IS NULL OR org_id = ?)", [req.params.id, orgId]);
    if (!t) throw new HttpError(404, '培训不存在', 'not_found');
    const lessons = rows(db, `SELECT l.*, CASE WHEN p.lesson_id IS NULL THEN 0 ELSE 1 END AS completed, p.updated_at AS completed_at
      FROM training_lessons l LEFT JOIN training_progress p ON p.lesson_id = l.id AND p.user_id = ? WHERE l.training_id = ? ORDER BY l.position, l.id`, [req.user.id, t.id]);
    return { data: { ...t, lessons } };
  }));
  app.post('/api/org/training-lessons/:id/complete', { preHandler: guard(db,['org_admin','teacher'],'training.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    const l = row(db, `SELECT l.* FROM training_lessons l JOIN teacher_trainings t ON t.id = l.training_id WHERE l.id = ? AND t.status='published' AND (t.org_id IS NULL OR t.org_id = ?)`, [req.params.id, orgId]);
    if (!l) throw new HttpError(404, '培训章节不存在', 'not_found');
    run(db, "INSERT INTO training_progress (user_id, lesson_id, status, updated_at) VALUES (?,?, 'completed', ?) ON CONFLICT(user_id, lesson_id) DO UPDATE SET status='completed', updated_at=excluded.updated_at", [req.user.id, l.id, now()]);
    return { ok: true, lesson_id: l.id };
  }));

  // ======================= 宣传物料 / 知识库 / 提醒设置 =======================
  app.get('/api/org/promo-materials', { preHandler: guard(db,['org_admin','teacher'],'material.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    return { data: rows(db, "SELECT * FROM promo_materials WHERE status = 'published' AND (org_id IS NULL OR org_id = ?) ORDER BY sort ASC, id ASC", [orgId]) };
  }));
  app.post('/api/org/promo-materials/:id/download', { preHandler: guard(db,['org_admin','teacher'],'material.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    const m = row(db, "SELECT * FROM promo_materials WHERE id = ? AND status='published' AND (org_id IS NULL OR org_id = ?)", [req.params.id, orgId]);
    if (!m) throw new HttpError(404, '物料不存在', 'not_found');
    run(db, 'UPDATE promo_materials SET downloads = downloads + 1 WHERE id = ?', [m.id]);
    return { data: { ...m, downloads: m.downloads + 1 } };
  }));
  app.get('/api/org/knowledge-bases', { preHandler: guard(db,['org_admin','teacher'],'material.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    return { data: rows(db, "SELECT * FROM knowledge_bases WHERE status = 'published' AND (org_id IS NULL OR org_id = ?) ORDER BY id", [orgId]) };
  }));
  app.get('/api/org/notify-settings', { preHandler: guard(db,['org_admin'],'notify.manage') }, staffWrap(async (req) => {
    const orgId = requireOrg(req);
    let s = row(db, 'SELECT * FROM org_notify_settings WHERE org_id = ?', [orgId]);
    if (!s) { run(db, 'INSERT OR IGNORE INTO org_notify_settings (org_id, master_enabled, bound, updated_at) VALUES (?,0,0,?)', [orgId, now()]); s = row(db, 'SELECT * FROM org_notify_settings WHERE org_id = ?', [orgId]); }
    return { data: s };
  }));
  app.put('/api/org/notify-settings', { preHandler: guard(db,['org_admin'],'notify.manage') }, staffWrap(async (req) => {
    const orgId = requireOrg(req); const b = req.body || {};
    tx(db,()=>{run(db, `INSERT INTO org_notify_settings (org_id, master_enabled, bound, schedule_time, updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(org_id) DO UPDATE SET master_enabled=excluded.master_enabled, bound=excluded.bound, schedule_time=excluded.schedule_time, updated_at=excluded.updated_at`,
      [orgId, b.master_enabled ? 1 : 0, b.bound ? 1 : 0, b.schedule_time || '18:00', now()]);audit(req,'notify.update','org',orgId);});
    return { data: row(db, 'SELECT * FROM org_notify_settings WHERE org_id = ?', [orgId]) };
  }));

  // ======================= 机构站内信 =======================
  registerCrud(app, db, {
    base: '/api/org/inbox-messages', table: 'inbox_messages', preHandler: guard(db,['org_admin'],'notify.manage'), scope: 'org', readOnly: true,
    filters: ['kind', 'user_id'], searchFields: ['title', 'body'], order: 'id DESC',
  });
  app.patch('/api/org/inbox-messages/:id/read', { preHandler: guard(db,['org_admin'],'notify.manage') }, staffWrap(async (req) => {
    const orgId = requireOrg(req);
    const m = row(db, 'SELECT * FROM inbox_messages WHERE id = ? AND org_id = ?', [req.params.id, orgId]);
    if (!m) throw new HttpError(404, '消息不存在', 'not_found');
    if (!m.read_at) run(db, 'UPDATE inbox_messages SET read_at = ? WHERE id = ?', [now(), m.id]);
    return { data: row(db, 'SELECT * FROM inbox_messages WHERE id = ?', [m.id]) };
  }));

  // ======================= 机构黑客松 =======================
  app.get('/api/org/hackathon/settings', { preHandler: orgAny }, anyWrap(async (req) => {
    const orgId = requireOrg(req);
    let s = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]);
    if (!s) { run(db, "INSERT OR IGNORE INTO hackathon_settings (org_id, season, reward_points, student_entry_enabled, status, updated_at) VALUES (?, '', 100, 1, 'active', ?)", [orgId, now()]); s = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]); }
    return { data: s };
  }));
  app.put('/api/org/hackathon/settings', { preHandler: guard(db,['org_admin'],'hackathon.review') }, staffWrap(async (req) => {
    const orgId = requireOrg(req); const b = req.body || {};
    const reward = Number(b.reward_points ?? 100); if(!Number.isFinite(reward)||reward<0) throw new HttpError(400,'奖励积分不合法','invalid_points');
    tx(db,()=>{run(db, `INSERT INTO hackathon_settings (org_id, season, reward_points, student_entry_enabled, status, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(org_id) DO UPDATE SET season=excluded.season, reward_points=excluded.reward_points, student_entry_enabled=excluded.student_entry_enabled, status=excluded.status, updated_at=excluded.updated_at`,
      [orgId, b.season ?? '', reward, b.student_entry_enabled ? 1 : 0, b.status === 'closed' ? 'closed' : 'active', now()]);audit(req,'hackathon.settings','org',orgId);});
    return { data: row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]) };
  }));
  app.get('/api/org/hackathon/submissions', { preHandler: orgAny }, anyWrap(async (req) => {
    const orgId = requireOrg(req); const q = req.query || {};
    const where = ['s.org_id = ?']; const params = [orgId];
    if (req.user.role === 'student') { where.push('s.user_id = ?'); params.push(req.user.id); }
    if (req.user.role === 'teacher') {where.push(ownClassWork());params.push(req.user.id,req.user.id);}
    if (q.status && q.status !== 'all') { where.push('s.status = ?'); params.push(q.status); }
    const list = rows(db, `SELECT s.*, u.name AS user_name, w.title AS work_title, w.cover FROM hackathon_submissions s LEFT JOIN users u ON u.id=s.user_id AND u.org_id=s.org_id LEFT JOIN works w ON w.id=s.work_id AND w.org_id=s.org_id AND w.user_id=s.user_id WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 200`, params);
    return { data: list, total: list.length };
  }));
  const submitHackathon = anyWrap(async (req, reply) => {
    const orgId = requireOrg(req);
    if (req.user.role !== 'student') throw new HttpError(403, '仅学员可提交黑客松作品', 'forbidden');
    const s = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]);
    if (!s || s.status !== 'active') throw new HttpError(409, '当前没有进行中的黑客松', 'hackathon_closed');
    if (!Number(s.student_entry_enabled)) throw new HttpError(403, '机构尚未开启学员提交入口', 'entry_disabled');
    const w = row(db, 'SELECT * FROM works WHERE id = ?', [req.body?.work_id]);
    if (!w || Number(w.org_id) !== orgId || Number(w.user_id) !== Number(req.user.id)) throw new HttpError(404, '只能提交自己的作品', 'not_found');
    if (w.status !== 'published') throw new HttpError(400, '请先发布作品后再参赛', 'not_published');
    if (row(db, "SELECT id FROM hackathon_submissions WHERE work_id = ? AND status IN ('pending','approved')", [w.id])) throw new HttpError(409, '该作品已参赛', 'duplicate');
    const id=tx(db,()=>{const submissionId=insertRow(db, 'hackathon_submissions', { org_id: orgId, user_id: req.user.id, work_id: w.id, title: String(req.body?.title || w.title).trim(), status: 'pending', created_at: now() });
    audit(req,'hackathon.submit','hackathon_submission',submissionId);return submissionId;});return reply.code(201).send({data:row(db,'SELECT * FROM hackathon_submissions WHERE id=?',[id])});
  });
  app.post('/api/org/hackathon/submit',{preHandler:guard(db,['org_admin','teacher','student'],'hackathon.submit')},submitHackathon);
  app.post('/api/org/hackathon/submissions',{preHandler:guard(db,['org_admin','teacher','student'],'hackathon.submit')},submitHackathon);
  app.post('/api/org/hackathon/submissions/:id/review', { preHandler: guard(db,['org_admin'],'hackathon.review') }, staffWrap(async (req) => {
    const orgId = requireOrg(req);
    const s = row(db, 'SELECT * FROM hackathon_submissions WHERE id = ? AND org_id = ?', [req.params.id, orgId]);
    if (!s) throw new HttpError(404, '提交记录不存在', 'not_found');
    if (s.status !== 'pending') throw new HttpError(409, '该提交已审核', 'already_reviewed');
    if(!row(db,'SELECT w.id FROM works w JOIN users u ON u.id=w.user_id AND u.org_id=w.org_id WHERE w.id=? AND w.org_id=? AND w.user_id=?',[s.work_id,orgId,s.user_id])) throw new HttpError(409,'提交作品或账号归属不符','invalid_state');
    const action = req.body?.action;
    if (!['approve', 'reject'].includes(action)) throw new HttpError(400, 'action 仅支持 approve / reject', 'invalid_action');
    tx(db, () => {
      let points = 0;
      if (action === 'approve') {
        const setting = row(db, 'SELECT * FROM hackathon_settings WHERE org_id = ?', [orgId]);
        points = Number(req.body?.points_awarded ?? setting?.reward_points ?? 0);
        if (!Number.isFinite(points)||points<0) throw new HttpError(400,'奖励积分不合法','invalid_points');
        if (points > 0) addPoints(db, orgId, { userId: s.user_id, kind: 'hackathon_reward', points, note: `黑客松获奖：${s.title}`, refType: 'hackathon_submission', refId: s.id });
      }
      run(db, 'UPDATE hackathon_submissions SET status = ?, review_note = ?, points_awarded = ?, reviewed_at = ? WHERE id = ?', [action === 'approve' ? 'approved' : 'rejected', req.body?.note || '', points, now(), s.id]);
      audit(req,'hackathon.review','hackathon_submission',s.id,{decision:action,points});
    });
    return { data: row(db, 'SELECT * FROM hackathon_submissions WHERE id = ?', [s.id]) };
  }));

  // 机构管理员查看本机构发布/草稿作品（轻量列表；详情与云端文件见 works 路由）
  app.get('/api/org/works', { preHandler: guard(db,['org_admin','teacher','student'],'work.read') }, anyWrap(async (req) => {
    const orgId = requireOrg(req); const q = req.query || {};
    const where = ['w.org_id = ?']; const params = [orgId];
    if (req.user.role === 'student') { where.push('w.user_id = ?'); params.push(req.user.id); }
    if (req.user.role === 'teacher') {where.push(ownClassWork());params.push(req.user.id,req.user.id);}
    if (q.status && q.status !== 'all') { where.push('w.status = ?'); params.push(q.status); }
    if (q.kind && q.kind !== 'all') { where.push('w.kind = ?'); params.push(q.kind); }
    if(q.class_id!==undefined&&q.class_id!==''&&q.class_id!=='all'){
      const classId=Number(q.class_id);if(!Number.isSafeInteger(classId)||classId<1)throw new HttpError(400,'班级编号不合法','invalid_class');
      const cls=loadClass(req,classId);where.push('w.class_id = ?');params.push(cls.id);
    }
    if (q.user_id && q.user_id !== 'all') { where.push('w.user_id = ?'); params.push(Number(q.user_id)); }
    if (q.q) { where.push('w.title LIKE ?'); params.push(`%${q.q}%`); }
    const list = rows(db, `SELECT w.*, u.name AS user_name, c.name AS class_name, (SELECT COUNT(*) FROM work_revisions r WHERE r.work_id = w.id) AS revision_count
      FROM works w LEFT JOIN users u ON u.id = w.user_id AND u.org_id=w.org_id LEFT JOIN classes c ON c.id=w.class_id AND c.org_id=w.org_id WHERE ${where.join(' AND ')} ORDER BY COALESCE(w.updated_at, w.created_at) DESC, w.id DESC LIMIT 300`, params);
    return { data: list, total: list.length };
  }));

  app.get('/api/org/works/analytics', { preHandler: guard(db,['org_admin','teacher'],'report.read') }, staffWrap(async (req) => {
    const orgId = requireOrg(req);
    const base = 'FROM works w LEFT JOIN classes c ON c.id=w.class_id AND c.org_id=w.org_id WHERE w.org_id = ?' + (req.user.role==='teacher'?' AND '+ownClassWork():''); const p=[orgId,...(req.user.role==='teacher'?[req.user.id,req.user.id]:[])];
    return { data: {
      totals: row(db, `SELECT COUNT(*) AS total, SUM(CASE WHEN w.status='published' THEN 1 ELSE 0 END) AS published, SUM(CASE WHEN w.status='draft' THEN 1 ELSE 0 END) AS draft, SUM(CASE WHEN w.status='taken_down' THEN 1 ELSE 0 END) AS taken_down, COALESCE(SUM(w.views),0) AS views ${base}`, p),
      by_kind: rows(db, `SELECT w.kind, COUNT(*) AS total, SUM(CASE WHEN w.status='published' THEN 1 ELSE 0 END) AS published, COALESCE(SUM(w.views),0) AS views ${base} GROUP BY kind ORDER BY total DESC`, p),
      by_class: rows(db, `SELECT w.class_id, c.name AS class_name, COUNT(*) AS total, SUM(CASE WHEN w.status='published' THEN 1 ELSE 0 END) AS published, COALESCE(SUM(w.views),0) AS views ${base} GROUP BY w.class_id ORDER BY total DESC`, p),
      top: rows(db, `SELECT w.id,w.title,w.kind,w.views,w.cover,w.published_at ${base} AND w.status='published' ORDER BY w.views DESC,w.id DESC LIMIT 5`,p),
    } };
  }));

  // Scoped audit and personal consumption (no upstream cost, request content or other users' records).
  app.get('/api/org/permission-audit-logs',{preHandler:guard(db,['org_admin'],['audit.read'])},staffWrap(async req=>{
    const orgId=requireOrg(req), q=req.query||{};
    const page=Math.max(1,Math.trunc(Number(q.page))||1), size=Math.min(200,Math.max(1,Math.trunc(Number(q.page_size))||50));
    const where=['org_id=?'], p=[orgId];
    if(q.action){where.push('action=?');p.push(String(q.action));}
    if(q.user_id){where.push('user_id=?');p.push(Number(q.user_id));}
    const base=' FROM permission_audit_logs WHERE '+where.join(' AND ');
    return {data:rows(db,'SELECT *'+base+' ORDER BY id DESC LIMIT ? OFFSET ?',[...p,size,(page-1)*size]),total:row(db,'SELECT COUNT(*) n'+base,p).n,page,page_size:size};
  }));
  app.get('/api/org/usage/me',{preHandler:guard(db,['org_admin','teacher','student'],'usage.read')},anyWrap(async req=>{
    const orgId=requireOrg(req),uid=req.user.id;
    const totals=row(db,'SELECT COUNT(*) calls,COALESCE(SUM(points),0) points FROM usage_records WHERE org_id=? AND user_id=?',[orgId,uid]);
    const data=rows(db,'SELECT id,model,modality,points,created_at FROM usage_records WHERE org_id=? AND user_id=? ORDER BY id DESC LIMIT 100',[orgId,uid]);
    return {data:{totals,records:data}};
  }));

  // ======================= 教师/学员首页 =======================
  // Aggregate and detail use the same scope. Admin retains the legacy full org summary.
  app.get('/api/org/home', { preHandler: orgAny }, anyWrap(async (req) => {
    const orgId = requireOrg(req); const role = req.user.role; const uid=req.user.id;
    const isAdmin=role==='org_admin', isTeacher=role==='teacher';
    const org = row(db, isAdmin ? 'SELECT id,name,code,status,plan,balance_points,seats_teacher,seats_student,region,contract_end FROM orgs WHERE id=?' : 'SELECT id,name,code,status FROM orgs WHERE id=?',[orgId]);
    const classWhere="c.org_id=? AND c.status='active'"+(isAdmin?'':isTeacher?' AND c.teacher_id=?':' AND EXISTS(SELECT 1 FROM class_members cm WHERE cm.class_id=c.id AND cm.user_id=?)');
    const classParams=[orgId,...(isAdmin?[]:[uid])];
    const workWhere="w.org_id=?"+(isAdmin?'':isTeacher?' AND '+ownClassWork():' AND w.user_id=?');
    const workParams=[orgId,...(isAdmin?[]:isTeacher?[uid,uid]:[uid])];
    const counts = {
      teachers: isAdmin ? Number(row(db,"SELECT COUNT(*) n FROM users WHERE org_id=? AND role='teacher' AND status='active'",[orgId]).n) : isTeacher ? 1 : Number(row(db,`SELECT COUNT(DISTINCT c.teacher_id) n FROM classes c WHERE ${classWhere}`,classParams).n),
      students: isAdmin ? Number(row(db,"SELECT COUNT(*) n FROM users WHERE org_id=? AND role='student' AND status='active'",[orgId]).n) : isTeacher ? Number(row(db,"SELECT COUNT(DISTINCT cm.user_id) n FROM classes c JOIN class_members cm ON cm.class_id=c.id JOIN users u ON u.id=cm.user_id AND u.org_id=c.org_id WHERE c.org_id=? AND c.teacher_id=? AND c.status='active' AND u.role='student' AND u.status='active'",[orgId,uid]).n) : 1,
      classes: Number(row(db,`SELECT COUNT(*) n FROM classes c WHERE ${classWhere}`,classParams).n),
      courses: Number(row(db,"SELECT COUNT(*) n FROM course_series WHERE ((source='official' AND status='published') OR (source='school' AND org_id=?"+(role==='student'?" AND status='published'":'')+") OR (source IN ('school','plaza') AND status='published' AND plaza_status='approved'))",[orgId]).n),
      published_works: Number(row(db,`SELECT COUNT(*) n FROM works w WHERE ${workWhere} AND w.status='published'`,workParams).n),
    };
    let mine={};
    if(role==='student') {
      mine={
        classes: rows(db,`SELECT c.id,c.name,c.teacher_id FROM classes c WHERE ${classWhere}`,classParams),
        works: rows(db,'SELECT id,title,kind,status,cover,updated_at FROM works WHERE org_id=? AND user_id=? ORDER BY COALESCE(updated_at,created_at) DESC LIMIT 6',[orgId,uid]),
        current_meeting: row(db,"SELECT m.id,m.title,m.lesson_id,m.class_id,m.join_code,m.cap_per_student FROM meetings m JOIN meeting_members mm ON mm.meeting_id=m.id JOIN class_members cm ON cm.class_id=m.class_id AND cm.user_id=mm.user_id JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE m.org_id=? AND mm.user_id=? AND m.state='live' AND c.status='active' ORDER BY m.id DESC LIMIT 1",[orgId,uid]) || null,
      };
    } else if(isTeacher) {
      mine={
        classes:rows(db,'SELECT id,name,status,package_id FROM classes WHERE org_id=? AND teacher_id=? ORDER BY id DESC',[orgId,uid]),
        live_meetings:rows(db,"SELECT m.id,m.title,m.class_id,m.lesson_id,m.state,m.join_code FROM meetings m JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE m.org_id=? AND c.teacher_id=? AND m.state='live' ORDER BY m.id DESC",[orgId,uid]),
      };
    } else {
      mine={recent_meetings:rows(db,'SELECT id,title,state,started_at,ended_at FROM meetings WHERE org_id=? ORDER BY id DESC LIMIT 5',[orgId])};
    }
    const usage=row(db,'SELECT COUNT(*) AS calls,COALESCE(SUM(points),0) AS points FROM usage_records WHERE org_id=?'+(isAdmin?'':' AND user_id=?'),[orgId,...(isAdmin?[]:[uid])]);
    const inbox_unread=Number(row(db,'SELECT COUNT(*) n FROM inbox_messages WHERE org_id=? AND read_at IS NULL'+(isAdmin?'':' AND user_id=?'),[orgId,...(isAdmin?[]:[uid])]).n);
    return {data:{org,counts,mine,usage,inbox_unread,kinds:COURSE_KINDS}};
  }));
}
