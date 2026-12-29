// 计费领域服务：模拟支付回调（幂等）、学员开通、套餐发放
import { row, run, tx, now, addPoints, parseJson } from './db.js';
import { HttpError } from './crud.js';

export function payRechargeOrder(db, orderId) {
  return tx(db, () => {
    const o = row(db, 'SELECT * FROM recharge_orders WHERE id = ?', [orderId]);
    if (!o) throw new HttpError(404, '充值订单不存在', 'not_found');
    if (o.status === 'paid') return { order: o, idempotent: true };
    if (o.user_id != null && !row(db,'SELECT id FROM users WHERE id=? AND org_id=?',[o.user_id,o.org_id])) throw new HttpError(409,'订单账号归属不符','invalid_state');
    if (o.status !== 'pending') throw new HttpError(409, `订单状态为 ${o.status}，不能支付`, 'invalid_state');
    run(db, "UPDATE recharge_orders SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'pending'", [now(), o.id]);
    addPoints(db, o.org_id, { userId: o.user_id, kind: 'recharge', points: o.points, note: `在线充值 ¥${o.amount}`, refType: 'recharge_order', refId: o.id });
    return { order: row(db, 'SELECT * FROM recharge_orders WHERE id = ?', [o.id]), idempotent: false };
  });
}

export function validateOrderScope(db, orgId, scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new HttpError(400,'订单范围不合法','invalid_scope');
  const {class_id,class_ids} = scope;
  if (class_ids !== undefined && !Array.isArray(class_ids)) throw new HttpError(400,'班级范围不合法','invalid_scope');
  const ids = [...new Set([...(class_id != null ? [class_id] : []),...(class_ids || [])].map(Number))];
  for(const id of ids) if(!Number.isInteger(id)||!row(db,"SELECT id FROM classes WHERE id=? AND org_id=? AND status='active'",[id,orgId])) throw new HttpError(400,'所选班级不属于本机构或已归档','invalid_class');
  return {...scope,...(class_id != null?{class_id:Number(class_id)}:{}),...(class_ids !== undefined?{class_ids:ids}:{})};
}
export function activateStudentOrder(db, orderId, {withinTransaction=false}={}) {
  const execute = () => {
    const o = row(db, 'SELECT * FROM student_orders WHERE id = ?', [orderId]);
    if (!o) throw new HttpError(404, '开通订单不存在', 'not_found');
    if (o.status === 'activated') return { order: o, idempotent: true };
    if (!['draft', 'paid'].includes(o.status)) throw new HttpError(409, `订单状态为 ${o.status}，不能开通`, 'invalid_state');
    const pkg = o.package_id ? row(db, 'SELECT * FROM billing_packages WHERE id = ?', [o.package_id]) : null;
    const student = row(db, 'SELECT * FROM users WHERE id = ?', [o.student_id]);
    if (!student || Number(student.org_id)!==Number(o.org_id) || !['teacher','student'].includes(student.role)) throw new HttpError(404,'学员不存在或归属不符','not_found');
    if(student.status==='deleted') throw new HttpError(409,'已删除账号不能开通','invalid_state');
    if (o.package_id != null && (!pkg || Number(pkg.org_id)!==Number(o.org_id))) throw new HttpError(400,'套餐归属不符','invalid_package');
    validateOrderScope(db,o.org_id,parseJson(o.scope_json,{}));
    const months = Math.max(1, Number(o.months) || 1);
    const expire = new Date();
    expire.setMonth(expire.getMonth() + months);
    const expireStr = expire.toISOString().slice(0, 10);
    run(db, 'UPDATE users SET package_id = ?, package_expire_at = ?, valid_until = COALESCE(valid_until, ?), status = CASE WHEN status = \'disabled\' THEN status ELSE \'active\' END, token_version = COALESCE(token_version,0) + 1 WHERE id = ?', [pkg?.id ?? o.package_id ?? null, expireStr, expireStr, student.id]);
    let granted = 0;
    if (pkg && Number(pkg.monthly_points) > 0) {
      granted = Number(pkg.monthly_points) * months;
      addPoints(db, o.org_id, { userId: o.student_id, kind: 'package_grant', points: granted, note: `${pkg.name} × ${months} 月（学员 ${student.name}）`, refType: 'student_order', refId: o.id });
    }
    run(db, "UPDATE student_orders SET status = 'activated', activated_at = ? WHERE id = ?", [now(), o.id]);
    return { order: row(db, 'SELECT * FROM student_orders WHERE id = ?', [o.id]), granted_points: granted, idempotent: false };
  };
  return withinTransaction ? execute() : tx(db,execute);
}
