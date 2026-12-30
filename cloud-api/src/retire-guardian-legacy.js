// Schema v32 migration only. Retain legacy history offline but make every
// former visitor credential/permission permanently inert. Never infer new
// permissions, hard-delete records, or touch institutional/student safeguards.
const TABLES=[
 'guardian_links','guardian_accounts','guardian_sessions','guardian_rate_events',
 'guardian_notice_org_settings','guardian_notice_preferences','guardian_notices',
 'guardian_academic_permissions','guardian_academic_events','org_notify_settings','mp_visitors',
];
const OPERATIONAL_TRIGGERS=[
 'guardian_link_revoke_sessions','guardian_revoke_on_student_change','guardian_revoke_on_student_delete',
 'guardian_revoke_on_org_change','guardian_revoke_on_org_delete','guardian_notice_cancel_on_link_revoke',
 'guardian_academic_base_revoke',
];
// Called inside the application's single BEGIN IMMEDIATE schema transaction.
// Drop trigger cascades before updating states so already-revoked/read/opted-out
// historical records retain their original timestamps and evidence.
export function retireGuardianLegacy(db,version,at=Date.now()){
 for(const trigger of OPERATIONAL_TRIGGERS)db.exec('DROP TRIGGER IF EXISTS '+trigger);
 if(version<32){
  db.prepare(`UPDATE guardian_sessions SET revoked_ms=MAX(issued_ms,?) WHERE revoked_ms IS NULL`).run(at);
  db.prepare(`UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,COALESCE(claimed_ms,created_ms),?)
   WHERE status IN('pending','active')`).run(at);
  db.prepare(`UPDATE guardian_notice_org_settings SET internal_enabled=0,updated_ms=MAX(updated_ms,?) WHERE internal_enabled=1`).run(at);
  db.prepare(`UPDATE guardian_notice_preferences SET internal_enabled=0,opted_out_ms=MAX(COALESCE(opted_in_ms,updated_ms),updated_ms,?),updated_ms=MAX(updated_ms,?)
   WHERE internal_enabled=1`).run(at,at);
  db.prepare(`UPDATE guardian_notices SET status='cancelled',cancelled_ms=MAX(created_ms,?) WHERE status='unread'`).run(at);
  // Add one system retirement event for precisely each active academic
  // authorization; unchanged historic events and already-revoked rows stay.
  db.prepare(`INSERT INTO guardian_academic_events(link_id,org_id,revision,actor_role,actor_id,action,created_ms)
   SELECT link_id,org_id,revision+1,'system',NULL,'link_revoked',MAX(updated_ms,?)
   FROM guardian_academic_permissions WHERE org_authorized=1 OR guardian_authorized=1`).run(at);
  db.prepare(`UPDATE guardian_academic_permissions SET org_authorized=0,guardian_authorized=0,revision=revision+1,updated_ms=MAX(updated_ms,?)
   WHERE org_authorized=1 OR guardian_authorized=1`).run(at);
  // Legacy unverified WeChat notification fields are no longer a usable
  // configuration. Keep the row and historical schedule/timestamp.
  db.exec(`UPDATE org_notify_settings SET master_enabled=0,bound=0 WHERE master_enabled IS NOT 0 OR bound IS NOT 0`);
 }
 const active=[
  "SELECT 1 FROM guardian_links WHERE status<>'revoked' OR invite_digest IS NOT NULL OR revoked_ms IS NULL",
  "SELECT 1 FROM guardian_sessions WHERE revoked_ms IS NULL",
  "SELECT 1 FROM guardian_notice_org_settings WHERE internal_enabled<>0",
  "SELECT 1 FROM guardian_notice_preferences WHERE internal_enabled<>0",
  "SELECT 1 FROM guardian_notices WHERE status='unread'",
  "SELECT 1 FROM guardian_academic_permissions WHERE org_authorized<>0 OR guardian_authorized<>0",
  "SELECT 1 FROM org_notify_settings WHERE master_enabled IS NOT 0 OR bound IS NOT 0",
 ];
 if(active.some(sql=>db.prepare(sql+' LIMIT 1').get()))throw new Error('退役家长历史仍存在有效凭据或授权，请人工核查历史备份');
 // Archive-only storage. No app feature writes it anymore. Freeze all
 // legacy tables, including digests and delivery/audit history, so accidental
 // old writer, re-enable or INSERT OR REPLACE cannot reactivate a credential.
 for(const table of TABLES)for(const op of ['insert','update','delete']){
  db.exec(`CREATE TRIGGER IF NOT EXISTS retired_guardian_${table}_${op}
   BEFORE ${op.toUpperCase()} ON ${table}
   BEGIN SELECT RAISE(ABORT,'retired historical feature'); END;`);
 }
}
