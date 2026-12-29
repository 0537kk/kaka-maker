-- 咔咔创客 云端 SQLite schema（与 analysis/original-architecture 报告对齐；SQLite 为本地/单机默认，表结构保持可迁移到 PostgreSQL）
CREATE TABLE IF NOT EXISTS orgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, code TEXT UNIQUE, contact TEXT, phone TEXT, region TEXT, address TEXT,
  status TEXT DEFAULT 'active', plan TEXT DEFAULT 'standard',
  seats_teacher INTEGER DEFAULT 5, seats_student INTEGER DEFAULT 100, balance_points INTEGER DEFAULT 0,
  contract_start TEXT, contract_end TEXT, notes TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('platform_admin','org_admin','teacher','student')),
  org_id INTEGER, status TEXT DEFAULT 'active', package_id INTEGER, package_expire_at TEXT, valid_until TEXT,
  account_expires_at TEXT DEFAULT NULL, must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN (0,1)),
  deleted_at TEXT, last_login_at TEXT, token_version INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sms_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, code TEXT, purpose TEXT, expires_at TEXT, used INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS login_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, phone TEXT, role TEXT, org_id INTEGER, ip TEXT, ua TEXT, result TEXT, reason TEXT, created_at TEXT DEFAULT (datetime('now')));
