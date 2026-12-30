-- Historical v31 trigger definitions, copied from the predecessor schema for synthetic migration testing.
CREATE TRIGGER IF NOT EXISTS guardian_link_revoke_sessions AFTER UPDATE OF status ON guardian_links
WHEN NEW.status='revoked' AND OLD.status<>'revoked'
BEGIN UPDATE guardian_sessions SET revoked_ms=COALESCE(revoked_ms,NEW.revoked_ms) WHERE link_id=NEW.id AND revoked_ms IS NULL; END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_student_change AFTER UPDATE OF status,role,org_id ON users
WHEN NEW.status IS NOT OLD.status OR NEW.role IS NOT OLD.role OR NEW.org_id IS NOT OLD.org_id
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE student_id=OLD.id AND status IN ('pending','active'); END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_student_delete AFTER DELETE ON users
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE student_id=OLD.id AND status IN ('pending','active'); END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_org_change AFTER UPDATE OF status ON orgs WHEN NEW.status IS NOT OLD.status
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE org_id=OLD.id AND status IN ('pending','active'); END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_org_delete AFTER DELETE ON orgs
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE org_id=OLD.id AND status IN ('pending','active'); END;
CREATE TRIGGER IF NOT EXISTS guardian_notice_cancel_on_link_revoke AFTER UPDATE OF status ON guardian_links
WHEN NEW.status='revoked' AND OLD.status<>'revoked'
BEGIN
 UPDATE guardian_notice_preferences SET internal_enabled=0,opted_out_ms=NEW.revoked_ms,updated_ms=MAX(updated_ms,NEW.revoked_ms)
 WHERE account_id IN (SELECT id FROM guardian_accounts WHERE link_id=NEW.id) AND link_id=NEW.id AND org_id=NEW.org_id;
 UPDATE guardian_notices SET status='cancelled',cancelled_ms=MAX(created_ms,NEW.revoked_ms)
 WHERE org_id=NEW.org_id AND link_id=NEW.id AND status='unread';
END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_base_revoke AFTER UPDATE OF status ON guardian_links
 WHEN NEW.status='revoked' AND OLD.status<>'revoked'
 BEGIN
  UPDATE guardian_academic_permissions SET org_authorized=0,guardian_authorized=0,revision=revision+1,updated_ms=MAX(updated_ms,COALESCE(NEW.revoked_ms,CAST(strftime('%s','now') AS INTEGER)*1000))
   WHERE link_id=NEW.id AND (org_authorized=1 OR guardian_authorized=1);
  INSERT INTO guardian_academic_events(link_id,org_id,revision,actor_role,actor_id,action,created_ms)
   SELECT p.link_id,p.org_id,p.revision,'system',NULL,'link_revoked',p.updated_ms FROM guardian_academic_permissions p WHERE p.link_id=NEW.id AND NOT EXISTS(SELECT 1 FROM guardian_academic_events e WHERE e.link_id=p.link_id AND e.revision=p.revision);
 END;

-- Exact pre-v32 public-card retirement text; current migration replaces trigger definitions only.
CREATE TRIGGER IF NOT EXISTS safety_public_share_retire_update AFTER UPDATE ON student_safety_consents
WHEN NEW.scope='public_share'
BEGIN UPDATE public_work_shares SET status='revoked',token_digest=NULL,revoked_at=datetime('now'),revoked_by=NEW.revoked_by,revocation_reason='学生公开分享监护许可已变更，须重新申请',revision=revision+1
 WHERE org_id=NEW.org_id AND owner_id=NEW.student_id AND owner_role='student' AND status IN ('pending','approved'); END;
CREATE TRIGGER IF NOT EXISTS safety_public_share_retire_insert AFTER INSERT ON student_safety_consents
WHEN NEW.scope='public_share'
BEGIN UPDATE public_work_shares SET status='revoked',token_digest=NULL,revoked_at=datetime('now'),revoked_by=NEW.revoked_by,revocation_reason='学生公开分享监护许可需独立审核',revision=revision+1
 WHERE org_id=NEW.org_id AND owner_id=NEW.student_id AND owner_role='student' AND status IN ('pending','approved'); END;
