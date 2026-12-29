// Seat entitlements are per organization and role, based solely on active account rows.
// Call the mutation guards inside the same BEGIN IMMEDIATE transaction as the write.
import { row } from './db.js';
import { HttpError } from './crud.js';
import { orgServiceError } from './org-service-window.js';

const COLUMNS = Object.freeze({ teacher: 'seats_teacher', student: 'seats_student' });
const validCapacity = value => Number.isSafeInteger(value) && value >= 0;
function usage(db, orgId, role) {
  return Number(row(db,"SELECT COUNT(*) AS n FROM users WHERE org_id=? AND role=? AND status='active'",[orgId,role]).n);
}
function occupies(account) {
  return account?.status === 'active' && Object.hasOwn(COLUMNS,account.role);
}

export function assertAccountSeatChange(db, before, after) {
  if (!occupies(after)) return;
  // Existing active members keep their seats even if capacity was exceeded before
  // this feature. Edits and renewals that do not add headcount remain permitted.
  if (occupies(before) && before.role===after.role && Number(before.org_id)===Number(after.org_id)) return;
  const { org_id, role }=after;
  const org=row(db,'SELECT seats_teacher,seats_student FROM orgs WHERE id=?',[org_id]);
  const cap=org?.[COLUMNS[role]];
  if (!validCapacity(cap) || usage(db,org_id,role)>=cap) {
    const name=role==='teacher'?'教师':'学员';
    throw new HttpError(409,`本机构${name}席位不足或配置无效，请联系平台管理员调整席位`,'seat_limit_reached');
  }
}

export function validateSeatCapacityChanges(db, raw, data, existing) {
  for (const [role,column] of Object.entries(COLUMNS)) {
    if (!Object.hasOwn(raw||{},column)) continue;
    const next=raw[column];
    // registerCrud cleans booleans/objects before hooks; check the original JSON
    // instead of letting SQLite coerce input such as "1", true, null or 1.5.
    if (!validCapacity(next)) throw new HttpError(400,'席位数量必须为非负安全整数（0 表示无席位）','invalid_seat_capacity');
    if (existing) {
      const previous=existing[column];
      // Legacy overage may be retained or relieved by an increase, not widened
      // by decreasing capacity below occupied seats. Invalid old values must
      // be repaired to at least the current occupied count.
      if ((!validCapacity(previous) || next<previous) && next<usage(db,existing.id,role)) {
        const name=role==='teacher'?'教师':'学员';
        throw new HttpError(409,`不能将${name}席位降低至当前启用账号数量以下`,'seat_capacity_below_usage');
      }
    }
    data[column]=next;
  }
}

export function orgEntitlements(db, org) {
  const roleUsage = role => {
    const cap=org[COLUMNS[role]],used=usage(db,org.id,role);
    return validCapacity(cap)
      ? {capacity:cap,used,remaining:Math.max(0,cap-used),over_capacity:used>cap}
      : {capacity:null,used,remaining:0,over_capacity:true};
  };
  const issue=orgServiceError(org);
  const contract_state=org.status!=='active'?'unavailable':!issue?'active'
    : issue.code==='org_service_not_started'?'not_started'
    : issue.code==='org_service_expired'?'expired':'unavailable';
  return {
    teacher:roleUsage('teacher'),student:roleUsage('student'),
    contract_start:typeof org.contract_start==='string'&&org.contract_start!==''?org.contract_start:null,
    contract_end:typeof org.contract_end==='string'&&org.contract_end!==''?org.contract_end:null,
    contract_state,
  };
}