-- Authentication security state stores keyed digests/ciphertext only, never raw IPs, secrets or OTP/recovery codes.
CREATE TABLE IF NOT EXISTS login_failure_buckets (
  scope TEXT NOT NULL CHECK(scope IN ('login_pair','login_ip','mfa_pair','mfa_ip','reauth_pair','reauth_ip')),
  digest TEXT NOT NULL, failures INTEGER NOT NULL CHECK(failures>=0), expires_ms INTEGER NOT NULL,
  PRIMARY KEY(scope,digest)
);
CREATE INDEX IF NOT EXISTS idx_login_failure_expiry ON login_failure_buckets(expires_ms);
CREATE TABLE IF NOT EXISTS auth_mfa_accounts (
  user_id INTEGER PRIMARY KEY, secret_ciphertext TEXT NOT NULL, last_step INTEGER NOT NULL,
  enabled_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_mfa_enrollments (
  user_id INTEGER PRIMARY KEY, token_digest TEXT NOT NULL UNIQUE, secret_ciphertext TEXT NOT NULL,
  token_version INTEGER NOT NULL, created_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_mfa_enrollment_expiry ON auth_mfa_enrollments(expires_ms);
CREATE TABLE IF NOT EXISTS auth_mfa_recovery_codes (
  user_id INTEGER NOT NULL, code_digest TEXT NOT NULL, created_ms INTEGER NOT NULL, used_ms INTEGER,
  PRIMARY KEY(user_id,code_digest)
);
CREATE TABLE IF NOT EXISTS auth_mfa_challenges (
  token_digest TEXT PRIMARY KEY, user_id INTEGER NOT NULL, token_version INTEGER NOT NULL,
  issued_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenge_expiry ON auth_mfa_challenges(expires_ms);
CREATE INDEX IF NOT EXISTS idx_auth_mfa_challenge_user ON auth_mfa_challenges(user_id,issued_ms);
CREATE TABLE IF NOT EXISTS handoffs (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE, user_id INTEGER, meeting_id INTEGER, expires_at TEXT, used INTEGER DEFAULT 0, issued_by INTEGER, user_token_version INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS account_policies (org_id INTEGER PRIMARY KEY, unified_activation INTEGER DEFAULT 0, updated_at TEXT);
CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, name TEXT NOT NULL, teacher_id INTEGER,
  mode TEXT DEFAULT 'live', status TEXT DEFAULT 'active', package_id INTEGER, schedule_mode TEXT DEFAULT 'custom',
  schedule_json TEXT DEFAULT '[]', note TEXT, revision INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT, archived_at TEXT
);
CREATE TABLE IF NOT EXISTS class_members (id INTEGER PRIMARY KEY AUTOINCREMENT, class_id INTEGER, user_id INTEGER, joined_at TEXT DEFAULT (datetime('now')), UNIQUE(class_id,user_id));
CREATE TABLE IF NOT EXISTS course_series (
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, source TEXT DEFAULT 'school' CHECK(source IN ('official','school','plaza')),
  origin_series_id INTEGER, title TEXT NOT NULL, description TEXT, grade TEXT, difficulty INTEGER DEFAULT 3, cover TEXT,
  status TEXT DEFAULT 'published', plaza_status TEXT, plaza_note TEXT, version INTEGER DEFAULT 1, tags TEXT DEFAULT '[]', created_by INTEGER,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT
);
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT, series_id INTEGER, position INTEGER DEFAULT 0, title TEXT NOT NULL, summary TEXT,
  minutes INTEGER DEFAULT 40, points_estimate INTEGER DEFAULT 100, status TEXT DEFAULT 'published', created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS lesson_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lesson_id INTEGER, "group" TEXT DEFAULT '课件', title TEXT, kind TEXT, file_path TEXT, url TEXT, content TEXT, meta_json TEXT DEFAULT '{}', sort INTEGER DEFAULT 0, blob_id INTEGER, preview_blob_id INTEGER
);
-- v20 managed private teaching attachments. Legacy lesson_assets remain metadata only.
CREATE TABLE IF NOT EXISTS course_asset_blobs(
 id INTEGER PRIMARY KEY AUTOINCREMENT,storage_key TEXT NOT NULL UNIQUE,owner_org_id INTEGER,filename TEXT NOT NULL,
 format TEXT NOT NULL CHECK(format IN ('pptx','pdf','mp4','png','jpeg')),mime TEXT NOT NULL,size_bytes INTEGER NOT NULL CHECK(size_bytes>0),sha256 TEXT NOT NULL,
 allow_cross_org_copy INTEGER NOT NULL CHECK(allow_cross_org_copy IN (0,1)),state TEXT NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','retired')),
 created_by INTEGER NOT NULL,created_at TEXT NOT NULL,retired_at TEXT,purged_at TEXT
);
CREATE TABLE IF NOT EXISTS course_asset_uploads(
 upload_id TEXT PRIMARY KEY,actor_id INTEGER NOT NULL,actor_org_id INTEGER,owner_org_id INTEGER,lesson_id INTEGER NOT NULL,request_digest TEXT NOT NULL,intent_hash TEXT NOT NULL,
 filename TEXT NOT NULL,title TEXT NOT NULL,asset_group TEXT NOT NULL,sort INTEGER NOT NULL,format TEXT NOT NULL,size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
 allow_cross_org_copy INTEGER NOT NULL CHECK(allow_cross_org_copy IN (0,1)),status TEXT NOT NULL CHECK(status IN ('pending','writing','completed','failed','expired')),
 created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,asset_id INTEGER,expected_sha256 TEXT,content_sha256 TEXT,
 retained_bytes INTEGER NOT NULL DEFAULT 0 CHECK(retained_bytes BETWEEN 0 AND size_bytes),
 CHECK((status='completed' AND content_sha256 IS NOT NULL AND asset_id IS NOT NULL AND retained_bytes=0) OR (status<>'completed' AND content_sha256 IS NULL AND asset_id IS NULL)),UNIQUE(actor_id,request_digest)
);
CREATE INDEX IF NOT EXISTS idx_course_asset_uploads_quota ON course_asset_uploads(owner_org_id,status,expires_ms);
CREATE INDEX IF NOT EXISTS idx_course_asset_blobs_owner ON course_asset_blobs(owner_org_id,state,purged_at);
CREATE TABLE IF NOT EXISTS prompt_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, lesson_id INTEGER, title TEXT, body TEXT, summary TEXT, category TEXT, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS prompt_overrides (lesson_id INTEGER, teacher_id INTEGER, title TEXT, body TEXT, summary TEXT, updated_at TEXT, PRIMARY KEY(lesson_id,teacher_id));
CREATE TABLE IF NOT EXISTS lesson_notes (lesson_id INTEGER, teacher_id INTEGER, body TEXT, updated_at TEXT, PRIMARY KEY(lesson_id,teacher_id));
CREATE TABLE IF NOT EXISTS lesson_examples (id INTEGER PRIMARY KEY AUTOINCREMENT, lesson_id INTEGER, work_id INTEGER, title TEXT, cover TEXT, sort INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS meetings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, class_id INTEGER, lesson_id INTEGER, opened_by INTEGER, title TEXT,
  state TEXT DEFAULT 'live', join_code TEXT, cap_per_student INTEGER DEFAULT 5, revision INTEGER DEFAULT 1, started_at TEXT DEFAULT (datetime('now')), ended_at TEXT
);
CREATE TABLE IF NOT EXISTS meeting_members (meeting_id INTEGER, user_id INTEGER, joined_at TEXT DEFAULT (datetime('now')), PRIMARY KEY(meeting_id,user_id));
CREATE TABLE IF NOT EXISTS meeting_prompts (id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id INTEGER, user_id INTEGER, content TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS usage_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, user_id INTEGER, meeting_id INTEGER, model TEXT, modality TEXT DEFAULT 'chat',
  input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, points INTEGER DEFAULT 0, upstream_cost REAL DEFAULT 0, source TEXT, detail TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS point_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, user_id INTEGER, kind TEXT, points INTEGER, balance_after INTEGER, note TEXT, ref_type TEXT, ref_id INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS billing_packages (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, name TEXT, monthly_points INTEGER DEFAULT 0, monthly_price REAL DEFAULT 0, features_json TEXT DEFAULT '[]', allowed_models TEXT DEFAULT NULL, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS student_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, student_id INTEGER, package_id INTEGER, kind TEXT DEFAULT 'package', months INTEGER DEFAULT 1, amount REAL DEFAULT 0, status TEXT DEFAULT 'draft', scope_json TEXT DEFAULT '{}', note TEXT, created_at TEXT DEFAULT (datetime('now')), activated_at TEXT, granted_points INTEGER, package_expire_before TEXT, package_expire_after TEXT);
CREATE TABLE IF NOT EXISTS student_order_requests (org_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, operation TEXT NOT NULL CHECK(operation IN ('direct','batch')), request_digest TEXT NOT NULL, intent_hash TEXT NOT NULL, order_ids_json TEXT NOT NULL, unified_activation INTEGER NOT NULL CHECK(unified_activation IN (0,1)), created_at TEXT NOT NULL, PRIMARY KEY(org_id,actor_id,operation,request_digest));
CREATE TRIGGER IF NOT EXISTS student_order_request_no_update BEFORE UPDATE ON student_order_requests BEGIN SELECT RAISE(ABORT,'immutable student order request'); END;
CREATE TRIGGER IF NOT EXISTS student_order_request_no_delete BEFORE DELETE ON student_order_requests BEGIN SELECT RAISE(ABORT,'immutable student order request'); END;
CREATE TRIGGER IF NOT EXISTS student_order_request_no_replace BEFORE INSERT ON student_order_requests
 WHEN EXISTS(SELECT 1 FROM student_order_requests r WHERE r.org_id=NEW.org_id AND r.actor_id=NEW.actor_id AND r.operation=NEW.operation AND r.request_digest=NEW.request_digest)
 BEGIN SELECT RAISE(ABORT,'immutable student order request'); END;

CREATE TABLE IF NOT EXISTS recharge_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, user_id INTEGER, amount REAL DEFAULT 0, points INTEGER DEFAULT 0, status TEXT DEFAULT 'pending', pay_method TEXT DEFAULT 'wechat', channel TEXT DEFAULT 'mock', out_trade_no TEXT, created_at TEXT DEFAULT (datetime('now')), paid_at TEXT);
CREATE TABLE IF NOT EXISTS works (
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, user_id INTEGER, class_id INTEGER, meeting_id INTEGER, project_id TEXT, title TEXT NOT NULL, kind TEXT DEFAULT 'web', description TEXT, cover TEXT,
  status TEXT DEFAULT 'draft', current_revision_id INTEGER, published_revision_id INTEGER, views INTEGER DEFAULT 0,
  privacy_draft_proof INTEGER NOT NULL DEFAULT 0 CHECK(privacy_draft_proof IN(0,1)),
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT, published_at TEXT, takedown_reason TEXT
);
CREATE TABLE IF NOT EXISTS work_revisions (id INTEGER PRIMARY KEY AUTOINCREMENT, work_id INTEGER, number INTEGER, manifest_json TEXT DEFAULT '[]', note TEXT, storage_dir TEXT, size_bytes INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS cloud_kv (work_id INTEGER, key TEXT, value_json TEXT, updated_at TEXT, PRIMARY KEY(work_id,key));
CREATE TABLE IF NOT EXISTS hackathon_settings (org_id INTEGER PRIMARY KEY, season TEXT, reward_points INTEGER DEFAULT 100, student_entry_enabled INTEGER DEFAULT 1, status TEXT DEFAULT 'active', updated_at TEXT);
CREATE TABLE IF NOT EXISTS hackathon_submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, user_id INTEGER, work_id INTEGER, title TEXT, status TEXT DEFAULT 'pending', review_note TEXT, points_awarded INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), reviewed_at TEXT);
CREATE TABLE IF NOT EXISTS teacher_trainings (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, title TEXT, description TEXT, cover TEXT, minutes INTEGER DEFAULT 0, status TEXT DEFAULT 'published', created_by INTEGER, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS training_lessons (id INTEGER PRIMARY KEY AUTOINCREMENT, training_id INTEGER, position INTEGER DEFAULT 0, title TEXT, summary TEXT, minutes INTEGER DEFAULT 10, resource_url TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS training_progress (user_id INTEGER, lesson_id INTEGER, status TEXT DEFAULT 'completed', updated_at TEXT, PRIMARY KEY(user_id,lesson_id));
CREATE TABLE IF NOT EXISTS material_categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS creative_materials (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, category_id INTEGER, title TEXT, type TEXT, url TEXT, cover TEXT, tags TEXT DEFAULT '[]', status TEXT DEFAULT 'published', downloads INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), blob_id INTEGER, revision INTEGER NOT NULL DEFAULT 1, delivery_requests INTEGER NOT NULL DEFAULT 0, updated_at TEXT);
CREATE TABLE IF NOT EXISTS creative_material_blobs (
 id INTEGER PRIMARY KEY AUTOINCREMENT,storage_key TEXT NOT NULL UNIQUE,owner_org_id INTEGER,filename TEXT NOT NULL,format TEXT NOT NULL CHECK(format IN ('png','jpeg','mp4','wav','pdf','pptx')),
 mime TEXT NOT NULL,size_bytes INTEGER NOT NULL CHECK(size_bytes>0),sha256 TEXT NOT NULL,allow_project_use INTEGER NOT NULL CHECK(allow_project_use IN(0,1)),license_note TEXT NOT NULL,created_by INTEGER NOT NULL,created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS creative_material_uploads (
 upload_id TEXT PRIMARY KEY,actor_id INTEGER NOT NULL,actor_org_id INTEGER,owner_org_id INTEGER,request_digest TEXT NOT NULL,intent_hash TEXT NOT NULL,intent_json TEXT NOT NULL,
 size_bytes INTEGER NOT NULL CHECK(size_bytes>0),status TEXT NOT NULL CHECK(status IN('pending','writing','completed','failed','expired')),created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,
 material_id INTEGER,retained_bytes INTEGER NOT NULL DEFAULT 0 CHECK(retained_bytes BETWEEN 0 AND size_bytes),
 UNIQUE(actor_id,request_digest),CHECK((status='completed' AND material_id IS NOT NULL AND retained_bytes=0) OR (status<>'completed' AND material_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_creative_blob_owner ON creative_material_blobs(owner_org_id);
CREATE INDEX IF NOT EXISTS idx_creative_upload_hold ON creative_material_uploads(owner_org_id,status,expires_ms);
CREATE TABLE IF NOT EXISTS promo_materials (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, title TEXT, usage TEXT, cover TEXT, description TEXT, url TEXT, sort INTEGER DEFAULT 0, downloads INTEGER DEFAULT 0, status TEXT DEFAULT 'published', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS knowledge_bases (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, name TEXT, description TEXT, doc_count INTEGER DEFAULT 0, status TEXT DEFAULT 'published', agent_enabled INTEGER NOT NULL DEFAULT 0, student_visible INTEGER NOT NULL DEFAULT 0, student_approved_at TEXT, student_approved_by INTEGER, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS knowledge_docs (id INTEGER PRIMARY KEY AUTOINCREMENT, kb_id INTEGER, title TEXT, content TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS inbox_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, org_id INTEGER, title TEXT, body TEXT, kind TEXT DEFAULT 'system', read_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS ai_models (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, provider TEXT DEFAULT 'mock', base_url TEXT, modality TEXT DEFAULT 'chat', upstream_model TEXT, code_compatibility_confirmed INTEGER DEFAULT 0, vision_compatibility_confirmed INTEGER DEFAULT 0, input_price REAL DEFAULT 0, output_price REAL DEFAULT 0, price_per_call REAL DEFAULT 0, currency TEXT DEFAULT 'CNY', enabled INTEGER DEFAULT 1, is_default INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS ai_media_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER, provider TEXT, model_name TEXT, upstream_model TEXT, upstream_task_id TEXT UNIQUE, student_review_required INTEGER NOT NULL DEFAULT 0 CHECK(student_review_required IN(0,1)), status TEXT DEFAULT 'submitted', points INTEGER DEFAULT 0, balance_points INTEGER, usage_id INTEGER, settled INTEGER DEFAULT 0, refunded INTEGER DEFAULT 0, result_json TEXT DEFAULT '{}', created_at TEXT, updated_at TEXT);
-- 真实大模型供应商配置。API Key 只以 AES-256-GCM 密文保存在服务端，永远不通过接口下发。
CREATE TABLE IF NOT EXISTS ai_providers (
  provider TEXT PRIMARY KEY, api_key_enc TEXT, key_last4 TEXT, base_url TEXT, default_model TEXT, upstream_model TEXT DEFAULT 'deepseek-chat',
  enabled INTEGER DEFAULT 0, allow_demo_fallback INTEGER DEFAULT 0, available_models_json TEXT DEFAULT '[]', model_mapping_json TEXT DEFAULT '{}',
  last_test_status TEXT, last_test_message TEXT, last_tested_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS mcp_connectors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, description TEXT, category TEXT, transport TEXT, endpoint TEXT, enabled INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS access_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, org_id INTEGER, course_id INTEGER, kind TEXT, detail TEXT, ip TEXT, region TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS rate_limits (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, scope TEXT, max_per_minute INTEGER DEFAULT 60, enabled INTEGER DEFAULT 1, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_rate_limits_org ON rate_limits(org_id,id);
CREATE TABLE IF NOT EXISTS org_rate_events(id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL,scope TEXT NOT NULL CHECK(scope IN ('course_access','ai_request','works_publish')),occurred_ms INTEGER NOT NULL CHECK(occurred_ms>=0));
CREATE INDEX IF NOT EXISTS idx_org_rate_events_window ON org_rate_events(org_id,scope,occurred_ms,id);
CREATE INDEX IF NOT EXISTS idx_org_rate_events_prune ON org_rate_events(occurred_ms);
CREATE TABLE IF NOT EXISTS org_rate_reports(org_id INTEGER NOT NULL,scope TEXT NOT NULL CHECK(scope IN ('course_access','ai_request','works_publish')),last_report_ms INTEGER NOT NULL CHECK(last_report_ms>=0),PRIMARY KEY(org_id,scope));

CREATE TABLE IF NOT EXISTS mp_visitors (id INTEGER PRIMARY KEY AUTOINCREMENT, openid TEXT, nickname TEXT, city TEXT, visited_at TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS org_notify_settings (org_id INTEGER PRIMARY KEY, master_enabled INTEGER DEFAULT 0, bound INTEGER DEFAULT 0, schedule_time TEXT DEFAULT '18:00', updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_users_org ON users(org_id, role);
CREATE INDEX IF NOT EXISTS idx_lessons_series ON lessons(series_id, position);
CREATE INDEX IF NOT EXISTS idx_assets_lesson ON lesson_assets(lesson_id);
CREATE INDEX IF NOT EXISTS idx_prompts_lesson ON prompt_templates(lesson_id);
CREATE INDEX IF NOT EXISTS idx_meetings_class ON meetings(class_id, state);
CREATE INDEX IF NOT EXISTS idx_usage_org ON usage_records(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_works_org ON works(org_id, status);
CREATE INDEX IF NOT EXISTS idx_revisions_work ON work_revisions(work_id, number);
CREATE INDEX IF NOT EXISTS idx_inbox_org ON inbox_messages(org_id);

-- RBAC v1: retain historical actor/target identifiers even after account deletion.
CREATE TABLE IF NOT EXISTS permission_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, org_id INTEGER, actor_role TEXT,
  action TEXT NOT NULL, target_type TEXT, target_id INTEGER, result TEXT DEFAULT 'success',
  detail_json TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_permission_audit_org ON permission_audit_logs(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_permission_audit_actor ON permission_audit_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_classes_org_teacher ON classes(org_id, teacher_id, status);
CREATE INDEX IF NOT EXISTS idx_class_members_user ON class_members(user_id, class_id);
CREATE INDEX IF NOT EXISTS idx_meeting_members_user ON meeting_members(user_id, meeting_id);
CREATE INDEX IF NOT EXISTS idx_meetings_org_class ON meetings(org_id, class_id, state);
CREATE INDEX IF NOT EXISTS idx_works_org_owner ON works(org_id, user_id);
CREATE INDEX IF NOT EXISTS idx_works_org_class ON works(org_id, class_id);
CREATE INDEX IF NOT EXISTS idx_usage_org_user ON usage_records(org_id, user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_hackathon_org_user ON hackathon_submissions(org_id, user_id);

-- Assignment v3: publishing creates an immutable audience; attempts pin an exact cloud snapshot.
CREATE TABLE IF NOT EXISTS assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, class_id INTEGER NOT NULL,
  meeting_id INTEGER, lesson_id INTEGER, created_by INTEGER NOT NULL,
  title TEXT NOT NULL, instructions TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','closed')),
  due_at TEXT, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  published_at TEXT, closed_at TEXT
);
CREATE TABLE IF NOT EXISTS assignment_recipients (
  id INTEGER PRIMARY KEY AUTOINCREMENT, assignment_id INTEGER NOT NULL, org_id INTEGER NOT NULL,
  student_id INTEGER NOT NULL, assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(assignment_id,student_id)
);
CREATE TABLE IF NOT EXISTS assignment_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, recipient_id INTEGER NOT NULL, org_id INTEGER NOT NULL,
  assignment_id INTEGER NOT NULL, student_id INTEGER NOT NULL,
  attempt_no INTEGER NOT NULL CHECK(attempt_no>=1), request_id TEXT NOT NULL,
  work_id INTEGER NOT NULL, work_revision_id INTEGER NOT NULL, work_title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','returned','reviewed')),
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')), late INTEGER NOT NULL DEFAULT 0 CHECK(late IN (0,1)),
  feedback TEXT, reviewed_by INTEGER, reviewed_at TEXT, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  UNIQUE(recipient_id,attempt_no), UNIQUE(recipient_id,request_id)
);
CREATE INDEX IF NOT EXISTS idx_assignments_org_class ON assignments(org_id,class_id,status,id);
CREATE INDEX IF NOT EXISTS idx_assignments_lesson ON assignments(lesson_id);
CREATE INDEX IF NOT EXISTS idx_assignment_recipients_student ON assignment_recipients(org_id,student_id,assignment_id);
CREATE INDEX IF NOT EXISTS idx_assignment_submissions_work ON assignment_submissions(work_id,work_revision_id);

-- Controlled first-party teaching features. No server address, command, code or arbitrary schema is configurable.
CREATE TABLE IF NOT EXISTS teaching_feature_platform (
  item_key TEXT PRIMARY KEY CHECK(item_key IN ('course_lesson_outline','classroom_timer','storyboard_plan','debug_reflection','lesson_reflection')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT, updated_by INTEGER
);
CREATE TABLE IF NOT EXISTS teaching_feature_org (
  org_id INTEGER NOT NULL, item_key TEXT NOT NULL CHECK(item_key IN ('course_lesson_outline','classroom_timer','storyboard_plan','debug_reflection','lesson_reflection')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), student_enabled INTEGER NOT NULL DEFAULT 0 CHECK(student_enabled IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT, updated_by INTEGER,
  PRIMARY KEY(org_id,item_key), CHECK(student_enabled<=enabled)
);
CREATE INDEX IF NOT EXISTS idx_teaching_feature_org_key ON teaching_feature_org(item_key,org_id);

-- Reviewed static public cards; only token digests, never raw link tokens, are stored.
CREATE TABLE IF NOT EXISTS public_work_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, owner_id INTEGER NOT NULL, owner_role TEXT NOT NULL,
  work_id INTEGER NOT NULL, revision_id INTEGER NOT NULL, revision_number INTEGER NOT NULL,
  snapshot_hash TEXT NOT NULL, card_hash TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  image_png BLOB, image_hash TEXT,
  public_content INTEGER NOT NULL CHECK(public_content=1), guardian_permission INTEGER NOT NULL CHECK(guardian_permission=1),
  image_rights INTEGER NOT NULL CHECK(image_rights=1), copyright INTEGER NOT NULL CHECK(copyright=1), image_from_work INTEGER NOT NULL DEFAULT 0 CHECK(image_from_work IN (0,1)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','revoked')),
  revision INTEGER NOT NULL DEFAULT 1, requested_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT, reviewed_by INTEGER, review_reason TEXT,
  revoked_at TEXT, revoked_by INTEGER, revocation_reason TEXT, token_digest TEXT UNIQUE, issued_at TEXT, expires_at TEXT,
  CHECK((image_png IS NULL AND image_hash IS NULL AND image_from_work=0) OR (image_png IS NOT NULL AND image_hash IS NOT NULL AND image_from_work=1))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_public_share_one_active_request ON public_work_shares(work_id) WHERE status IN ('pending','approved');
CREATE INDEX IF NOT EXISTS idx_public_share_org_status ON public_work_shares(org_id,status,id);
CREATE INDEX IF NOT EXISTS idx_public_share_owner ON public_work_shares(owner_id,work_id,id);
CREATE INDEX IF NOT EXISTS idx_public_share_revision ON public_work_shares(revision_id);
CREATE TRIGGER IF NOT EXISTS retire_share_on_work_change AFTER UPDATE OF status,published_revision_id,org_id,user_id ON works WHEN NEW.status IS NOT OLD.status OR NEW.published_revision_id IS NOT OLD.published_revision_id OR NEW.org_id IS NOT OLD.org_id OR NEW.user_id IS NOT OLD.user_id
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='社区发布状态或发布版本已变更',revision=revision+1 WHERE work_id=OLD.id AND status IN ('pending','approved');
END;
CREATE TRIGGER IF NOT EXISTS retire_share_on_work_delete AFTER DELETE ON works
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='原作品已删除',revision=revision+1 WHERE work_id=OLD.id AND status IN ('pending','approved');
END;
CREATE TRIGGER IF NOT EXISTS retire_share_on_revision_change AFTER UPDATE ON work_revisions
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='审核快照已变更',revision=revision+1 WHERE revision_id=OLD.id AND status IN ('pending','approved');
END;
CREATE TRIGGER IF NOT EXISTS retire_share_on_revision_delete AFTER DELETE ON work_revisions
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='审核快照已删除',revision=revision+1 WHERE revision_id=OLD.id AND status IN ('pending','approved');
END;
CREATE TRIGGER IF NOT EXISTS retire_share_on_account_change AFTER UPDATE OF status,org_id,role ON users WHEN NEW.status IS NOT OLD.status OR NEW.org_id IS NOT OLD.org_id OR NEW.role IS NOT OLD.role
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='作品账号状态或身份已变更',revision=revision+1 WHERE owner_id=OLD.id AND status IN ('pending','approved');
END;
CREATE TRIGGER IF NOT EXISTS retire_share_on_account_delete AFTER DELETE ON users
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='作品账号已删除',revision=revision+1 WHERE owner_id=OLD.id AND status IN ('pending','approved');
END;
CREATE TRIGGER IF NOT EXISTS retire_share_on_org_change AFTER UPDATE OF status ON orgs WHEN NEW.status IS NOT OLD.status
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='所属机构状态已变更',revision=revision+1 WHERE org_id=OLD.id AND status IN ('pending','approved');
END;
CREATE TRIGGER IF NOT EXISTS retire_share_on_org_delete AFTER DELETE ON orgs
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='所属机构已删除',revision=revision+1 WHERE org_id=OLD.id AND status IN ('pending','approved');
END;

-- Display card and approval basis are immutable. Any out-of-band change retires
-- the request, so restoring old bytes/text cannot resurrect its prior bearer link.
CREATE TRIGGER IF NOT EXISTS retire_share_on_card_change
AFTER UPDATE OF org_id,owner_id,owner_role,work_id,revision_id,revision_number,snapshot_hash,card_hash,title,description,image_png,image_hash,public_content,guardian_permission,image_rights,copyright,image_from_work ON public_work_shares
WHEN NEW.org_id IS NOT OLD.org_id OR NEW.owner_id IS NOT OLD.owner_id OR NEW.owner_role IS NOT OLD.owner_role
  OR NEW.work_id IS NOT OLD.work_id OR NEW.revision_id IS NOT OLD.revision_id OR NEW.revision_number IS NOT OLD.revision_number
  OR NEW.snapshot_hash IS NOT OLD.snapshot_hash OR NEW.card_hash IS NOT OLD.card_hash OR NEW.title IS NOT OLD.title OR NEW.description IS NOT OLD.description
  OR NEW.image_png IS NOT OLD.image_png OR NEW.image_hash IS NOT OLD.image_hash OR NEW.public_content IS NOT OLD.public_content
  OR NEW.guardian_permission IS NOT OLD.guardian_permission OR NEW.image_rights IS NOT OLD.image_rights OR NEW.copyright IS NOT OLD.copyright OR NEW.image_from_work IS NOT OLD.image_from_work
BEGIN
  UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='已审核的静态展示内容已变更',revision=revision+1 WHERE id=OLD.id AND status IN ('pending','approved');
END;

-- v7: independent speech recognition, no persisted audio or transcript.
CREATE TABLE IF NOT EXISTS asr_config (
 id INTEGER PRIMARY KEY CHECK(id=1), provider_label TEXT NOT NULL DEFAULT '', base_url TEXT NOT NULL DEFAULT '',
 upstream_model TEXT NOT NULL DEFAULT '', api_key_enc TEXT, key_last4 TEXT,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), compatible_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(compatible_confirmed IN (0,1)),
 price_per_minute INTEGER NOT NULL DEFAULT 0 CHECK(price_per_minute BETWEEN 0 AND 1000000),
 revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT
);
INSERT OR IGNORE INTO asr_config(id) VALUES(1);
CREATE TABLE IF NOT EXISTS asr_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL, meeting_id INTEGER,
 request_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed')),
 binding_version TEXT NOT NULL, sample_count INTEGER NOT NULL CHECK(sample_count BETWEEN 16000 AND 960000),
 points INTEGER NOT NULL CHECK(points BETWEEN 1 AND 1000000), usage_id INTEGER, created_at TEXT NOT NULL, finished_at TEXT,
 UNIQUE(org_id,user_id,request_id)
);

-- v8: OTP challenge and verification rate metadata, no raw phone/IP or code.
CREATE TABLE IF NOT EXISTS sms_challenges (
 id INTEGER PRIMARY KEY AUTOINCREMENT, challenge_id TEXT NOT NULL UNIQUE,
 phone_digest TEXT NOT NULL, ip_digest TEXT NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN ('reset','bind')),
 account_id INTEGER, account_tv INTEGER, account_phone_digest TEXT, mode TEXT NOT NULL CHECK(mode IN ('dev','tencent')),
 code_digest TEXT, status TEXT NOT NULL CHECK(status IN ('pending','sent','failed','suppressed','used','superseded','locked','expired')),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5), expires_ms INTEGER NOT NULL, created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sms_phone_rate ON sms_challenges(phone_digest,created_ms);
CREATE INDEX IF NOT EXISTS idx_sms_ip_rate ON sms_challenges(ip_digest,created_ms);
CREATE INDEX IF NOT EXISTS idx_sms_global_rate ON sms_challenges(created_ms);
CREATE INDEX IF NOT EXISTS idx_sms_latest ON sms_challenges(phone_digest,purpose,created_ms,id);
CREATE TABLE IF NOT EXISTS sms_verify_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, phone_digest TEXT NOT NULL, ip_digest TEXT NOT NULL, created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sms_verify_phone ON sms_verify_events(phone_digest,created_ms);
CREATE INDEX IF NOT EXISTS idx_sms_verify_ip ON sms_verify_events(ip_digest,created_ms);
CREATE INDEX IF NOT EXISTS idx_sms_verify_global ON sms_verify_events(created_ms);

-- v9 payment receipts/notification IDs: metadata only, never raw callbacks.
CREATE TABLE IF NOT EXISTS recharge_payment_receipts (
 order_id INTEGER PRIMARY KEY, channel TEXT NOT NULL CHECK(channel IN ('mock','wechat')),
 transaction_id TEXT UNIQUE, points INTEGER NOT NULL CHECK(points>0), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wechat_payment_notifications (
 event_id TEXT PRIMARY KEY, order_id INTEGER NOT NULL, transaction_id TEXT NOT NULL, received_at TEXT NOT NULL
);

-- v10: one full original-route refund per proven recharge; frozen points are
-- tracked by an exact hold ledger receipt and an optional exact release.
CREATE TABLE IF NOT EXISTS recharge_refunds (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL UNIQUE, org_id INTEGER NOT NULL,
 amount_fen INTEGER NOT NULL CHECK(amount_fen>0), points INTEGER NOT NULL CHECK(points>0),
 out_trade_no TEXT NOT NULL, transaction_id TEXT NOT NULL, app_id TEXT NOT NULL, merchant_id TEXT NOT NULL,
 requested_by INTEGER NOT NULL, approved_by INTEGER, rejected_by INTEGER,
 out_refund_no TEXT UNIQUE, provider_refund_id TEXT UNIQUE, provider_status TEXT,
 status TEXT NOT NULL CHECK(status IN ('requested','rejected','processing','unknown','not_found','abnormal','completed','closed')),
 points_state TEXT NOT NULL CHECK(points_state IN ('none','held','deducted','released')),
 retry_blocked INTEGER NOT NULL DEFAULT 0 CHECK(retry_blocked IN (0,1)),
 abnormal_seen INTEGER NOT NULL DEFAULT 0 CHECK(abnormal_seen IN (0,1)),
 success_seen INTEGER NOT NULL DEFAULT 0 CHECK(success_seen IN (0,1)), closed_seen INTEGER NOT NULL DEFAULT 0 CHECK(closed_seen IN (0,1)),
 reason TEXT, reject_reason TEXT, requested_at TEXT NOT NULL, approved_at TEXT, rejected_at TEXT,
 completed_at TEXT, closed_at TEXT, updated_at TEXT NOT NULL,
 operation_token TEXT, operation_until_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_refunds_org_status ON recharge_refunds(org_id,status,id);
CREATE TABLE IF NOT EXISTS refund_hold_receipts (
 refund_id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL, points INTEGER NOT NULL CHECK(points>0),
 hold_ledger_id INTEGER NOT NULL UNIQUE, release_ledger_id INTEGER UNIQUE, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wechat_refund_notifications (
 event_id TEXT PRIMARY KEY, refund_id INTEGER NOT NULL, provider_refund_id TEXT NOT NULL, event_type TEXT NOT NULL, received_at TEXT NOT NULL
);

-- v11 internal invoice workflow. External invoice numbers/evidence are entered
-- explicitly; no tax issuance, validation or external delivery is implied.
CREATE TABLE IF NOT EXISTS invoice_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, org_id INTEGER NOT NULL, requested_by INTEGER NOT NULL,
 request_digest TEXT NOT NULL, out_trade_no TEXT NOT NULL, transaction_id TEXT NOT NULL,
 app_id TEXT NOT NULL, merchant_id TEXT NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen>0),
 buyer_title TEXT NOT NULL, taxpayer_id TEXT NOT NULL, invoice_kind TEXT NOT NULL CHECK(invoice_kind='ordinary'), remark TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','withdrawn','cancelled','issued','corrected')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1), requested_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 reviewed_by INTEGER, reviewed_at TEXT, review_reason TEXT, withdrawn_by INTEGER, withdrawn_at TEXT, withdraw_reason TEXT,
 cancelled_by INTEGER, cancelled_at TEXT, cancel_reason TEXT,
 issued_by INTEGER, issued_at TEXT, actual_invoice_no TEXT, invoice_code TEXT, medium TEXT, issuer_title TEXT, actual_identity TEXT UNIQUE,
 corrected_by INTEGER, corrected_at TEXT, correction_method TEXT, actual_reference TEXT, correction_identity TEXT UNIQUE, correction_reason TEXT,
 UNIQUE(org_id,request_digest)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_active_order ON invoice_requests(order_id) WHERE status IN ('pending','approved','issued','corrected');
CREATE INDEX IF NOT EXISTS idx_invoice_org_status ON invoice_requests(org_id,status,id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_correction_reference ON invoice_requests(actual_reference) WHERE actual_reference IS NOT NULL;
CREATE TABLE IF NOT EXISTS invoice_evidence (
 id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('issued','red','void')),
 sha256 TEXT NOT NULL UNIQUE, size_bytes INTEGER NOT NULL CHECK(size_bytes>0 AND size_bytes<=5242880),
 pdf_blob BLOB NOT NULL, created_by INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(invoice_id,kind)
);

-- v12 internal contract archive: immutable version/review/external evidence.
-- No signature, dispatch, operational entitlement or accounting side effects.
CREATE TABLE IF NOT EXISTS org_contracts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL, request_digest TEXT NOT NULL,
 created_by INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','awaiting_org_review','review_confirmed','changes_requested','offline_recorded','archived')),
 current_version_id INTEGER,shared_version_id INTEGER,confirmed_version_id INTEGER,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 shared_revision INTEGER,shared_updated_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
 archived_from TEXT,archived_by INTEGER,archived_at TEXT,archive_reason TEXT, UNIQUE(org_id,request_digest)
);
CREATE INDEX IF NOT EXISTS idx_org_contracts_scope ON org_contracts(org_id,status,id);
CREATE TABLE IF NOT EXISTS org_contract_versions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,contract_id INTEGER NOT NULL,org_id INTEGER NOT NULL,
 number INTEGER NOT NULL CHECK(number>=1),title TEXT NOT NULL,party_a TEXT NOT NULL,party_b TEXT NOT NULL,
 start_date TEXT NOT NULL,end_date TEXT NOT NULL,amount_fen INTEGER CHECK(amount_fen IS NULL OR (amount_fen>=0 AND amount_fen<=1000000000000)),
 terms TEXT NOT NULL,content_hash TEXT NOT NULL,created_by INTEGER NOT NULL,created_at TEXT NOT NULL,
 shared_by INTEGER,shared_at TEXT,share_revision INTEGER,
 UNIQUE(contract_id,number)
);
CREATE INDEX IF NOT EXISTS idx_contract_versions ON org_contract_versions(contract_id,org_id,number);
CREATE TABLE IF NOT EXISTS org_contract_reviews (
 id INTEGER PRIMARY KEY AUTOINCREMENT,contract_id INTEGER NOT NULL,org_id INTEGER NOT NULL,version_id INTEGER NOT NULL UNIQUE,
 content_hash TEXT NOT NULL,reviewed_by INTEGER NOT NULL,decision TEXT NOT NULL CHECK(decision IN ('confirm_for_offline_review','request_changes')),
 reason TEXT NOT NULL DEFAULT '',reviewed_at TEXT NOT NULL,review_revision INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contract_reviews ON org_contract_reviews(contract_id,org_id,version_id);
CREATE TABLE IF NOT EXISTS org_contract_offline_records (
 id INTEGER PRIMARY KEY AUTOINCREMENT,contract_id INTEGER NOT NULL UNIQUE,org_id INTEGER NOT NULL,version_id INTEGER NOT NULL UNIQUE,
 review_id INTEGER NOT NULL UNIQUE,content_hash TEXT NOT NULL,actual_contract_no TEXT NOT NULL COLLATE NOCASE UNIQUE,
 signed_at TEXT NOT NULL,recorded_by INTEGER NOT NULL,recorded_at TEXT NOT NULL,sha256 TEXT NOT NULL UNIQUE,
 size_bytes INTEGER NOT NULL CHECK(size_bytes>0 AND size_bytes<=5242880),pdf_blob BLOB NOT NULL CHECK(typeof(pdf_blob)='blob' AND length(pdf_blob)=size_bytes)
);
-- Retain legal/administrative history. Only initial share metadata can be
-- added once to an existing immutable version. All mutations go through the
-- explicitly authorized CAS state machine; no generic CRUD for these tables.
CREATE TRIGGER IF NOT EXISTS contract_version_immutable BEFORE UPDATE ON org_contract_versions
WHEN NEW.id IS NOT OLD.id OR NEW.contract_id IS NOT OLD.contract_id OR NEW.org_id IS NOT OLD.org_id
 OR NEW.number IS NOT OLD.number OR NEW.title IS NOT OLD.title OR NEW.party_a IS NOT OLD.party_a OR NEW.party_b IS NOT OLD.party_b
 OR NEW.start_date IS NOT OLD.start_date OR NEW.end_date IS NOT OLD.end_date OR NEW.amount_fen IS NOT OLD.amount_fen
 OR NEW.terms IS NOT OLD.terms OR NEW.content_hash IS NOT OLD.content_hash OR NEW.created_at IS NOT OLD.created_at OR NEW.created_by IS NOT OLD.created_by
 OR OLD.shared_at IS NOT NULL OR OLD.shared_by IS NOT NULL OR OLD.share_revision IS NOT NULL
 OR NEW.shared_at IS NULL OR NEW.shared_by IS NULL OR NEW.share_revision IS NULL
BEGIN SELECT RAISE(ABORT,'immutable contract version'); END;
CREATE TRIGGER IF NOT EXISTS contract_version_no_delete BEFORE DELETE ON org_contract_versions
BEGIN SELECT RAISE(ABORT,'contract version retained'); END;
CREATE TRIGGER IF NOT EXISTS contract_review_immutable BEFORE UPDATE ON org_contract_reviews
BEGIN SELECT RAISE(ABORT,'immutable contract review'); END;
CREATE TRIGGER IF NOT EXISTS contract_review_no_delete BEFORE DELETE ON org_contract_reviews
BEGIN SELECT RAISE(ABORT,'contract review retained'); END;
CREATE TRIGGER IF NOT EXISTS contract_record_immutable BEFORE UPDATE ON org_contract_offline_records
BEGIN SELECT RAISE(ABORT,'immutable external contract record'); END;
CREATE TRIGGER IF NOT EXISTS contract_record_no_delete BEFORE DELETE ON org_contract_offline_records
BEGIN SELECT RAISE(ABORT,'external contract record retained'); END;
CREATE TRIGGER IF NOT EXISTS contract_identity_immutable BEFORE UPDATE ON org_contracts
WHEN NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.request_digest IS NOT OLD.request_digest OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT,'immutable contract ownership'); END;
CREATE TRIGGER IF NOT EXISTS contract_no_delete BEFORE DELETE ON org_contracts
BEGIN SELECT RAISE(ABORT,'contract retained'); END;

-- A direct SQLite maintenance INSERT OR REPLACE must not bypass immutable
-- tables via its implicit delete (delete triggers need recursive_triggers).
-- Guard every primary/unique key locally; do not change global trigger policy.
CREATE TRIGGER IF NOT EXISTS contract_no_replace BEFORE INSERT ON org_contracts
WHEN EXISTS(SELECT 1 FROM org_contracts WHERE id=NEW.id OR (org_id=NEW.org_id AND request_digest=NEW.request_digest))
BEGIN SELECT RAISE(ABORT,'contract history conflict'); END;
CREATE TRIGGER IF NOT EXISTS contract_version_no_replace BEFORE INSERT ON org_contract_versions
WHEN EXISTS(SELECT 1 FROM org_contract_versions WHERE id=NEW.id OR (contract_id=NEW.contract_id AND number=NEW.number))
BEGIN SELECT RAISE(ABORT,'contract history conflict'); END;
CREATE TRIGGER IF NOT EXISTS contract_review_no_replace BEFORE INSERT ON org_contract_reviews
WHEN EXISTS(SELECT 1 FROM org_contract_reviews WHERE id=NEW.id OR version_id=NEW.version_id)
BEGIN SELECT RAISE(ABORT,'contract history conflict'); END;
CREATE TRIGGER IF NOT EXISTS contract_record_no_replace BEFORE INSERT ON org_contract_offline_records
WHEN EXISTS(SELECT 1 FROM org_contract_offline_records WHERE id=NEW.id OR contract_id=NEW.contract_id OR version_id=NEW.version_id OR review_id=NEW.review_id OR actual_contract_no=NEW.actual_contract_no COLLATE NOCASE OR sha256=NEW.sha256)
BEGIN SELECT RAISE(ABORT,'contract history conflict'); END;

-- v13 independently authenticated guardian read-only learning-summary links.
-- No regular user role, JWT, child account credential or raw bearer is stored.
CREATE TABLE IF NOT EXISTS guardian_links (
 id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL,student_id INTEGER NOT NULL,issued_by INTEGER NOT NULL,
 relationship TEXT NOT NULL CHECK(relationship IN ('parent','guardian')),scope TEXT NOT NULL CHECK(scope='learning_summary'),
 consent_verified INTEGER NOT NULL CHECK(consent_verified=1),status TEXT NOT NULL CHECK(status IN ('pending','active','revoked')),
 invite_digest TEXT UNIQUE,created_ms INTEGER NOT NULL,invite_expires_ms INTEGER NOT NULL,
 claimed_ms INTEGER,revoked_ms INTEGER,revoked_by INTEGER,
 CHECK((status='pending' AND invite_digest IS NOT NULL AND claimed_ms IS NULL AND revoked_ms IS NULL)
 OR (status='active' AND invite_digest IS NULL AND claimed_ms IS NOT NULL AND revoked_ms IS NULL)
 OR (status='revoked' AND invite_digest IS NULL AND revoked_ms IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_guardian_link_student ON guardian_links(org_id,student_id,status,created_ms);
CREATE INDEX IF NOT EXISTS idx_guardian_link_issuer ON guardian_links(issued_by,created_ms);
CREATE INDEX IF NOT EXISTS idx_guardian_link_time ON guardian_links(created_ms);
CREATE TABLE IF NOT EXISTS guardian_accounts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,link_id INTEGER NOT NULL UNIQUE,login_digest TEXT NOT NULL UNIQUE,password_hash TEXT NOT NULL,created_ms INTEGER NOT NULL,
 consent_scope TEXT NOT NULL CHECK(consent_scope='learning_summary')
);
CREATE TABLE IF NOT EXISTS guardian_sessions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,account_id INTEGER NOT NULL,link_id INTEGER NOT NULL,token_digest TEXT NOT NULL UNIQUE,
 issued_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,revoked_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_guardian_sessions_link ON guardian_sessions(link_id,revoked_ms,expires_ms);
CREATE INDEX IF NOT EXISTS idx_guardian_sessions_account ON guardian_sessions(account_id,revoked_ms,expires_ms);
CREATE TABLE IF NOT EXISTS guardian_rate_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,action TEXT NOT NULL CHECK(action IN ('login','claim')),
 identity_digest TEXT NOT NULL,ip_digest TEXT NOT NULL,created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guardian_rate_identity ON guardian_rate_events(action,identity_digest,created_ms);
CREATE INDEX IF NOT EXISTS idx_guardian_rate_ip ON guardian_rate_events(ip_digest,created_ms);
CREATE INDEX IF NOT EXISTS idx_guardian_rate_global ON guardian_rate_events(created_ms);
-- An account's role/tenant/status change invalidates the guardian authorization
-- permanently. Re-enabling a user or institution never reactivates old links.
CREATE TRIGGER IF NOT EXISTS guardian_link_revoke_sessions AFTER UPDATE OF status ON guardian_links
WHEN NEW.status='revoked' AND OLD.status<>'revoked'
BEGIN UPDATE guardian_sessions SET revoked_ms=COALESCE(revoked_ms,NEW.revoked_ms) WHERE link_id=NEW.id AND revoked_ms IS NULL; END;
CREATE TRIGGER IF NOT EXISTS guardian_link_identity_immutable BEFORE UPDATE ON guardian_links
WHEN NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.issued_by IS NOT OLD.issued_by
 OR NEW.relationship IS NOT OLD.relationship OR NEW.scope IS NOT OLD.scope OR NEW.consent_verified IS NOT OLD.consent_verified OR NEW.created_ms IS NOT OLD.created_ms
 OR (OLD.status='revoked' AND NEW.status<>'revoked') OR (OLD.status='active' AND NEW.status='pending')
BEGIN SELECT RAISE(ABORT,'immutable guardian link identity'); END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_student_change AFTER UPDATE OF status,role,org_id ON users
WHEN NEW.status IS NOT OLD.status OR NEW.role IS NOT OLD.role OR NEW.org_id IS NOT OLD.org_id
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE student_id=OLD.id AND status IN ('pending','active'); END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_student_delete AFTER DELETE ON users
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE student_id=OLD.id AND status IN ('pending','active'); END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_org_change AFTER UPDATE OF status ON orgs WHEN NEW.status IS NOT OLD.status
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE org_id=OLD.id AND status IN ('pending','active'); END;
CREATE TRIGGER IF NOT EXISTS guardian_revoke_on_org_delete AFTER DELETE ON orgs
BEGIN UPDATE guardian_links SET status='revoked',invite_digest=NULL,revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000) WHERE org_id=OLD.id AND status IN ('pending','active'); END;

-- v14 explicit, opt-in INTERNAL guardian learning-summary reminders only.
-- Legacy org_notify_settings values are not provider authorization.
CREATE TABLE IF NOT EXISTS guardian_notice_org_settings (
 org_id INTEGER PRIMARY KEY,internal_enabled INTEGER NOT NULL DEFAULT 0 CHECK(internal_enabled IN (0,1)),
 updated_by INTEGER NOT NULL,updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS guardian_notice_preferences (
 account_id INTEGER PRIMARY KEY,link_id INTEGER NOT NULL UNIQUE,org_id INTEGER NOT NULL,
 internal_enabled INTEGER NOT NULL DEFAULT 0 CHECK(internal_enabled IN (0,1)),
 opted_in_ms INTEGER,opted_out_ms INTEGER,updated_ms INTEGER NOT NULL,
 CHECK(internal_enabled=0 OR opted_in_ms IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_guardian_notice_preferences ON guardian_notice_preferences(org_id,internal_enabled,link_id);
CREATE TABLE IF NOT EXISTS guardian_notices (
 id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL,link_id INTEGER NOT NULL,account_id INTEGER NOT NULL,student_id INTEGER NOT NULL,
 relationship TEXT NOT NULL CHECK(relationship IN ('parent','guardian')),request_digest TEXT NOT NULL,sender_id INTEGER NOT NULL,
 template TEXT NOT NULL CHECK(template='learning_summary_available'),status TEXT NOT NULL CHECK(status IN ('unread','read','cancelled')),
 created_ms INTEGER NOT NULL,read_ms INTEGER,cancelled_ms INTEGER,
 UNIQUE(org_id,request_digest),
 CHECK((status='unread' AND read_ms IS NULL AND cancelled_ms IS NULL) OR
 (status='read' AND read_ms IS NOT NULL AND cancelled_ms IS NULL) OR
 (status='cancelled' AND read_ms IS NULL AND cancelled_ms IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_guardian_notice_link_time ON guardian_notices(link_id,created_ms);
CREATE INDEX IF NOT EXISTS idx_guardian_notice_org_time ON guardian_notices(org_id,created_ms);
CREATE INDEX IF NOT EXISTS idx_guardian_notice_account ON guardian_notices(org_id,account_id,link_id,status,id);
CREATE TRIGGER IF NOT EXISTS guardian_notice_identity_immutable BEFORE UPDATE ON guardian_notices
WHEN NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.link_id IS NOT OLD.link_id OR NEW.account_id IS NOT OLD.account_id
 OR NEW.student_id IS NOT OLD.student_id OR NEW.relationship IS NOT OLD.relationship OR NEW.request_digest IS NOT OLD.request_digest
 OR NEW.sender_id IS NOT OLD.sender_id OR NEW.template IS NOT OLD.template OR NEW.created_ms IS NOT OLD.created_ms
 OR (OLD.status<>'unread' AND (NEW.status IS NOT OLD.status OR NEW.read_ms IS NOT OLD.read_ms OR NEW.cancelled_ms IS NOT OLD.cancelled_ms))
BEGIN SELECT RAISE(ABORT,'immutable guardian notice'); END;
CREATE TRIGGER IF NOT EXISTS guardian_notice_no_delete BEFORE DELETE ON guardian_notices
BEGIN SELECT RAISE(ABORT,'guardian notice history retained'); END;
CREATE TRIGGER IF NOT EXISTS guardian_notice_no_replace BEFORE INSERT ON guardian_notices
WHEN EXISTS(SELECT 1 FROM guardian_notices WHERE id=NEW.id OR (org_id=NEW.org_id AND request_digest=NEW.request_digest))
BEGIN SELECT RAISE(ABORT,'guardian notice history conflict'); END;
CREATE TRIGGER IF NOT EXISTS guardian_notice_preference_identity_immutable BEFORE UPDATE ON guardian_notice_preferences
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.link_id IS NOT OLD.link_id OR NEW.org_id IS NOT OLD.org_id
BEGIN SELECT RAISE(ABORT,'immutable guardian notice preference identity'); END;
CREATE TRIGGER IF NOT EXISTS guardian_notice_cancel_on_link_revoke AFTER UPDATE OF status ON guardian_links
WHEN NEW.status='revoked' AND OLD.status<>'revoked'
BEGIN
 UPDATE guardian_notice_preferences SET internal_enabled=0,opted_out_ms=NEW.revoked_ms,updated_ms=MAX(updated_ms,NEW.revoked_ms)
 WHERE account_id IN (SELECT id FROM guardian_accounts WHERE link_id=NEW.id) AND link_id=NEW.id AND org_id=NEW.org_id;
 UPDATE guardian_notices SET status='cancelled',cancelled_ms=MAX(created_ms,NEW.revoked_ms)
 WHERE org_id=NEW.org_id AND link_id=NEW.id AND status='unread';
END;

-- v15 all student accounts are protected, independent offline-verified scopes.
-- No age, identity document, guardian name, contact or supporting material.
CREATE TABLE IF NOT EXISTS student_safety_consents (
 org_id INTEGER NOT NULL,student_id INTEGER NOT NULL,scope TEXT NOT NULL CHECK(scope IN ('external_ai','media_upload','public_share')),
 status TEXT NOT NULL CHECK(status IN ('granted','revoked','expired')),revision INTEGER NOT NULL CHECK(revision>=1),
 verified_by INTEGER,verified_ms INTEGER,expires_ms INTEGER,revoked_by INTEGER,revoked_ms INTEGER,updated_ms INTEGER NOT NULL,
 PRIMARY KEY(org_id,student_id,scope),
 CHECK((verified_by IS NULL AND verified_ms IS NULL AND expires_ms IS NULL) OR (verified_by IS NOT NULL AND verified_ms IS NOT NULL AND expires_ms=verified_ms+31536000000)),
 CHECK((status='granted' AND verified_ms IS NOT NULL AND revoked_ms IS NULL AND revoked_by IS NULL)
 OR (status='expired' AND verified_ms IS NOT NULL AND revoked_ms IS NULL AND revoked_by IS NULL)
 OR (status='revoked' AND revoked_ms IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_student_safety_student ON student_safety_consents(student_id,status,scope);
CREATE TABLE IF NOT EXISTS student_safety_consent_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL,student_id INTEGER NOT NULL,
 scope TEXT NOT NULL CHECK(scope IN ('external_ai','media_upload','public_share')),
 action TEXT NOT NULL CHECK(action IN ('grant','renew','revoke','expire','identity_revoked')),
 status TEXT NOT NULL CHECK(status IN ('granted','revoked','expired')),actor_id INTEGER,occurred_ms INTEGER NOT NULL,revision INTEGER NOT NULL,
 UNIQUE(org_id,student_id,scope,revision)
);
CREATE TRIGGER IF NOT EXISTS safety_event_no_update BEFORE UPDATE ON student_safety_consent_events
BEGIN SELECT RAISE(ABORT,'student safety evidence is immutable'); END;
CREATE TRIGGER IF NOT EXISTS safety_event_no_delete BEFORE DELETE ON student_safety_consent_events
BEGIN SELECT RAISE(ABORT,'student safety evidence is retained'); END;
CREATE TRIGGER IF NOT EXISTS safety_event_no_replace BEFORE INSERT ON student_safety_consent_events
WHEN EXISTS(SELECT 1 FROM student_safety_consent_events WHERE id=NEW.id OR (org_id=NEW.org_id AND student_id=NEW.student_id AND scope=NEW.scope AND revision=NEW.revision))
BEGIN SELECT RAISE(ABORT,'student safety evidence conflict'); END;
CREATE TRIGGER IF NOT EXISTS safety_consent_identity_immutable BEFORE UPDATE ON student_safety_consents
WHEN NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.scope IS NOT OLD.scope OR NEW.revision<=OLD.revision
BEGIN SELECT RAISE(ABORT,'student safety consent revision conflict'); END;
-- Public links never survive consent retirement or a newly recorded public
-- verification. Source works and earlier review evidence remain unchanged.
CREATE TRIGGER IF NOT EXISTS safety_public_share_retire_update AFTER UPDATE ON student_safety_consents
WHEN NEW.scope='public_share'
BEGIN UPDATE public_work_shares SET status='revoked',token_digest=NULL,revoked_at=datetime('now'),revoked_by=NEW.revoked_by,revocation_reason='学生公开分享监护许可已变更，须重新申请',revision=revision+1
 WHERE org_id=NEW.org_id AND owner_id=NEW.student_id AND owner_role='student' AND status IN ('pending','approved'); END;
CREATE TRIGGER IF NOT EXISTS safety_public_share_retire_insert AFTER INSERT ON student_safety_consents
WHEN NEW.scope='public_share'
BEGIN UPDATE public_work_shares SET status='revoked',token_digest=NULL,revoked_at=datetime('now'),revoked_by=NEW.revoked_by,revocation_reason='学生公开分享监护许可需独立审核',revision=revision+1
 WHERE org_id=NEW.org_id AND owner_id=NEW.student_id AND owner_role='student' AND status IN ('pending','approved'); END;
CREATE TRIGGER IF NOT EXISTS safety_revoke_student_change AFTER UPDATE OF status,role,org_id ON users WHEN NEW.status IS NOT OLD.status OR NEW.role IS NOT OLD.role OR NEW.org_id IS NOT OLD.org_id
BEGIN
 INSERT INTO student_safety_consent_events(org_id,student_id,scope,action,status,actor_id,occurred_ms,revision)
 SELECT org_id,student_id,scope,'identity_revoked','revoked',NULL,MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision+1 FROM student_safety_consents WHERE student_id=OLD.id AND status='granted';
 UPDATE student_safety_consents SET status='revoked',revoked_by=NULL,revoked_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),updated_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision=revision+1 WHERE student_id=OLD.id AND status='granted';
END;
CREATE TRIGGER IF NOT EXISTS safety_revoke_student_delete AFTER DELETE ON users
BEGIN
 INSERT INTO student_safety_consent_events(org_id,student_id,scope,action,status,actor_id,occurred_ms,revision)
 SELECT org_id,student_id,scope,'identity_revoked','revoked',NULL,MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision+1 FROM student_safety_consents WHERE student_id=OLD.id AND status='granted';
 UPDATE student_safety_consents SET status='revoked',revoked_by=NULL,revoked_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),updated_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision=revision+1 WHERE student_id=OLD.id AND status='granted';
END;
CREATE TRIGGER IF NOT EXISTS safety_revoke_org_change AFTER UPDATE OF status ON orgs WHEN NEW.status IS NOT OLD.status
BEGIN
 INSERT INTO student_safety_consent_events(org_id,student_id,scope,action,status,actor_id,occurred_ms,revision)
 SELECT org_id,student_id,scope,'identity_revoked','revoked',NULL,MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision+1 FROM student_safety_consents WHERE org_id=OLD.id AND status='granted';
 UPDATE student_safety_consents SET status='revoked',revoked_by=NULL,revoked_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),updated_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision=revision+1 WHERE org_id=OLD.id AND status='granted';
END;
CREATE TRIGGER IF NOT EXISTS safety_revoke_org_delete AFTER DELETE ON orgs
BEGIN
 INSERT INTO student_safety_consent_events(org_id,student_id,scope,action,status,actor_id,occurred_ms,revision)
 SELECT org_id,student_id,scope,'identity_revoked','revoked',NULL,MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision+1 FROM student_safety_consents WHERE org_id=OLD.id AND status='granted';
 UPDATE student_safety_consents SET status='revoked',revoked_by=NULL,revoked_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),updated_ms=MAX(updated_ms,CAST(strftime('%s','now') AS INTEGER)*1000),revision=revision+1 WHERE org_id=OLD.id AND status='granted';
END;

-- SQLite REPLACE deletes implicitly when recursive triggers are disabled.
-- Never erase/replace the current decision row; its history is independently
-- immutable and its latest evidence revision must still match at runtime.
CREATE TRIGGER IF NOT EXISTS safety_consent_no_replace BEFORE INSERT ON student_safety_consents
WHEN EXISTS(SELECT 1 FROM student_safety_consents WHERE org_id=NEW.org_id AND student_id=NEW.student_id AND scope=NEW.scope)
BEGIN SELECT RAISE(ABORT,'student safety consent history conflict'); END;
CREATE TRIGGER IF NOT EXISTS safety_consent_no_delete BEFORE DELETE ON student_safety_consents
BEGIN SELECT RAISE(ABORT,'student safety consent retained'); END;

-- v16 private in-app student safety reports. No attachment, delivery address
-- or external communication. Original submission and response history retained.
CREATE TABLE IF NOT EXISTS safety_reports (
 id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL,student_id INTEGER NOT NULL,student_name TEXT NOT NULL,
 request_digest TEXT NOT NULL,category TEXT NOT NULL CHECK(category IN ('ai_safety','privacy','community','bullying','staff_behavior','classroom','technical','other')),
 audience TEXT NOT NULL CHECK(audience IN ('org_only','org_and_class_teacher')),
 class_id INTEGER,class_name TEXT,teacher_id INTEGER,teacher_access_revoked_ms INTEGER,teacher_access_revocation_reason TEXT,
 description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=500),
 status TEXT NOT NULL CHECK(status IN ('submitted','handling','replied','closed')),revision INTEGER NOT NULL CHECK(revision>=1),
 created_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
 UNIQUE(org_id,student_id,request_digest),
 CHECK((class_id IS NULL AND class_name IS NULL) OR (class_id IS NOT NULL AND class_name IS NOT NULL)),
 CHECK((audience='org_only' AND teacher_id IS NULL AND teacher_access_revoked_ms IS NULL AND teacher_access_revocation_reason IS NULL)
 OR (audience='org_and_class_teacher' AND category IN ('classroom','technical') AND class_id IS NOT NULL AND teacher_id IS NOT NULL)),
 CHECK((teacher_access_revoked_ms IS NULL AND teacher_access_revocation_reason IS NULL) OR (teacher_access_revoked_ms IS NOT NULL AND teacher_access_revocation_reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_safety_report_org ON safety_reports(org_id,status,id);
CREATE INDEX IF NOT EXISTS idx_safety_report_student ON safety_reports(org_id,student_id,id);
CREATE INDEX IF NOT EXISTS idx_safety_report_teacher ON safety_reports(org_id,teacher_id,class_id,teacher_access_revoked_ms,id);
CREATE INDEX IF NOT EXISTS idx_safety_report_period ON safety_reports(created_ms,status);
CREATE TABLE IF NOT EXISTS safety_report_actions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,report_id INTEGER NOT NULL,org_id INTEGER NOT NULL,actor_id INTEGER NOT NULL,
 actor_role TEXT NOT NULL CHECK(actor_role IN ('student','teacher','org_admin')),
 action TEXT NOT NULL CHECK(action IN ('submit','acknowledge','reply','close')),
 message TEXT CHECK(message IS NULL OR length(message) BETWEEN 1 AND 500),
 report_revision INTEGER NOT NULL CHECK(report_revision>=1),created_ms INTEGER NOT NULL,
 UNIQUE(report_id,report_revision),
 CHECK((action='submit' AND actor_role='student' AND message IS NULL AND report_revision=1)
 OR (action IN ('acknowledge','reply') AND actor_role IN ('teacher','org_admin') AND report_revision>1)
 OR (action='close' AND actor_role='org_admin' AND report_revision>1)),
 CHECK(action<>'reply' OR message IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_safety_report_actions ON safety_report_actions(report_id,org_id,report_revision);
-- Workflow status/revision are the only mutable report content. Teacher
-- visibility is independently and permanently retired on relationship loss.
CREATE TRIGGER IF NOT EXISTS safety_report_immutable BEFORE UPDATE ON safety_reports
WHEN NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.student_name IS NOT OLD.student_name
 OR NEW.request_digest IS NOT OLD.request_digest OR NEW.category IS NOT OLD.category OR NEW.audience IS NOT OLD.audience
 OR NEW.class_id IS NOT OLD.class_id OR NEW.class_name IS NOT OLD.class_name OR NEW.teacher_id IS NOT OLD.teacher_id
 OR NEW.description IS NOT OLD.description OR NEW.created_ms IS NOT OLD.created_ms
 OR (OLD.teacher_access_revoked_ms IS NOT NULL AND (NEW.teacher_access_revoked_ms IS NOT OLD.teacher_access_revoked_ms OR NEW.teacher_access_revocation_reason IS NOT OLD.teacher_access_revocation_reason))
 OR (NEW.revision=OLD.revision AND (NEW.status IS NOT OLD.status OR NEW.updated_ms IS NOT OLD.updated_ms))
 OR (NEW.revision<>OLD.revision AND (NEW.revision<>OLD.revision+1 OR NEW.updated_ms<OLD.updated_ms OR NOT
   ((OLD.status='submitted' AND NEW.status IN ('handling','replied','closed')) OR
    (OLD.status IN ('handling','replied') AND NEW.status IN ('replied','closed')))))
BEGIN SELECT RAISE(ABORT,'immutable safety report'); END;
CREATE TRIGGER IF NOT EXISTS safety_report_no_delete BEFORE DELETE ON safety_reports
BEGIN SELECT RAISE(ABORT,'safety report retained'); END;
CREATE TRIGGER IF NOT EXISTS safety_report_no_replace BEFORE INSERT ON safety_reports
WHEN EXISTS(SELECT 1 FROM safety_reports WHERE id=NEW.id OR (org_id=NEW.org_id AND student_id=NEW.student_id AND request_digest=NEW.request_digest))
BEGIN SELECT RAISE(ABORT,'safety report history conflict'); END;
CREATE TRIGGER IF NOT EXISTS safety_report_action_immutable BEFORE UPDATE ON safety_report_actions
BEGIN SELECT RAISE(ABORT,'immutable safety report response'); END;
CREATE TRIGGER IF NOT EXISTS safety_report_action_no_delete BEFORE DELETE ON safety_report_actions
BEGIN SELECT RAISE(ABORT,'safety report response retained'); END;
CREATE TRIGGER IF NOT EXISTS safety_report_action_no_replace BEFORE INSERT ON safety_report_actions
WHEN EXISTS(SELECT 1 FROM safety_report_actions WHERE id=NEW.id OR (report_id=NEW.report_id AND report_revision=NEW.report_revision))
BEGIN SELECT RAISE(ABORT,'safety report response history conflict'); END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_class_change AFTER UPDATE OF org_id,teacher_id,status ON classes WHEN NEW.org_id IS NOT OLD.org_id OR NEW.teacher_id IS NOT OLD.teacher_id OR NEW.status IS NOT OLD.status
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='class_relationship_changed'
 WHERE class_id=OLD.id AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_class_delete AFTER DELETE ON classes
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='class_relationship_changed'
 WHERE class_id=OLD.id AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_membership_delete AFTER DELETE ON class_members
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='student_membership_changed'
 WHERE class_id=OLD.class_id AND student_id=OLD.user_id AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_membership_change AFTER UPDATE OF class_id,user_id ON class_members WHEN NEW.class_id IS NOT OLD.class_id OR NEW.user_id IS NOT OLD.user_id
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='student_membership_changed'
 WHERE class_id=OLD.class_id AND student_id=OLD.user_id AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_user_change AFTER UPDATE OF org_id,role,status ON users WHEN NEW.org_id IS NOT OLD.org_id OR NEW.role IS NOT OLD.role OR NEW.status IS NOT OLD.status
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='participant_identity_changed'
 WHERE (student_id=OLD.id OR teacher_id=OLD.id) AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_user_delete AFTER DELETE ON users
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='participant_identity_changed'
 WHERE (student_id=OLD.id OR teacher_id=OLD.id) AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_org_change AFTER UPDATE OF status ON orgs WHEN NEW.status IS NOT OLD.status
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='org_status_changed'
 WHERE org_id=OLD.id AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS safety_report_retire_org_delete AFTER DELETE ON orgs
BEGIN UPDATE safety_reports SET teacher_access_revoked_ms=MAX(created_ms,CAST(strftime('%s','now') AS INTEGER)*1000),teacher_access_revocation_reason='org_status_changed'
 WHERE org_id=OLD.id AND audience='org_and_class_teacher' AND teacher_access_revoked_ms IS NULL;
END;

-- Immutable minimal receipts: no imported file, password, or raw preview is stored.
CREATE TABLE IF NOT EXISTS account_batch_receipts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER NOT NULL, org_id INTEGER NOT NULL, request_id TEXT NOT NULL,
 request_digest TEXT NOT NULL, operation TEXT NOT NULL, result_json TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(actor_id,request_id)
);

-- v23: fixed metadata only; no generated or user content is retained.
CREATE TABLE IF NOT EXISTS student_content_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL,student_id INTEGER NOT NULL,
 stage TEXT NOT NULL CHECK(stage IN ('input','output')),modality TEXT NOT NULL CHECK(modality IN ('chat','code','vision','asr','knowledge','image','video','audio','demo')),
 reason TEXT NOT NULL CHECK(reason IN ('privacy_or_secret','explicit_harm_request','unsafe_output','external_link','inspect_limit','invalid_output')),
 usage_id INTEGER,status TEXT NOT NULL CHECK(status IN ('open','acknowledged')),revision INTEGER NOT NULL DEFAULT 1,
 created_ms INTEGER NOT NULL,acknowledged_ms INTEGER,acknowledged_by INTEGER,
 CHECK((status='open' AND revision=1 AND acknowledged_ms IS NULL AND acknowledged_by IS NULL) OR (status='acknowledged' AND revision=2 AND acknowledged_ms>=created_ms AND acknowledged_by IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_student_content_usage ON student_content_events(usage_id,stage) WHERE usage_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_student_content_org ON student_content_events(org_id,status,created_ms);
CREATE INDEX IF NOT EXISTS idx_student_content_sparse ON student_content_events(org_id,student_id,stage,modality,reason,created_ms);
CREATE TRIGGER IF NOT EXISTS student_content_event_immutable BEFORE UPDATE ON student_content_events
 WHEN NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.stage IS NOT OLD.stage OR NEW.modality IS NOT OLD.modality OR NEW.reason IS NOT OLD.reason OR NEW.usage_id IS NOT OLD.usage_id OR NEW.created_ms IS NOT OLD.created_ms OR OLD.status<>'open' OR NEW.status<>'acknowledged' OR NEW.revision<>OLD.revision+1
 BEGIN SELECT RAISE(ABORT,'immutable content safety event'); END;
CREATE TRIGGER IF NOT EXISTS student_content_event_no_delete BEFORE DELETE ON student_content_events BEGIN SELECT RAISE(ABORT,'content safety event retained'); END;
CREATE TRIGGER IF NOT EXISTS student_content_event_no_replace BEFORE INSERT ON student_content_events
 WHEN EXISTS(SELECT 1 FROM student_content_events WHERE id=NEW.id OR (usage_id IS NOT NULL AND usage_id=NEW.usage_id AND stage=NEW.stage))
 BEGIN SELECT RAISE(ABORT,'immutable content safety event'); END;
-- Explicit dated academic sessions are independent from the old weekly
-- schedule_json, realtime meeting login events, assignments and AI points.
CREATE TABLE IF NOT EXISTS academic_sessions (
 id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, class_id INTEGER NOT NULL,
 class_name TEXT NOT NULL, teacher_id INTEGER NOT NULL, teacher_name TEXT NOT NULL,
 lesson_id INTEGER, lesson_title TEXT, start_at TEXT NOT NULL, end_at TEXT NOT NULL,
 room_label TEXT NOT NULL DEFAULT '', room_key TEXT NOT NULL DEFAULT '',
 lesson_units INTEGER NOT NULL CHECK(lesson_units BETWEEN 1 AND 100),
 kind TEXT NOT NULL CHECK(kind IN ('regular','makeup')), source_session_id INTEGER, makeup_student_id INTEGER,
 status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','cancelled','attendance_confirmed','settled')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1), meeting_id INTEGER UNIQUE,
 created_by INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 confirmed_by INTEGER, confirmed_at TEXT, settled_by INTEGER, settled_at TEXT,
 CHECK((kind='regular' AND source_session_id IS NULL AND makeup_student_id IS NULL) OR
       (kind='makeup' AND source_session_id IS NOT NULL AND makeup_student_id IS NOT NULL)),
 CHECK(start_at<end_at)
);
CREATE INDEX IF NOT EXISTS idx_academic_sessions_calendar ON academic_sessions(org_id,start_at,end_at,status);
CREATE INDEX IF NOT EXISTS idx_academic_sessions_class ON academic_sessions(org_id,class_id,start_at);
CREATE INDEX IF NOT EXISTS idx_academic_sessions_makeup ON academic_sessions(org_id,source_session_id,makeup_student_id,status);
CREATE TABLE IF NOT EXISTS academic_roster (
 session_id INTEGER NOT NULL, org_id INTEGER NOT NULL, student_id INTEGER NOT NULL, student_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','present','late','absent','excused')),
 note TEXT NOT NULL DEFAULT '', joined_at TEXT,
 PRIMARY KEY(session_id,student_id)
);
CREATE INDEX IF NOT EXISTS idx_academic_roster_student ON academic_roster(org_id,student_id,session_id);
CREATE TABLE IF NOT EXISTS academic_leaves (
 id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, session_id INTEGER NOT NULL, student_id INTEGER NOT NULL, student_name TEXT NOT NULL,
 reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','withdrawn','needs_review')),
 revision INTEGER NOT NULL DEFAULT 1, requested_at TEXT NOT NULL, reviewed_at TEXT, reviewed_by INTEGER, review_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_academic_leaves_session ON academic_leaves(org_id,session_id,student_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_one_open_leave ON academic_leaves(session_id,student_id) WHERE status IN ('pending','approved','needs_review');
CREATE TABLE IF NOT EXISTS academic_session_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, session_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, actor_role TEXT NOT NULL,
 action TEXT NOT NULL, reason TEXT, detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_academic_events_session ON academic_session_events(session_id,id);
CREATE TRIGGER IF NOT EXISTS academic_events_no_update BEFORE UPDATE ON academic_session_events BEGIN SELECT RAISE(ABORT,'immutable academic history'); END;
CREATE TRIGGER IF NOT EXISTS academic_events_no_delete BEFORE DELETE ON academic_session_events BEGIN SELECT RAISE(ABORT,'immutable academic history'); END;
CREATE TABLE IF NOT EXISTS academic_lesson_ledger (
 id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, student_id INTEGER NOT NULL, student_name TEXT NOT NULL, actor_id INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('grant','consume')), units_signed INTEGER NOT NULL,
 balance_after INTEGER NOT NULL CHECK(balance_after>=0), session_id INTEGER, source_session_id INTEGER,
 reason TEXT NOT NULL, created_at TEXT NOT NULL,
 CHECK((kind='grant' AND units_signed>0 AND session_id IS NULL AND source_session_id IS NULL) OR (kind='consume' AND units_signed<0 AND session_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_academic_ledger_student ON academic_lesson_ledger(org_id,student_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_consume_once ON academic_lesson_ledger(org_id,session_id,student_id) WHERE kind='consume';
CREATE UNIQUE INDEX IF NOT EXISTS idx_academic_makeup_once ON academic_lesson_ledger(org_id,source_session_id,student_id) WHERE kind='consume' AND source_session_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS academic_ledger_no_update BEFORE UPDATE ON academic_lesson_ledger BEGIN SELECT RAISE(ABORT,'immutable academic ledger'); END;
CREATE TRIGGER IF NOT EXISTS academic_ledger_no_delete BEFORE DELETE ON academic_lesson_ledger BEGIN SELECT RAISE(ABORT,'immutable academic ledger'); END;
CREATE TRIGGER IF NOT EXISTS academic_ledger_no_replace BEFORE INSERT ON academic_lesson_ledger
 WHEN EXISTS(SELECT 1 FROM academic_lesson_ledger WHERE id=NEW.id OR (NEW.kind='consume' AND kind='consume' AND org_id=NEW.org_id AND student_id=NEW.student_id AND (session_id=NEW.session_id OR (NEW.source_session_id IS NOT NULL AND source_session_id=NEW.source_session_id))))
 BEGIN SELECT RAISE(ABORT,'immutable academic ledger'); END;
CREATE TABLE IF NOT EXISTS academic_requests (
 org_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, operation TEXT NOT NULL,
 request_id TEXT NOT NULL, request_digest TEXT NOT NULL, ref_id INTEGER NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(org_id,actor_id,operation,request_id)
);
CREATE TRIGGER IF NOT EXISTS academic_requests_no_update BEFORE UPDATE ON academic_requests BEGIN SELECT RAISE(ABORT,'immutable academic request'); END;
CREATE TRIGGER IF NOT EXISTS academic_requests_no_delete BEFORE DELETE ON academic_requests BEGIN SELECT RAISE(ABORT,'immutable academic request'); END;
CREATE TRIGGER IF NOT EXISTS academic_requests_no_replace BEFORE INSERT ON academic_requests
 WHEN EXISTS(SELECT 1 FROM academic_requests WHERE org_id=NEW.org_id AND actor_id=NEW.actor_id AND operation=NEW.operation AND request_id=NEW.request_id)
 BEGIN SELECT RAISE(ABORT,'immutable academic request'); END;
-- Once confirmed, session identity/plan and complete roster are frozen. The
-- only permitted terminal transition afterwards is explicit one-time settlement.
CREATE TRIGGER IF NOT EXISTS academic_session_no_delete BEFORE DELETE ON academic_sessions BEGIN SELECT RAISE(ABORT,'immutable academic session history'); END;
CREATE TRIGGER IF NOT EXISTS academic_session_no_replace BEFORE INSERT ON academic_sessions
 WHEN EXISTS(SELECT 1 FROM academic_sessions WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'immutable academic session history'); END;
CREATE TRIGGER IF NOT EXISTS academic_session_identity BEFORE UPDATE ON academic_sessions WHEN
 NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.class_id IS NOT OLD.class_id OR NEW.class_name IS NOT OLD.class_name OR
 NEW.lesson_id IS NOT OLD.lesson_id OR NEW.lesson_title IS NOT OLD.lesson_title OR NEW.lesson_units IS NOT OLD.lesson_units OR
 NEW.kind IS NOT OLD.kind OR NEW.source_session_id IS NOT OLD.source_session_id OR NEW.makeup_student_id IS NOT OLD.makeup_student_id OR
 NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at OR
 OLD.status IN ('cancelled','settled') OR
 OLD.status='attendance_confirmed' AND (NEW.status<>'settled' OR NEW.teacher_id IS NOT OLD.teacher_id OR NEW.teacher_name IS NOT OLD.teacher_name OR
 NEW.start_at IS NOT OLD.start_at OR NEW.end_at IS NOT OLD.end_at OR NEW.room_label IS NOT OLD.room_label OR NEW.room_key IS NOT OLD.room_key OR
 NEW.meeting_id IS NOT OLD.meeting_id OR NEW.confirmed_by IS NOT OLD.confirmed_by OR NEW.confirmed_at IS NOT OLD.confirmed_at) OR
 OLD.status='scheduled' AND NEW.status NOT IN ('scheduled','attendance_confirmed','cancelled') OR
 OLD.meeting_id IS NOT NULL AND NEW.meeting_id IS NOT OLD.meeting_id
 BEGIN SELECT RAISE(ABORT,'immutable academic session state'); END;
CREATE TRIGGER IF NOT EXISTS academic_roster_insert_frozen BEFORE INSERT ON academic_roster
 WHEN NOT EXISTS(SELECT 1 FROM academic_sessions WHERE id=NEW.session_id AND org_id=NEW.org_id AND status='scheduled')
 BEGIN SELECT RAISE(ABORT,'frozen academic attendance'); END;
CREATE TRIGGER IF NOT EXISTS academic_roster_update_frozen BEFORE UPDATE ON academic_roster
 WHEN NEW.session_id IS NOT OLD.session_id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.student_name IS NOT OLD.student_name
 OR NOT EXISTS(SELECT 1 FROM academic_sessions WHERE id=OLD.session_id AND org_id=OLD.org_id AND status='scheduled')
 BEGIN SELECT RAISE(ABORT,'frozen academic attendance'); END;
CREATE TRIGGER IF NOT EXISTS academic_roster_delete_frozen BEFORE DELETE ON academic_roster
 WHEN NOT EXISTS(SELECT 1 FROM academic_sessions WHERE id=OLD.session_id AND org_id=OLD.org_id AND status='scheduled')
 BEGIN SELECT RAISE(ABORT,'frozen academic attendance'); END;
CREATE TRIGGER IF NOT EXISTS academic_leave_no_delete BEFORE DELETE ON academic_leaves BEGIN SELECT RAISE(ABORT,'immutable academic leave history'); END;
CREATE TRIGGER IF NOT EXISTS academic_leave_no_replace BEFORE INSERT ON academic_leaves WHEN EXISTS(SELECT 1 FROM academic_leaves WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'immutable academic leave history'); END;
CREATE TRIGGER IF NOT EXISTS academic_leave_frozen BEFORE UPDATE ON academic_leaves WHEN
 NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.session_id IS NOT OLD.session_id OR NEW.student_id IS NOT OLD.student_id OR
 NEW.student_name IS NOT OLD.student_name OR NEW.reason IS NOT OLD.reason OR NEW.requested_at IS NOT OLD.requested_at OR
 NOT EXISTS(SELECT 1 FROM academic_sessions WHERE id=OLD.session_id AND org_id=OLD.org_id AND status='scheduled')
 BEGIN SELECT RAISE(ABORT,'immutable academic leave history'); END;
CREATE TRIGGER IF NOT EXISTS academic_events_no_replace BEFORE INSERT ON academic_session_events WHEN EXISTS(SELECT 1 FROM academic_session_events WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'immutable academic history'); END;
CREATE TRIGGER IF NOT EXISTS academic_ledger_validate BEFORE INSERT ON academic_lesson_ledger
 WHEN NEW.balance_after<>(SELECT COALESCE(SUM(units_signed),0) FROM academic_lesson_ledger WHERE org_id=NEW.org_id AND student_id=NEW.student_id)+NEW.units_signed
 OR NEW.balance_after>1000000000
 OR NEW.kind='grant' AND NEW.units_signed>1000000
 OR NEW.kind='consume' AND NOT EXISTS(SELECT 1 FROM academic_sessions s JOIN academic_roster r ON r.session_id=s.id AND r.org_id=s.org_id
  WHERE s.id=NEW.session_id AND s.org_id=NEW.org_id AND s.status='attendance_confirmed' AND s.lesson_units=-NEW.units_signed
  AND r.student_id=NEW.student_id AND r.status IN ('present','late') AND s.source_session_id IS NEW.source_session_id)
 BEGIN SELECT RAISE(ABORT,'invalid academic ledger entry'); END;

-- v26: per-asset, short-lived student media review. Payloads are logically
-- removed on reject/consume/retire/expiry; original history is metadata only.
CREATE TABLE IF NOT EXISTS student_media_policies(
 kind TEXT PRIMARY KEY CHECK(kind IN ('image','audio')),enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),binding_version TEXT,updated_by INTEGER NOT NULL,updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS student_media_reviews(
 id INTEGER PRIMARY KEY AUTOINCREMENT,org_id INTEGER NOT NULL,student_id INTEGER NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN ('vision_input','asr_input','image_output','audio_output')),
 request_digest TEXT NOT NULL,intent_digest TEXT NOT NULL,meeting_id INTEGER,class_id INTEGER,
 external_rev INTEGER NOT NULL,media_rev INTEGER NOT NULL,
 binding_version TEXT,format TEXT NOT NULL CHECK(format IN('png','wav')),sha256 TEXT,size_bytes INTEGER NOT NULL CHECK(size_bytes>=0 AND size_bytes<=5242880),payload BLOB,
 status TEXT NOT NULL CHECK(status IN('generating','pending','approved','rejected','consumed','expired','retired','failed')),
 revision INTEGER NOT NULL DEFAULT 1,created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,updated_ms INTEGER NOT NULL,
 reviewed_by INTEGER,reviewed_ms INTEGER,usage_id INTEGER,balance_points INTEGER,points INTEGER,
 UNIQUE(org_id,student_id,operation,request_digest),
 CHECK((meeting_id IS NULL AND class_id IS NULL) OR (meeting_id IS NOT NULL AND class_id IS NOT NULL)),
 CHECK((payload IS NULL) OR (sha256 IS NOT NULL AND length(payload)=size_bytes AND status IN('pending','approved'))),
 CHECK((status NOT IN('pending','approved')) OR (payload IS NOT NULL AND size_bytes>0 AND sha256 IS NOT NULL)),
 CHECK((status NOT IN('approved','rejected')) OR (reviewed_by IS NOT NULL AND reviewed_ms>=created_ms AND reviewed_ms<expires_ms AND revision>=2))
);
CREATE INDEX IF NOT EXISTS idx_student_media_org ON student_media_reviews(org_id,status,expires_ms);
CREATE INDEX IF NOT EXISTS idx_student_media_owner ON student_media_reviews(org_id,student_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_student_media_usage ON student_media_reviews(usage_id) WHERE usage_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS student_media_no_replace BEFORE INSERT ON student_media_reviews
 WHEN EXISTS(SELECT 1 FROM student_media_reviews WHERE id=NEW.id OR (org_id=NEW.org_id AND student_id=NEW.student_id AND operation=NEW.operation AND request_digest=NEW.request_digest))
 BEGIN SELECT RAISE(ABORT,'media review history retained'); END;
CREATE TRIGGER IF NOT EXISTS student_media_no_delete BEFORE DELETE ON student_media_reviews
 BEGIN SELECT RAISE(ABORT,'media review history retained'); END;
CREATE TRIGGER IF NOT EXISTS student_media_immutable BEFORE UPDATE ON student_media_reviews
 WHEN NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.operation IS NOT OLD.operation OR NEW.request_digest IS NOT OLD.request_digest OR NEW.intent_digest IS NOT OLD.intent_digest OR NEW.meeting_id IS NOT OLD.meeting_id OR NEW.class_id IS NOT OLD.class_id OR NEW.external_rev IS NOT OLD.external_rev OR NEW.media_rev IS NOT OLD.media_rev OR NEW.binding_version IS NOT OLD.binding_version OR NEW.format IS NOT OLD.format OR NEW.created_ms IS NOT OLD.created_ms OR NEW.expires_ms IS NOT OLD.expires_ms
 OR OLD.sha256 IS NOT NULL AND (NEW.sha256 IS NOT OLD.sha256 OR NEW.size_bytes IS NOT OLD.size_bytes)
 OR OLD.usage_id IS NOT NULL AND (NEW.usage_id IS NOT OLD.usage_id OR NEW.points IS NOT OLD.points OR NEW.balance_points IS NOT OLD.balance_points)
 OR OLD.reviewed_by IS NOT NULL AND (NEW.reviewed_by IS NOT OLD.reviewed_by OR NEW.reviewed_ms IS NOT OLD.reviewed_ms)
 OR OLD.status IN('rejected','consumed','expired','retired','failed') AND (NEW.status<>OLD.status OR NEW.payload IS NOT NULL)
 OR OLD.status='approved' AND NEW.status NOT IN('approved','expired','retired','consumed')
 OR OLD.status='pending' AND NEW.status NOT IN('approved','rejected','expired','retired')
 OR OLD.status='generating' AND NEW.status NOT IN('generating','pending','failed','retired','expired')
 OR OLD.payload IS NOT NULL AND NEW.payload IS NOT NULL AND NEW.payload IS NOT OLD.payload
 BEGIN SELECT RAISE(ABORT,'media review immutable proof'); END;
-- Changes retire outstanding reviews rather than reviving old permissions.
CREATE TRIGGER IF NOT EXISTS student_media_consent_retire AFTER UPDATE ON student_safety_consents
 WHEN NEW.scope IN('external_ai','media_upload') AND NEW.revision<>OLD.revision
 BEGIN UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
 WHERE org_id=NEW.org_id AND student_id=NEW.student_id AND status IN('pending','approved','generating'); END;
CREATE TRIGGER IF NOT EXISTS student_media_org_retire AFTER UPDATE OF status,contract_start,contract_end ON orgs
 WHEN NEW.status IS NOT OLD.status OR NEW.contract_start IS NOT OLD.contract_start OR NEW.contract_end IS NOT OLD.contract_end
 BEGIN UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
 WHERE org_id=OLD.id AND status IN('pending','approved','generating'); END;
CREATE TRIGGER IF NOT EXISTS student_media_member_retire AFTER DELETE ON class_members
 BEGIN UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
 WHERE class_id=OLD.class_id AND student_id=OLD.user_id AND status IN('pending','approved','generating'); END;
CREATE TRIGGER IF NOT EXISTS student_media_class_retire AFTER UPDATE OF status,org_id ON classes
 WHEN NEW.status IS NOT OLD.status OR NEW.org_id IS NOT OLD.org_id
 BEGIN UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
 WHERE class_id=OLD.id AND status IN('pending','approved','generating'); END;
CREATE TRIGGER IF NOT EXISTS student_media_meeting_end AFTER UPDATE OF state ON meetings WHEN NEW.state<>OLD.state
 BEGIN UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
 WHERE meeting_id=OLD.id AND operation IN('vision_input','asr_input') AND status IN('pending','approved','generating'); END;

-- Student-owned privacy requests contain only explicit target IDs, irrevocable
-- request/decision receipts, bounded cleanup proofs and minimal status metadata.
CREATE TABLE IF NOT EXISTS student_privacy_requests(
 id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, student_id INTEGER NOT NULL, student_name TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('export','delete')), request_id TEXT NOT NULL, request_digest TEXT NOT NULL,
 targets_json TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('pending','processing','completed','partial','rejected','withdrawn')),
 revision INTEGER NOT NULL DEFAULT 1, requested_at TEXT NOT NULL, updated_at TEXT NOT NULL, reviewed_at TEXT, reviewed_by INTEGER,
 results_json TEXT NOT NULL DEFAULT '{}', reject_reason TEXT, UNIQUE(org_id,student_id,request_id)
);
CREATE INDEX IF NOT EXISTS idx_student_privacy_org ON student_privacy_requests(org_id,status,id);
CREATE INDEX IF NOT EXISTS idx_student_privacy_owner ON student_privacy_requests(org_id,student_id,id);
CREATE TRIGGER IF NOT EXISTS student_privacy_no_delete BEFORE DELETE ON student_privacy_requests BEGIN SELECT RAISE(ABORT,'privacy request history retained'); END;
CREATE TRIGGER IF NOT EXISTS student_privacy_no_replace BEFORE INSERT ON student_privacy_requests
 WHEN EXISTS(SELECT 1 FROM student_privacy_requests WHERE id=NEW.id OR (org_id=NEW.org_id AND student_id=NEW.student_id AND request_id=NEW.request_id))
 BEGIN SELECT RAISE(ABORT,'privacy request history retained'); END;
CREATE TRIGGER IF NOT EXISTS student_privacy_immutable BEFORE UPDATE ON student_privacy_requests WHEN
 NEW.id IS NOT OLD.id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.student_name IS NOT OLD.student_name
 OR NEW.kind IS NOT OLD.kind OR NEW.request_id IS NOT OLD.request_id OR NEW.request_digest IS NOT OLD.request_digest OR NEW.targets_json IS NOT OLD.targets_json OR NEW.requested_at IS NOT OLD.requested_at
 OR OLD.status IN('completed','rejected','withdrawn')
 BEGIN SELECT RAISE(ABORT,'privacy request history retained'); END;
CREATE TABLE IF NOT EXISTS privacy_request_actions(
 privacy_id INTEGER NOT NULL, org_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, request_id TEXT NOT NULL, request_digest TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN('approve','reject','retry')), created_at TEXT NOT NULL, PRIMARY KEY(privacy_id,actor_id,request_id)
);
CREATE TRIGGER IF NOT EXISTS privacy_actions_no_update BEFORE UPDATE ON privacy_request_actions BEGIN SELECT RAISE(ABORT,'privacy action retained'); END;
CREATE TRIGGER IF NOT EXISTS privacy_actions_no_delete BEFORE DELETE ON privacy_request_actions BEGIN SELECT RAISE(ABORT,'privacy action retained'); END;
CREATE TRIGGER IF NOT EXISTS privacy_actions_no_replace BEFORE INSERT ON privacy_request_actions
 WHEN EXISTS(SELECT 1 FROM privacy_request_actions WHERE privacy_id=NEW.privacy_id AND actor_id=NEW.actor_id AND request_id=NEW.request_id)
 BEGIN SELECT RAISE(ABORT,'privacy action retained'); END;
CREATE TABLE IF NOT EXISTS privacy_work_cleanups(
 id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL, org_id INTEGER NOT NULL, student_id INTEGER NOT NULL, work_id INTEGER NOT NULL UNIQUE,
 root_dev TEXT,root_ino TEXT,proof_json TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('pending','quarantined','done','retained')), retained_reason TEXT,
 created_at TEXT NOT NULL,updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_privacy_cleanup_request ON privacy_work_cleanups(request_id,state);
CREATE TRIGGER IF NOT EXISTS privacy_cleanup_no_delete BEFORE DELETE ON privacy_work_cleanups BEGIN SELECT RAISE(ABORT,'privacy cleanup history retained'); END;
CREATE TRIGGER IF NOT EXISTS privacy_cleanup_no_replace BEFORE INSERT ON privacy_work_cleanups
 WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE id=NEW.id OR work_id=NEW.work_id)
 BEGIN SELECT RAISE(ABORT,'privacy cleanup history retained'); END;
CREATE TRIGGER IF NOT EXISTS privacy_cleanup_immutable BEFORE UPDATE ON privacy_work_cleanups WHEN
 NEW.id IS NOT OLD.id OR NEW.request_id IS NOT OLD.request_id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.work_id IS NOT OLD.work_id OR NEW.root_dev IS NOT OLD.root_dev OR NEW.root_ino IS NOT OLD.root_ino OR NEW.proof_json IS NOT OLD.proof_json OR NEW.created_at IS NOT OLD.created_at
 OR OLD.state IN('done','retained') OR OLD.state='quarantined' AND NEW.state='pending'
 BEGIN SELECT RAISE(ABORT,'privacy cleanup history retained'); END;
-- A detached draft cannot be reused or concurrently attached to evidence.
CREATE TRIGGER IF NOT EXISTS privacy_no_work_reuse BEFORE INSERT ON works WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE work_id=NEW.id) BEGIN SELECT RAISE(ABORT,'private draft retired'); END;
CREATE TRIGGER IF NOT EXISTS privacy_no_revision_reuse BEFORE INSERT ON work_revisions WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE work_id=NEW.work_id) BEGIN SELECT RAISE(ABORT,'private draft retired'); END;
CREATE TRIGGER IF NOT EXISTS privacy_no_kv_reuse BEFORE INSERT ON cloud_kv WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE work_id=NEW.work_id) BEGIN SELECT RAISE(ABORT,'private draft retired'); END;
CREATE TRIGGER IF NOT EXISTS privacy_no_assignment_reuse BEFORE INSERT ON assignment_submissions WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE work_id=NEW.work_id) BEGIN SELECT RAISE(ABORT,'private draft retired'); END;
CREATE TRIGGER IF NOT EXISTS privacy_no_share_reuse BEFORE INSERT ON public_work_shares WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE work_id=NEW.work_id) BEGIN SELECT RAISE(ABORT,'private draft retired'); END;
CREATE TRIGGER IF NOT EXISTS privacy_no_hackathon_reuse BEFORE INSERT ON hackathon_submissions WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE work_id=NEW.work_id) BEGIN SELECT RAISE(ABORT,'private draft retired'); END;
CREATE TRIGGER IF NOT EXISTS privacy_no_example_reuse BEFORE INSERT ON lesson_examples WHEN EXISTS(SELECT 1 FROM privacy_work_cleanups WHERE work_id=NEW.work_id) BEGIN SELECT RAISE(ABORT,'private draft retired'); END;
-- Reference media deduplication contains only opaque non-content metadata.
CREATE TABLE IF NOT EXISTS reference_media_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL, user_id INTEGER NOT NULL, meeting_id INTEGER,
 request_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN('image_to_image','first_frame','reference_image')),
 binding_version TEXT NOT NULL, provider_fingerprint TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN('pending','succeeded','failed')), usage_id INTEGER, job_id INTEGER UNIQUE,
 created_at TEXT NOT NULL, finished_at TEXT, UNIQUE(org_id,user_id,request_id)
);

-- v29: opt-in local operations scheduler. Only aggregate counters are retained.
-- No provider request, raw URL, credentials, actor or child identifiers.
CREATE TABLE IF NOT EXISTS operations_maintenance_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed')),
 attempts INTEGER NOT NULL CHECK(attempts>0),
 started_ms INTEGER NOT NULL, finished_ms INTEGER, last_success_ms INTEGER,
 next_run_ms INTEGER NOT NULL, lease_token TEXT, lease_expires_ms INTEGER,
 failure_code TEXT CHECK(failure_code IS NULL OR failure_code='maintenance_failed'),
 cleanup_json TEXT, abnormal_json TEXT
);
-- Imported source coordinates apply only to the exact extracted text.
-- Original uploaded bytes are intentionally not stored.
CREATE TABLE IF NOT EXISTS knowledge_doc_sources (
 doc_id INTEGER PRIMARY KEY REFERENCES knowledge_docs(id) ON DELETE CASCADE,
 format TEXT NOT NULL CHECK(format IN('txt','docx','pdf')), sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL,
 digest TEXT NOT NULL, segments_json TEXT NOT NULL, total_units INTEGER NOT NULL, empty_units INTEGER NOT NULL,
 imported_at TEXT NOT NULL
);

-- Opt-in real vector index: no original upload, raw query, provider key or
-- additional document text in these tables. The exact current citation hash
-- and configured provider binding are required before use.
CREATE TABLE IF NOT EXISTS knowledge_embedding_indexes (
 doc_id INTEGER PRIMARY KEY REFERENCES knowledge_docs(id) ON DELETE CASCADE,
 kb_id INTEGER NOT NULL, content_hash TEXT NOT NULL, binding_version TEXT NOT NULL,
 chunk_count INTEGER NOT NULL CHECK(chunk_count BETWEEN 1 AND 64), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge_embeddings (
 doc_id INTEGER NOT NULL REFERENCES knowledge_embedding_indexes(doc_id) ON DELETE CASCADE,
 kb_id INTEGER NOT NULL, start_pos INTEGER NOT NULL, end_pos INTEGER NOT NULL,
 excerpt_hash TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY(doc_id,start_pos,end_pos)
);
CREATE TABLE IF NOT EXISTS knowledge_embedding_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, scope_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
 request_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN('index','query')),
 binding_version TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('pending','succeeded','failed')),
 tokens INTEGER, created_ms INTEGER NOT NULL, finished_at TEXT, UNIQUE(user_id,request_id)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_embedding_rate ON knowledge_embedding_requests(scope_id,kind,created_ms);

CREATE INDEX IF NOT EXISTS idx_knowledge_embedding_actor_rate ON knowledge_embedding_requests(user_id,kind,created_ms);
CREATE INDEX IF NOT EXISTS idx_knowledge_embedding_global_rate ON knowledge_embedding_requests(kind,created_ms);
-- Additive guardian academic extension. Legacy guardian learning_summary stays
-- unchanged; a separate exact link + account requires both parties' consent.
CREATE TABLE IF NOT EXISTS guardian_academic_permissions (
 link_id INTEGER PRIMARY KEY,org_id INTEGER NOT NULL,student_id INTEGER NOT NULL,account_id INTEGER NOT NULL UNIQUE,
 org_authorized INTEGER NOT NULL CHECK(org_authorized IN(0,1)),
 guardian_authorized INTEGER NOT NULL CHECK(guardian_authorized IN(0,1)),
 revision INTEGER NOT NULL CHECK(revision>=1),updated_ms INTEGER NOT NULL,
 CHECK(guardian_authorized=0 OR org_authorized=1)
);
CREATE TABLE IF NOT EXISTS guardian_academic_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,link_id INTEGER NOT NULL,org_id INTEGER NOT NULL,revision INTEGER NOT NULL,
 actor_role TEXT NOT NULL CHECK(actor_role IN('org_admin','guardian','system')),actor_id INTEGER,
 action TEXT NOT NULL CHECK(action IN('org_enable','org_revoke','guardian_enable','guardian_revoke','link_revoked')),
 created_ms INTEGER NOT NULL,UNIQUE(link_id,revision)
);
CREATE TRIGGER IF NOT EXISTS guardian_academic_no_replace BEFORE INSERT ON guardian_academic_permissions
 WHEN EXISTS(SELECT 1 FROM guardian_academic_permissions WHERE link_id=NEW.link_id OR account_id=NEW.account_id)
 BEGIN SELECT RAISE(ABORT,'guardian academic authorization history retained'); END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_insert_scope BEFORE INSERT ON guardian_academic_permissions
 WHEN NOT EXISTS(SELECT 1 FROM guardian_links l JOIN guardian_accounts a ON a.link_id=l.id WHERE l.id=NEW.link_id AND l.org_id=NEW.org_id AND l.student_id=NEW.student_id AND a.id=NEW.account_id AND l.status='active' AND l.revoked_ms IS NULL)
 BEGIN SELECT RAISE(ABORT,'guardian academic scope mismatch'); END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_no_delete BEFORE DELETE ON guardian_academic_permissions
 BEGIN SELECT RAISE(ABORT,'guardian academic authorization history retained'); END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_identity BEFORE UPDATE ON guardian_academic_permissions
 WHEN NEW.link_id IS NOT OLD.link_id OR NEW.org_id IS NOT OLD.org_id OR NEW.student_id IS NOT OLD.student_id OR NEW.account_id IS NOT OLD.account_id OR NEW.revision<>OLD.revision+1 OR NEW.updated_ms<OLD.updated_ms
 BEGIN SELECT RAISE(ABORT,'guardian academic authorization identity retained'); END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_event_no_update BEFORE UPDATE ON guardian_academic_events BEGIN SELECT RAISE(ABORT,'guardian academic event retained'); END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_event_no_delete BEFORE DELETE ON guardian_academic_events BEGIN SELECT RAISE(ABORT,'guardian academic event retained'); END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_event_no_replace BEFORE INSERT ON guardian_academic_events
 WHEN EXISTS(SELECT 1 FROM guardian_academic_events WHERE id=NEW.id OR (link_id=NEW.link_id AND revision=NEW.revision))
 BEGIN SELECT RAISE(ABORT,'guardian academic event retained'); END;
CREATE TRIGGER IF NOT EXISTS guardian_academic_base_revoke AFTER UPDATE OF status ON guardian_links
 WHEN NEW.status='revoked' AND OLD.status<>'revoked'
 BEGIN
  UPDATE guardian_academic_permissions SET org_authorized=0,guardian_authorized=0,revision=revision+1,updated_ms=MAX(updated_ms,COALESCE(NEW.revoked_ms,CAST(strftime('%s','now') AS INTEGER)*1000))
   WHERE link_id=NEW.id AND (org_authorized=1 OR guardian_authorized=1);
  INSERT INTO guardian_academic_events(link_id,org_id,revision,actor_role,actor_id,action,created_ms)
   SELECT p.link_id,p.org_id,p.revision,'system',NULL,'link_revoked',p.updated_ms FROM guardian_academic_permissions p WHERE p.link_id=NEW.id AND NOT EXISTS(SELECT 1 FROM guardian_academic_events e WHERE e.link_id=p.link_id AND e.revision=p.revision);
 END;
