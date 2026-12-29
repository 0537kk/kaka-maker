// In the same account CRUD transaction, invalidate only credentials tied to
// the affected identity. This is orthogonal to billing and seat occupancy.
import { row, run } from './db.js';
import { HttpError } from './crud.js';
import { accountExpiryError } from './account-expiry.js';

export function assertPermanentPlatformAdmin(db,before,after) {
  if (before.role!=='platform_admin' && after.role!=='platform_admin') return;
  if (after.role==='platform_admin' && after.status==='active' && after.org_id==null && after.account_expires_at===null) return;
  const count=row(db,"SELECT COUNT(*) n FROM users WHERE id<>? AND role='platform_admin' AND status='active' AND org_id IS NULL AND account_expires_at IS NULL",[before.id]).n;
  if(!Number(count)) throw new HttpError(409,'必须保留至少一个无到期时间的有效平台总管理员','last_permanent_admin');
}

export function retireAccountExpiryCredentials(db,before,after,actorId,at=Date.now()) {
  if(before.account_expires_at===after.account_expires_at)return {};
  // An unredeemed handoff has issuer + recipient identity but only a recipient
  // token-version snapshot. Retire both directions to avoid reviving an old
  // issuer's authorization when their lifetime is extended.
  const handoffsRetired=Number(run(db,'UPDATE handoffs SET used=1 WHERE used=0 AND (user_id=? OR issued_by=?)',[before.id,before.id]).changes);
  let guardianSessionsRevoked=0,publicLinksRetired=0;
  if(before.role==='student'||after.role==='student'){
    guardianSessionsRevoked=Number(run(db,`UPDATE guardian_sessions SET revoked_ms=MAX(issued_ms,?)
      WHERE revoked_ms IS NULL AND link_id IN
      (SELECT id FROM guardian_links WHERE student_id=? AND (org_id=? OR org_id=?))`,
      [at,before.id,before.org_id??null,after.org_id??null]).changes);
  }
  // Preserve approval and immutable snapshot/issuance history. A genuine gap
  // in service or invalid legacy expiry must never restore a previous bearer;
  // normal valid-to-valid extension preserves links.
  if(accountExpiryError(before,at)||accountExpiryError(after,at)){
    publicLinksRetired=Number(run(db,`UPDATE public_work_shares SET status='revoked',token_digest=NULL,revoked_at=?,revoked_by=?,
      revocation_reason='作品账号有效期已变更，历史公开链接不自动恢复',revision=revision+1
      WHERE owner_id=? AND (org_id=? OR org_id=?) AND status='approved' AND token_digest IS NOT NULL`,
      [new Date(at).toISOString(),actorId,before.id,before.org_id??null,after.org_id??null]).changes);
  }
  return {account_expiry_changed:true,handoffs_retired:handoffsRetired,guardian_sessions_revoked:guardianSessionsRevoked,public_links_retired:publicLinksRetired};
}
