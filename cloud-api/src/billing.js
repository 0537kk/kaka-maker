// 计费领域服务：支付归属独立，学员开通和套餐发放同事务。
import { row, run, tx, now, addPoints, parseJson } from './db.js';
import { HttpError } from './crud.js';
import { assertAccountSeatChange } from './seat-entitlements.js';
import { renewPackageDate, normalizeMonths } from './package-rules.js';
import { loadSalePackage } from './student-order-intent.js';
export { payRechargeOrder } from './payment-orders.js';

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
    if (o.status === 'activated') return { order:o,granted_points:o.granted_points??null,idempotent:true };
    if (!['draft', 'paid'].includes(o.status)) throw new HttpError(409, `订单状态为 ${o.status}，不能开通`, 'invalid_state');
    const student = row(db, 'SELECT * FROM users WHERE id = ?', [o.student_id]);
    if (!student || Number(student.org_id)!==Number(o.org_id) || !['teacher','student'].includes(student.role)) throw new HttpError(404,'学员不存在或归属不符','not_found');
    if(student.status==='deleted') throw new HttpError(409,'已删除账号不能开通','invalid_state');
    const pkg=loadSalePackage(db,o.org_id,o.package_id);
    if(!['package','combo','booster'].includes(o.kind))throw new HttpError(409,'历史订单类型无效','invalid_order_kind');
    validateOrderScope(db,o.org_id,parseJson(o.scope_json,{}));
    const months=normalizeMonths(o.months,409),before=student.package_expire_at??null;
    let after=before;
    const granted=(pkg?.monthly_points??0)*months,current=row(db,'SELECT balance_points FROM orgs WHERE id=?',[o.org_id])?.balance_points;
    if(!Number.isSafeInteger(granted)||granted<0||!Number.isSafeInteger(current)||current<0||!Number.isSafeInteger(current+granted))throw new HttpError(409,'套餐发放积分超出安全范围，请核对套餐及机构余额','package_points_overflow');
    if(o.kind!=='booster'){
      const status=student.status==='disabled'?'disabled':'active';
      assertAccountSeatChange(db,student,{...student,status});
      if(pkg)after=renewPackageDate(before,months);
      if(pkg||status!==student.status)run(db,`UPDATE users SET package_id=?,package_expire_at=?,status=?,
        token_version=COALESCE(token_version,0)+? WHERE id=?`,
        [pkg?.id??student.package_id??null,after,status,status!==student.status?1:0,student.id]);
    }
    if(granted>0)addPoints(db,o.org_id,{userId:student.id,kind:o.kind==='booster'?'booster_grant':'package_grant',points:granted,note:`${pkg.name} × ${months} 月`,refType:'student_order',refId:o.id});
    run(db,"UPDATE student_orders SET status='activated',activated_at=?,granted_points=?,package_expire_before=?,package_expire_after=? WHERE id=?",[now(),granted,before,after,o.id]);
    return {order:row(db,'SELECT * FROM student_orders WHERE id=?',[o.id]),granted_points:granted,idempotent:false};
  };
  return withinTransaction ? execute() : tx(db,execute);
}
