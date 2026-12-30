// 咔咔创客 · SQLite 数据层（Node 22 内置 node:sqlite，无原生编译依赖）
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {retireGuardianLegacy} from './retire-guardian-legacy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.KAKA_DATA_DIR || path.resolve(__dirname, '..', 'data');
export const CLOUD_DIR = path.join(DATA_DIR, 'cloud');
export const CURRENT_SCHEMA_VERSION = 33;

export function openDb(dbPath = process.env.KAKA_DB || path.join(DATA_DIR, 'kaka.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(CLOUD_DIR, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  try { migrateRbac(db); return db; } catch (err) { db.close(); throw err; }
}

// Version 1: additive RBAC migration. Never rewrite owner/tenant IDs or seed existing data.
// Return only relationship names/counts; operators inspect their own backup to resolve conflicts.
export function rbacIntegrityIssues(db) {
  const checks = {
    users_org: "SELECT COUNT(*) n FROM users u LEFT JOIN orgs o ON o.id=u.org_id WHERE (u.role='platform_admin' AND u.org_id IS NOT NULL) OR (u.role<>'platform_admin' AND o.id IS NULL) OR u.role NOT IN ('platform_admin','org_admin','teacher','student')",
    users_package: "SELECT COUNT(*) n FROM users u LEFT JOIN billing_packages p ON p.id=u.package_id WHERE u.package_id IS NOT NULL AND (p.id IS NULL OR p.org_id IS NOT u.org_id)",
    classes_org: "SELECT COUNT(*) n FROM classes c LEFT JOIN orgs o ON o.id=c.org_id WHERE o.id IS NULL",
    classes_teacher: "SELECT COUNT(*) n FROM classes c LEFT JOIN users u ON u.id=c.teacher_id WHERE c.teacher_id IS NOT NULL AND (u.id IS NULL OR u.org_id IS NOT c.org_id OR u.role NOT IN ('teacher','org_admin'))",
    classes_package: "SELECT COUNT(*) n FROM classes c LEFT JOIN billing_packages p ON p.id=c.package_id WHERE c.package_id IS NOT NULL AND (p.id IS NULL OR p.org_id IS NOT c.org_id)",
    class_members: "SELECT COUNT(*) n FROM class_members m LEFT JOIN classes c ON c.id=m.class_id LEFT JOIN users u ON u.id=m.user_id WHERE c.id IS NULL OR u.id IS NULL OR u.org_id IS NOT c.org_id OR u.role<>'student'",
    meetings_class: "SELECT COUNT(*) n FROM meetings m LEFT JOIN classes c ON c.id=m.class_id WHERE (c.id IS NOT NULL AND c.org_id IS NOT m.org_id) OR (m.state='live' AND c.id IS NULL)",
    meeting_members: "SELECT COUNT(*) n FROM meeting_members mm LEFT JOIN meetings m ON m.id=mm.meeting_id LEFT JOIN users u ON u.id=mm.user_id WHERE m.id IS NULL OR (u.id IS NULL AND m.state='live') OR (u.id IS NOT NULL AND u.org_id IS NOT m.org_id)",
    meetings_owner: "SELECT COUNT(*) n FROM meetings m LEFT JOIN users u ON u.id=m.opened_by WHERE m.state='live' AND (u.id IS NULL OR u.org_id IS NOT m.org_id OR u.role NOT IN ('teacher','org_admin'))",
    course_org: "SELECT COUNT(*) n FROM course_series c LEFT JOIN orgs o ON o.id=c.org_id WHERE (c.source='school' AND o.id IS NULL) OR (c.org_id IS NOT NULL AND o.id IS NULL)",
    lessons: "SELECT COUNT(*) n FROM lessons l LEFT JOIN course_series c ON c.id=l.series_id WHERE c.id IS NULL",
    lesson_assets: "SELECT COUNT(*) n FROM lesson_assets a LEFT JOIN lessons l ON l.id=a.lesson_id WHERE l.id IS NULL",
    prompt_templates: "SELECT COUNT(*) n FROM prompt_templates p LEFT JOIN lessons l ON l.id=p.lesson_id WHERE l.id IS NULL",
    prompt_overrides: "SELECT COUNT(*) n FROM prompt_overrides p LEFT JOIN lessons l ON l.id=p.lesson_id LEFT JOIN users u ON u.id=p.teacher_id WHERE l.id IS NULL OR u.id IS NULL",
    lesson_notes: "SELECT COUNT(*) n FROM lesson_notes p LEFT JOIN lessons l ON l.id=p.lesson_id LEFT JOIN users u ON u.id=p.teacher_id WHERE l.id IS NULL OR u.id IS NULL",
    works_owner: "SELECT COUNT(*) n FROM works w LEFT JOIN users u ON u.id=w.user_id WHERE u.id IS NULL OR u.org_id IS NOT w.org_id",
    works_class: "SELECT COUNT(*) n FROM works w JOIN classes c ON c.id=w.class_id WHERE c.org_id IS NOT w.org_id",
    work_revisions: "SELECT COUNT(*) n FROM work_revisions r LEFT JOIN works w ON w.id=r.work_id WHERE w.id IS NULL",
    work_revision_pointers: "SELECT COUNT(*) n FROM works w LEFT JOIN work_revisions a ON a.id=w.current_revision_id LEFT JOIN work_revisions b ON b.id=w.published_revision_id WHERE (w.current_revision_id IS NOT NULL AND (a.id IS NULL OR a.work_id IS NOT w.id)) OR (w.published_revision_id IS NOT NULL AND (b.id IS NULL OR b.work_id IS NOT w.id))",
    cloud_kv: "SELECT COUNT(*) n FROM cloud_kv k LEFT JOIN works w ON w.id=k.work_id WHERE w.id IS NULL",
    student_orders: "SELECT COUNT(*) n FROM student_orders s LEFT JOIN users u ON u.id=s.student_id LEFT JOIN billing_packages p ON p.id=s.package_id WHERE (u.id IS NOT NULL AND u.org_id IS NOT s.org_id) OR (p.id IS NOT NULL AND p.org_id IS NOT s.org_id) OR (s.status IN ('paid','draft') AND (u.id IS NULL OR (s.package_id IS NOT NULL AND p.id IS NULL)))",
    hackathon_submissions: "SELECT COUNT(*) n FROM hackathon_submissions s JOIN works w ON w.id=s.work_id WHERE s.org_id IS NOT w.org_id OR s.user_id IS NOT w.user_id",
    usage_records: "SELECT COUNT(*) n FROM usage_records x LEFT JOIN users u ON u.id=x.user_id LEFT JOIN meetings m ON m.id=x.meeting_id WHERE (u.id IS NOT NULL AND u.org_id IS NOT x.org_id) OR (m.id IS NOT NULL AND m.org_id IS NOT x.org_id)",
    point_ledger: "SELECT COUNT(*) n FROM point_ledger x JOIN users u ON u.id=x.user_id WHERE u.org_id IS NOT x.org_id",
    recharge_orders: "SELECT COUNT(*) n FROM recharge_orders x JOIN users u ON u.id=x.user_id WHERE u.org_id IS NOT x.org_id",
    inbox_messages: "SELECT COUNT(*) n FROM inbox_messages x JOIN users u ON u.id=x.user_id WHERE x.org_id IS NOT NULL AND u.org_id IS NOT x.org_id",
    training_progress: "SELECT COUNT(*) n FROM training_progress p JOIN users u ON u.id=p.user_id JOIN training_lessons l ON l.id=p.lesson_id JOIN teacher_trainings t ON t.id=l.training_id WHERE t.org_id IS NOT NULL AND t.org_id IS NOT u.org_id",
    knowledge_docs: "SELECT COUNT(*) n FROM knowledge_docs d LEFT JOIN knowledge_bases k ON k.id=d.kb_id WHERE k.id IS NULL",
    ai_media_jobs: "SELECT COUNT(*) n FROM ai_media_jobs j JOIN users u ON u.id=j.user_id WHERE u.org_id IS NOT j.org_id",
  };
  return Object.entries(checks).flatMap(([relationship, sql]) => {
    const count = Number(db.prepare(sql).get().n);
    return count ? [{ relationship, count }] : [];
  });
}

function migrateRbac(db) {
  // Read version inside the same transaction as the schema changes below.
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = Number(db.prepare('PRAGMA user_version').get().user_version);
    if (version > CURRENT_SCHEMA_VERSION) throw new Error('数据库版本超出当前服务端支持范围');
    // v32 replaces two existing public-card protection triggers only: the
    // identical authorization predicates/atomic retirement now use institution
    // wording for NEW revocations. Historic card rows/reasons are untouched.
    if(version<32)db.exec('DROP TRIGGER IF EXISTS safety_public_share_retire_update; DROP TRIGGER IF EXISTS safety_public_share_retire_insert;');
    db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    if (version === 0) {
      const columns = new Set(db.prepare('PRAGMA table_info(handoffs)').all().map(c => c.name));
      if (!columns.has('issued_by')) db.exec('ALTER TABLE handoffs ADD COLUMN issued_by INTEGER');
      if (!columns.has('user_token_version')) db.exec('ALTER TABLE handoffs ADD COLUMN user_token_version INTEGER');
      const issues = rbacIntegrityIssues(db);
      if (issues.length) throw new Error('RBAC integrity preflight failed: ' + issues.map(i => i.relationship + '=' + i.count).join(', ') + '；请先核查备份并人工确认归属');
      db.exec('PRAGMA user_version = 1');
    }
    if (version < 2) {
      // Version 2: explicit classroom work ownership. Legacy class-only works stay unbound.
      const columns = new Set(db.prepare('PRAGMA table_info(works)').all().map(c => c.name));
      if (!columns.has('meeting_id')) db.exec('ALTER TABLE works ADD COLUMN meeting_id INTEGER');
      const bad = Number(db.prepare(`SELECT COUNT(*) AS n FROM works w
        LEFT JOIN meetings m ON m.id=w.meeting_id
        LEFT JOIN classes c ON c.id=w.class_id
        LEFT JOIN users u ON u.id=w.user_id
        LEFT JOIN orgs o ON o.id=w.org_id
        LEFT JOIN meeting_members mm ON mm.meeting_id=w.meeting_id AND mm.user_id=w.user_id
        WHERE w.meeting_id IS NOT NULL AND (
          m.id IS NULL OR c.id IS NULL OR u.id IS NULL OR o.id IS NULL OR mm.user_id IS NULL
          OR m.org_id IS NOT w.org_id OR m.class_id IS NOT w.class_id
          OR c.org_id IS NOT w.org_id OR u.org_id IS NOT w.org_id)`).get().n);
      if (bad) throw new Error('Classroom work integrity preflight failed: works_meeting=' + bad + '；请先核查备份并人工确认归属');
      db.exec('CREATE INDEX IF NOT EXISTS idx_works_org_meeting ON works(org_id, meeting_id, user_id)');
      db.exec('PRAGMA user_version = 2');
    }
    if (version < 3) {
      // Classroom assignment records are additive. Never infer recipients or rewrite historical ownership.
      const checks = {
        assignments: `SELECT COUNT(*) n FROM assignments a
          LEFT JOIN orgs o ON o.id=a.org_id LEFT JOIN classes c ON c.id=a.class_id
          LEFT JOIN users u ON u.id=a.created_by LEFT JOIN meetings m ON m.id=a.meeting_id
          LEFT JOIN lessons l ON l.id=a.lesson_id LEFT JOIN course_series cs ON cs.id=l.series_id
          WHERE o.id IS NULL OR c.id IS NULL OR u.id IS NULL OR c.org_id IS NOT a.org_id OR u.org_id IS NOT a.org_id
            OR (a.meeting_id IS NOT NULL AND (m.id IS NULL OR m.org_id IS NOT a.org_id OR m.class_id IS NOT a.class_id OR m.lesson_id IS NOT a.lesson_id))
            OR (a.lesson_id IS NOT NULL AND (l.id IS NULL OR cs.id IS NULL))
            OR (a.status='draft' AND (a.published_at IS NOT NULL OR a.closed_at IS NOT NULL))
            OR (a.status='published' AND (a.published_at IS NULL OR a.closed_at IS NOT NULL))
            OR (a.status='closed' AND (a.published_at IS NULL OR a.closed_at IS NULL))`,
        assignment_recipients: `SELECT COUNT(*) n FROM assignment_recipients r
          LEFT JOIN assignments a ON a.id=r.assignment_id LEFT JOIN users u ON u.id=r.student_id
          WHERE a.id IS NULL OR u.id IS NULL OR a.org_id IS NOT r.org_id OR u.org_id IS NOT r.org_id OR a.status='draft'`,
        assignment_submissions: `SELECT COUNT(*) n FROM assignment_submissions s
          LEFT JOIN assignment_recipients r ON r.id=s.recipient_id LEFT JOIN assignments a ON a.id=s.assignment_id
          LEFT JOIN works w ON w.id=s.work_id LEFT JOIN work_revisions v ON v.id=s.work_revision_id
          LEFT JOIN users reviewer ON reviewer.id=s.reviewed_by
          WHERE r.id IS NULL OR a.id IS NULL OR w.id IS NULL OR v.id IS NULL
            OR r.org_id IS NOT s.org_id OR r.student_id IS NOT s.student_id OR r.assignment_id IS NOT s.assignment_id
            OR w.org_id IS NOT s.org_id OR w.user_id IS NOT s.student_id OR v.work_id IS NOT s.work_id
            OR (s.status='submitted' AND (s.reviewed_by IS NOT NULL OR s.reviewed_at IS NOT NULL OR s.feedback IS NOT NULL))
            OR (s.status IN ('returned','reviewed') AND (reviewer.id IS NULL OR reviewer.org_id IS NOT s.org_id OR s.reviewed_at IS NULL OR s.feedback IS NULL))`,
      };
      const issues = Object.entries(checks).flatMap(([name,sql])=>{const n=Number(db.prepare(sql).get().n);return n?[name+'='+n]:[];});
      if (issues.length) throw new Error('Assignment integrity preflight failed: '+issues.join(', ')+'；请先核查备份并人工确认归属');
      db.exec('PRAGMA user_version = 3');
    }
    if(version<4){
      // Legacy educational/marketing collections are NOT opted in to Agent retrieval.
      // Add explicit permissions and revision evidence, preserving all document bytes.
      const baseCols=new Set(db.prepare('PRAGMA table_info(knowledge_bases)').all().map(c=>c.name));
      for(const [name,type] of [['agent_enabled','INTEGER NOT NULL DEFAULT 0'],['student_visible','INTEGER NOT NULL DEFAULT 0'],['student_approved_at','TEXT'],['student_approved_by','INTEGER'],['revision','INTEGER NOT NULL DEFAULT 1']]){
        if(!baseCols.has(name))db.exec('ALTER TABLE knowledge_bases ADD COLUMN '+name+' '+type);
      }
      const docCols=new Set(db.prepare('PRAGMA table_info(knowledge_docs)').all().map(c=>c.name));
      if(!docCols.has('revision'))db.exec('ALTER TABLE knowledge_docs ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
      // A pre-v4 database has no trusted Agent/student publication history. Even
      // imported partial flags are not evidence of opt-in; preserve content but
      // require a fresh, explicit review before making any legacy library available.
      db.exec("UPDATE knowledge_bases SET agent_enabled=0,student_visible=0,student_approved_at=NULL,student_approved_by=NULL,revision=revision+1 WHERE agent_enabled<>0 OR student_visible<>0 OR student_approved_at IS NOT NULL OR student_approved_by IS NOT NULL");
      db.exec('CREATE INDEX IF NOT EXISTS idx_knowledge_scope ON knowledge_bases(org_id,status,agent_enabled,student_visible); CREATE INDEX IF NOT EXISTS idx_knowledge_docs_kb ON knowledge_docs(kb_id,id);');
      db.exec('PRAGMA user_version = 4');
    }
    if(version<5){
      // Historical external addresses/commands are retained but never enabled or executed.
      // Pre-v5 policy flags cannot represent a trusted explicit first-party authorization.
      db.exec("UPDATE mcp_connectors SET enabled=0 WHERE enabled IS NOT 0");
      db.exec("UPDATE teaching_feature_platform SET enabled=0,revision=revision+1 WHERE enabled<>0");
      db.exec("UPDATE teaching_feature_org SET enabled=0,student_enabled=0,revision=revision+1 WHERE enabled<>0 OR student_enabled<>0");
      db.exec('PRAGMA user_version = 5');
    }
    if(version<6){
      // Pre-v6 partial records cannot prove valid review/public activation. Preserve history, retire them.
      db.exec("UPDATE public_work_shares SET status='revoked',revoked_at=datetime('now'),revocation_reason='旧分享需重新审核',revision=revision+1 WHERE status IN ('pending','approved')");
      db.exec('PRAGMA user_version = 6');
    }
    if(version<7){
      db.exec("UPDATE asr_config SET enabled=0,compatible_confirmed=0,revision=revision+1 WHERE enabled<>0 OR compatible_confirmed<>0");
      db.exec("UPDATE ai_models SET enabled=0,is_default=0 WHERE name='kaka-asr'");
      db.exec('PRAGMA user_version = 7');
    }
    if(version<8){
      // Retire pre-HMAC demonstration codes; never accept legacy plaintext.
      db.exec("UPDATE sms_codes SET code=NULL,used=1 WHERE code IS NOT NULL OR used IS NOT 1");
      db.exec("UPDATE sms_challenges SET status='superseded',code_digest=NULL WHERE status IN ('pending','sent')");
      db.exec('PRAGMA user_version = 8');
    }
    if(version<9){
      const cols=new Set(db.prepare('PRAGMA table_info(recharge_orders)').all().map(c=>c.name));
      for(const [name,type] of [
        ['checkout_version','INTEGER NOT NULL DEFAULT 0'],['amount_fen','INTEGER'],['points_per_yuan','INTEGER'],
        ['idempotency_digest','TEXT'],['app_id','TEXT'],['merchant_id','TEXT'],['transaction_id','TEXT'],
        ['payment_state',"TEXT NOT NULL DEFAULT 'legacy_unverified'"],['provider_trade_state','TEXT'],['code_url','TEXT'],
        ['operation_token','TEXT'],['operation_until_ms','INTEGER'],['updated_at','TEXT'],['closed_at','TEXT']
      ])if(!cols.has(name))db.exec('ALTER TABLE recharge_orders ADD COLUMN '+name+' '+type);
      // Historical orders retain status/amount/points and the actual ledger.
      // Pre-v9 pending rows have no trusted checkout or signed provider proof.
      db.exec("UPDATE recharge_orders SET checkout_version=0,payment_state='legacy_unverified',idempotency_digest=NULL,code_url=NULL,operation_token=NULL,operation_until_ms=NULL");
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_recharge_v9_out ON recharge_orders(out_trade_no) WHERE checkout_version=1; CREATE UNIQUE INDEX IF NOT EXISTS idx_recharge_v9_request ON recharge_orders(org_id,user_id,idempotency_digest) WHERE checkout_version=1; CREATE UNIQUE INDEX IF NOT EXISTS idx_recharge_v9_transaction ON recharge_orders(transaction_id) WHERE checkout_version=1 AND transaction_id IS NOT NULL;");
      db.exec('PRAGMA user_version = 9');
    }
    if(version<10){
      // A pre-v10 DB cannot establish trusted new refund/accounting history.
      // Preserve existing recharge and ledger data; ambiguous imported partial
      // refund records require manual backup review rather than guessing.
      for(const t of ['recharge_refunds','refund_hold_receipts','wechat_refund_notifications']){
        if(Number(db.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)>0)throw new Error('退款迁移发现未验证的历史记录，请先人工核对备份：'+t);
      }
      db.exec('PRAGMA user_version = 10');
    }
    if(version<11){
      for(const t of ['invoice_requests','invoice_evidence']){
        if(Number(db.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)>0)throw new Error('发票迁移发现未验证历史记录，请先人工核对备份：'+t);
      }
      db.exec('PRAGMA user_version = 11');
    }
    if(version<12){
      // Pre-v12 operational dates are not verified signed contract evidence.
      // Do not synthesize a contract or retroactively infer any sharing/review.
      for(const t of ['org_contracts','org_contract_versions','org_contract_reviews','org_contract_offline_records']){
        if(Number(db.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)>0)throw new Error('合同迁移发现未验证历史记录，请先人工核对备份：'+t);
      }
      db.exec('PRAGMA user_version = 12');
    }
    if(version<13){
      // No guardian consent or credentials can be inferred from existing students.
      for(const t of ['guardian_links','guardian_accounts','guardian_sessions','guardian_rate_events']){
        if(Number(db.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)>0)throw new Error('家长授权迁移发现未验证历史记录，请先人工核对备份：'+t);
      }
      db.exec('PRAGMA user_version = 13');
    }
    if(version<14){
      // Historical bound/master/schedule flags never prove guardian opt-in or an
      // actual WeChat provider relationship. Preserve them without enabling.
      for(const t of ['guardian_notice_org_settings','guardian_notice_preferences','guardian_notices']){
        if(Number(db.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)>0)throw new Error('家长提醒迁移发现未验证历史记录，请先人工核对备份：'+t);
      }
      db.exec('PRAGMA user_version = 14');
    }
    if(version<15){
      // Previously declared public-card permission was not independently
      // verified institutional consent. Preserve the source/review history,
      // retire old student requests/bearers, and require a new application.
      for(const t of ['student_safety_consents','student_safety_consent_events']){
        if(Number(db.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)>0)throw new Error('学生保护迁移发现未验证授权历史，请先人工核对备份：'+t);
      }
      db.exec("UPDATE public_work_shares SET status='revoked',token_digest=NULL,revoked_at=datetime('now'),revocation_reason='学生公开分享须重新核实监护许可',revision=revision+1 WHERE owner_role='student' AND status IN ('pending','approved')");
      db.exec('PRAGMA user_version = 15');
    }
    if(version<16){
      // No report history or child sharing permission can be inferred from
      // legacy learning data. An unexplained partial import fails closed.
      for(const t of ['safety_reports','safety_report_actions']){
        if(Number(db.prepare("SELECT COUNT(*) AS n FROM "+t).get().n)>0)throw new Error('学生安全报告迁移发现未验证历史，请先人工核对备份：'+t);
      }
      db.exec('PRAGMA user_version = 16');
    }
    if(version<17){
      // Independent login deadline; never infer it from package/legacy validity
      // dates. Existing rows remain unlimited unless an explicit value already
      // exists in an imported partial schema (account validity is checked live).
      const columns=new Set(db.prepare('PRAGMA table_info(users)').all().map(c=>c.name));
      if(!columns.has('account_expires_at')) db.exec('ALTER TABLE users ADD COLUMN account_expires_at TEXT DEFAULT NULL');
      db.exec('PRAGMA user_version = 17');
    }
    if(version<18){
      if(Number(db.prepare('SELECT COUNT(*) n FROM student_order_requests').get().n)>0)throw new Error('套餐订单迁移发现未核对的历史请求凭证，请先人工核查备份');
      // Explicit model restrictions never inferred from marketing feature text.
      // Historical order grants/deadlines remain unknown, not guessed.
      for(const [table,fields] of [['billing_packages',[['allowed_models','TEXT DEFAULT NULL']]],['student_orders',[['granted_points','INTEGER'],['package_expire_before','TEXT'],['package_expire_after','TEXT']]]]){
        const columns=new Set(db.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name));
        for(const [name,type] of fields)if(!columns.has(name))db.exec('ALTER TABLE '+table+' ADD COLUMN '+name+' '+type);
      }
      db.exec('PRAGMA user_version = 18');
    }
    if(version<19){
      // Legacy scope rows/settings remain intact and are interpreted
      // conservatively at runtime. Never infer prior traffic or counters.
      db.exec('PRAGMA user_version = 19');
    }
    if(version<20){
      // Legacy accounts remain unchanged. Do not invent TOTP enrollment,
      // password-change obligations or persistent login failures.
      for(const table of ['login_failure_buckets','auth_mfa_accounts','auth_mfa_enrollments','auth_mfa_recovery_codes','auth_mfa_challenges']){
        if(Number(db.prepare('SELECT COUNT(*) n FROM '+table).get().n)>0)throw new Error('认证安全迁移发现未核对的历史凭证：'+table);
      }
      const columns=new Set(db.prepare('PRAGMA table_info(users)').all().map(c=>c.name));
      if(!columns.has('must_change_password'))db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN (0,1))');
      db.exec('PRAGMA user_version = 20');
    }
    if(version<21){
      const columns=new Set(db.prepare('PRAGMA table_info(lesson_assets)').all().map(c=>c.name));
      if(!columns.has('blob_id'))db.exec('ALTER TABLE lesson_assets ADD COLUMN blob_id INTEGER');
      if(!columns.has('preview_blob_id'))db.exec('ALTER TABLE lesson_assets ADD COLUMN preview_blob_id INTEGER');
      // Neither old paths, URLs nor content are proof of a managed binary.
      for(const table of ['course_asset_blobs','course_asset_uploads']){
        if(Number(db.prepare('SELECT COUNT(*) n FROM '+table).get().n)>0)throw new Error('课程附件迁移发现未核对的历史上传记录，请先核查备份');
      }
      db.exec('PRAGMA user_version = 21');
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_lesson_asset_blob ON lesson_assets(blob_id);
      CREATE INDEX IF NOT EXISTS idx_lesson_asset_preview_blob ON lesson_assets(preview_blob_id);
      CREATE TRIGGER IF NOT EXISTS private_asset_upload_no_replace BEFORE INSERT ON course_asset_uploads
       WHEN EXISTS(SELECT 1 FROM course_asset_uploads WHERE upload_id=NEW.upload_id OR (actor_id=NEW.actor_id AND request_digest=NEW.request_digest))
       BEGIN SELECT RAISE(ABORT,'immutable course asset upload'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_upload_no_delete BEFORE DELETE ON course_asset_uploads BEGIN SELECT RAISE(ABORT,'immutable course asset upload'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_upload_state BEFORE UPDATE ON course_asset_uploads
       WHEN NEW.upload_id IS NOT OLD.upload_id OR NEW.actor_id IS NOT OLD.actor_id OR NEW.actor_org_id IS NOT OLD.actor_org_id OR NEW.owner_org_id IS NOT OLD.owner_org_id OR NEW.lesson_id IS NOT OLD.lesson_id OR NEW.request_digest IS NOT OLD.request_digest OR NEW.intent_hash IS NOT OLD.intent_hash OR NEW.filename IS NOT OLD.filename OR NEW.title IS NOT OLD.title OR NEW.asset_group IS NOT OLD.asset_group OR NEW.sort IS NOT OLD.sort OR NEW.format IS NOT OLD.format OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.allow_cross_org_copy IS NOT OLD.allow_cross_org_copy OR NEW.expected_sha256 IS NOT OLD.expected_sha256 OR NEW.created_ms IS NOT OLD.created_ms OR NEW.expires_ms IS NOT OLD.expires_ms
       OR OLD.status='completed'
       OR OLD.status='pending' AND NEW.status NOT IN ('pending','writing','expired')
       OR OLD.status='writing' AND NEW.status NOT IN ('writing','completed','failed','expired')
       OR OLD.status IN ('failed','expired') AND (NEW.status<>OLD.status OR NEW.retained_bytes>OLD.retained_bytes)
       BEGIN SELECT RAISE(ABORT,'immutable course asset upload'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_blob_no_replace BEFORE INSERT ON course_asset_blobs WHEN EXISTS(SELECT 1 FROM course_asset_blobs WHERE id=NEW.id OR storage_key=NEW.storage_key)
       BEGIN SELECT RAISE(ABORT,'immutable course asset blob'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_blob_no_delete BEFORE DELETE ON course_asset_blobs BEGIN SELECT RAISE(ABORT,'immutable course asset blob'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_blob_metadata BEFORE UPDATE ON course_asset_blobs
      WHEN NEW.id IS NOT OLD.id OR NEW.storage_key IS NOT OLD.storage_key OR NEW.owner_org_id IS NOT OLD.owner_org_id OR NEW.filename IS NOT OLD.filename OR NEW.format IS NOT OLD.format OR NEW.mime IS NOT OLD.mime OR NEW.sha256 IS NOT OLD.sha256 OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.allow_cross_org_copy IS NOT OLD.allow_cross_org_copy OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at OR (OLD.state='retired' AND NEW.state<>'retired')
      BEGIN SELECT RAISE(ABORT,'immutable course asset blob'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_blob_referenced BEFORE UPDATE OF state ON course_asset_blobs
       WHEN NEW.state='retired' AND EXISTS(SELECT 1 FROM lesson_assets WHERE blob_id=OLD.id OR preview_blob_id=OLD.id) BEGIN SELECT RAISE(ABORT,'course asset still referenced'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_reference_insert BEFORE INSERT ON lesson_assets
       WHEN (NEW.blob_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM course_asset_blobs WHERE id=NEW.blob_id AND state='ready' AND purged_at IS NULL))
       OR (NEW.preview_blob_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM course_asset_blobs b JOIN course_asset_blobs p ON p.id=NEW.preview_blob_id WHERE b.id=NEW.blob_id AND b.format='pptx' AND p.format IN ('pdf','png','jpeg') AND p.state='ready' AND p.purged_at IS NULL))
       BEGIN SELECT RAISE(ABORT,'invalid course asset reference'); END;
      CREATE TRIGGER IF NOT EXISTS private_asset_reference_update BEFORE UPDATE OF blob_id,preview_blob_id ON lesson_assets
       WHEN NEW.blob_id IS NOT OLD.blob_id OR (NEW.preview_blob_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM course_asset_blobs b JOIN course_asset_blobs p ON p.id=NEW.preview_blob_id WHERE b.id=NEW.blob_id AND b.format='pptx' AND p.format IN ('pdf','png','jpeg') AND p.state='ready' AND p.purged_at IS NULL))
       BEGIN SELECT RAISE(ABORT,'invalid course asset reference'); END;
    `);
    if(version<22){
      if(Number(db.prepare('SELECT COUNT(*) n FROM account_batch_receipts').get().n)>0)throw new Error('批量账号迁移发现未核对的历史请求凭证');
      db.exec('PRAGMA user_version = 22');
    }
    if(version<23){
      if(Number(db.prepare('SELECT COUNT(*) n FROM student_content_events').get().n)>0)throw new Error('学生内容安全迁移发现未核对的历史记录');
      // Remove only the known raw preview/prompt/upstream object keys from
      // provably same-tenant current student usage records. Preserve all
      // accounting, refund and submission proof keys exactly; never guess.
      db.exec(`UPDATE usage_records SET detail=json_remove(detail,'$.prompt','$.reply_preview','$.upstream_usage')
       WHERE CASE WHEN json_valid(detail) THEN json_type(detail)='object' ELSE 0 END
       AND EXISTS(SELECT 1 FROM users u WHERE u.id=usage_records.user_id AND u.org_id=usage_records.org_id AND u.role='student')
       AND CASE WHEN json_valid(detail) THEN (json_type(detail,'$.prompt') IS NOT NULL OR json_type(detail,'$.reply_preview') IS NOT NULL OR json_type(detail,'$.upstream_usage') IS NOT NULL) ELSE 0 END`);
      db.exec('PRAGMA user_version = 23');
    }
    if(version<24){
      const cols=new Set(db.prepare('PRAGMA table_info(creative_materials)').all().map(c=>c.name));
      for(const [name,type] of [['blob_id','INTEGER'],['revision','INTEGER NOT NULL DEFAULT 1'],['delivery_requests','INTEGER NOT NULL DEFAULT 0'],['updated_at','TEXT']])if(!cols.has(name))db.exec('ALTER TABLE creative_materials ADD COLUMN '+name+' '+type);
      for(const table of ['creative_material_blobs','creative_material_uploads'])if(Number(db.prepare('SELECT COUNT(*) n FROM '+table).get().n)>0)throw new Error('创意素材迁移发现未核对历史二进制记录，请先核对备份');
      db.exec('PRAGMA user_version = 24');
    }
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_creative_material_blob ON creative_materials(blob_id) WHERE blob_id IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS creative_blob_no_update BEFORE UPDATE ON creative_material_blobs BEGIN SELECT RAISE(ABORT,'immutable creative blob'); END;
      CREATE TRIGGER IF NOT EXISTS creative_blob_no_delete BEFORE DELETE ON creative_material_blobs BEGIN SELECT RAISE(ABORT,'immutable creative blob'); END;
      CREATE TRIGGER IF NOT EXISTS creative_blob_no_replace BEFORE INSERT ON creative_material_blobs WHEN EXISTS(SELECT 1 FROM creative_material_blobs WHERE id=NEW.id OR storage_key=NEW.storage_key) BEGIN SELECT RAISE(ABORT,'immutable creative blob'); END;
      CREATE TRIGGER IF NOT EXISTS creative_upload_no_delete BEFORE DELETE ON creative_material_uploads BEGIN SELECT RAISE(ABORT,'immutable creative upload'); END;
      CREATE TRIGGER IF NOT EXISTS creative_upload_no_replace BEFORE INSERT ON creative_material_uploads WHEN EXISTS(SELECT 1 FROM creative_material_uploads WHERE upload_id=NEW.upload_id OR (actor_id=NEW.actor_id AND request_digest=NEW.request_digest)) BEGIN SELECT RAISE(ABORT,'immutable creative upload'); END;
      CREATE TRIGGER IF NOT EXISTS creative_upload_immutable BEFORE UPDATE ON creative_material_uploads WHEN NEW.upload_id IS NOT OLD.upload_id OR NEW.actor_id IS NOT OLD.actor_id OR NEW.actor_org_id IS NOT OLD.actor_org_id OR NEW.owner_org_id IS NOT OLD.owner_org_id OR NEW.request_digest IS NOT OLD.request_digest OR NEW.intent_hash IS NOT OLD.intent_hash OR NEW.intent_json IS NOT OLD.intent_json OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.created_ms IS NOT OLD.created_ms OR NEW.expires_ms IS NOT OLD.expires_ms OR (OLD.status IN ('completed','failed','expired') AND NEW.status<>OLD.status) OR (OLD.status='pending' AND NEW.status NOT IN ('pending','writing','expired')) OR (OLD.status='writing' AND NEW.status NOT IN ('writing','completed','failed','expired')) BEGIN SELECT RAISE(ABORT,'immutable creative upload'); END;
      CREATE TRIGGER IF NOT EXISTS creative_material_insert_scope BEFORE INSERT ON creative_materials WHEN NEW.blob_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM creative_material_blobs WHERE id=NEW.blob_id AND owner_org_id IS NEW.org_id) BEGIN SELECT RAISE(ABORT,'invalid creative asset scope'); END;
      CREATE TRIGGER IF NOT EXISTS creative_material_managed_immutable BEFORE UPDATE ON creative_materials WHEN NEW.blob_id IS NOT OLD.blob_id OR (OLD.blob_id IS NOT NULL AND (NEW.org_id IS NOT OLD.org_id OR NEW.type IS NOT OLD.type OR NEW.url IS NOT OLD.url OR NEW.cover IS NOT OLD.cover)) BEGIN SELECT RAISE(ABORT,'immutable creative asset binding'); END;
      CREATE TRIGGER IF NOT EXISTS creative_material_no_delete BEFORE DELETE ON creative_materials WHEN OLD.blob_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'archive managed asset'); END;
    `);
    if(version<25){
      for(const table of ['academic_sessions','academic_roster','academic_leaves','academic_session_events','academic_lesson_ledger','academic_requests']){
        if(Number(db.prepare('SELECT COUNT(*) n FROM '+table).get().n)>0)throw new Error('教务迁移发现未核对的历史记录');
      }
      // Never infer dated classes, confirmed attendance or lesson credits from legacy schedule/meetings.
      db.exec('PRAGMA user_version = 25');
    }
    if(version<26){
      for(const t of ['student_media_policies','student_media_reviews'])if(Number(db.prepare('SELECT COUNT(*) n FROM '+t).get().n)>0)throw new Error('学生媒体审核迁移发现未核实记录');
      const channels=new Set(db.prepare('PRAGMA table_info(ai_media_jobs)').all().map(x=>x.name));
      if(!channels.has('student_review_required'))db.exec('ALTER TABLE ai_media_jobs ADD COLUMN student_review_required INTEGER NOT NULL DEFAULT 0 CHECK(student_review_required IN(0,1))');
      db.exec(`UPDATE ai_media_jobs SET student_review_required=1 WHERE NOT EXISTS(SELECT 1 FROM users u WHERE u.id=ai_media_jobs.user_id AND u.org_id=ai_media_jobs.org_id AND u.role IN('teacher','org_admin'))`);
      db.exec('PRAGMA user_version = 26');
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS student_media_account_retire AFTER UPDATE OF status,role,org_id,account_expires_at,token_version ON users
 WHEN NEW.status IS NOT OLD.status OR NEW.role IS NOT OLD.role OR NEW.org_id IS NOT OLD.org_id OR NEW.account_expires_at IS NOT OLD.account_expires_at OR NEW.token_version IS NOT OLD.token_version
 BEGIN UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
 WHERE student_id=OLD.id AND status IN('pending','approved','generating'); END;
`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS student_media_legacy_video_retire_role AFTER UPDATE OF role,org_id ON users
     WHEN OLD.role='student' OR NEW.role='student' OR NEW.org_id IS NOT OLD.org_id
     BEGIN UPDATE ai_media_jobs SET student_review_required=1 WHERE user_id=OLD.id; END;
     CREATE TRIGGER IF NOT EXISTS student_media_legacy_video_no_restore BEFORE UPDATE OF student_review_required ON ai_media_jobs
     WHEN OLD.student_review_required=1 AND NEW.student_review_required<>1 BEGIN SELECT RAISE(ABORT,'student media delivery retained'); END;`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS student_media_model_policy_retire AFTER UPDATE OF provider,base_url,upstream_model,enabled,price_per_call,name,modality ON ai_models
     WHEN NEW.provider IS NOT OLD.provider OR NEW.base_url IS NOT OLD.base_url OR NEW.upstream_model IS NOT OLD.upstream_model OR NEW.enabled IS NOT OLD.enabled OR NEW.price_per_call IS NOT OLD.price_per_call OR NEW.name IS NOT OLD.name OR NEW.modality IS NOT OLD.modality
     BEGIN UPDATE student_media_policies SET enabled=0,binding_version=NULL,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
     WHERE (kind='image' AND (OLD.name='kaka-image' OR NEW.name='kaka-image')) OR (kind='audio' AND (OLD.name='kaka-voice' OR NEW.name='kaka-voice')); END;
     CREATE TRIGGER IF NOT EXISTS student_media_provider_policy_retire AFTER UPDATE OF base_url,api_key_enc,enabled ON ai_providers
     WHEN NEW.base_url IS NOT OLD.base_url OR NEW.api_key_enc IS NOT OLD.api_key_enc OR NEW.enabled IS NOT OLD.enabled
     BEGIN UPDATE student_media_policies SET enabled=0,binding_version=NULL,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
     WHERE kind IN (SELECT CASE name WHEN 'kaka-image' THEN 'image' WHEN 'kaka-voice' THEN 'audio' END FROM ai_models WHERE provider=OLD.provider AND name IN ('kaka-image','kaka-voice')); END;
     CREATE TRIGGER IF NOT EXISTS student_media_model_policy_delete AFTER DELETE ON ai_models
     BEGIN UPDATE student_media_policies SET enabled=0,binding_version=NULL,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000 WHERE (kind='image' AND OLD.name='kaka-image') OR (kind='audio' AND OLD.name='kaka-voice'); END;`);
    if(version<27){
      for(const table of ['student_privacy_requests','privacy_request_actions','privacy_work_cleanups']){
        if(Number(db.prepare('SELECT COUNT(*) n FROM '+table).get().n)>0)throw new Error('隐私请求迁移发现未核对的历史记录');
      }
      const cols=new Set(db.prepare('PRAGMA table_info(works)').all().map(c=>c.name));
      if(!cols.has('privacy_draft_proof'))db.exec('ALTER TABLE works ADD COLUMN privacy_draft_proof INTEGER NOT NULL DEFAULT 0 CHECK(privacy_draft_proof IN(0,1))');
      // Legacy rows cannot prove they were never published or classroom-linked.
      db.exec('PRAGMA user_version = 27');
    }
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS privacy_draft_proof_no_restore BEFORE UPDATE OF privacy_draft_proof ON works WHEN OLD.privacy_draft_proof=0 AND NEW.privacy_draft_proof<>0
       BEGIN SELECT RAISE(ABORT,'private draft history cannot be restored'); END;
      CREATE TRIGGER IF NOT EXISTS privacy_draft_proof_retire AFTER UPDATE OF status,org_id,user_id,class_id,meeting_id,published_revision_id,published_at ON works
      WHEN OLD.privacy_draft_proof=1 AND (NEW.status IS NOT 'draft' OR NEW.org_id IS NOT OLD.org_id OR NEW.user_id IS NOT OLD.user_id OR NEW.class_id IS NOT NULL OR NEW.meeting_id IS NOT NULL OR NEW.published_revision_id IS NOT NULL OR NEW.published_at IS NOT NULL)
       BEGIN UPDATE works SET privacy_draft_proof=0 WHERE id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS privacy_draft_proof_insert BEFORE INSERT ON works
      WHEN NEW.privacy_draft_proof=1 AND (NEW.status IS NOT 'draft' OR NEW.class_id IS NOT NULL OR NEW.meeting_id IS NOT NULL OR NEW.published_revision_id IS NOT NULL OR NEW.published_at IS NOT NULL)
       BEGIN SELECT RAISE(ABORT,'invalid private draft proof'); END;
    `);
    // The first historical evidence association permanently retires proof,
    // even if a later authorized moderation action removes that association.
    for(const table of ['lesson_examples','hackathon_submissions','assignment_submissions','public_work_shares']){
      db.exec(`CREATE TRIGGER IF NOT EXISTS privacy_reference_${table}_insert AFTER INSERT ON ${table}
       BEGIN UPDATE works SET privacy_draft_proof=0 WHERE id=NEW.work_id AND privacy_draft_proof=1; END;
       CREATE TRIGGER IF NOT EXISTS privacy_reference_${table}_update AFTER UPDATE OF work_id ON ${table}
       WHEN NEW.work_id IS NOT OLD.work_id BEGIN UPDATE works SET privacy_draft_proof=0 WHERE id=NEW.work_id AND privacy_draft_proof=1; END;`);
    }
    if(version<28){
      if(Number(db.prepare('SELECT COUNT(*) n FROM reference_media_requests').get().n)>0)throw new Error('参考媒体迁移发现未经核对的历史请求');
      db.exec('PRAGMA user_version = 28');
    }
    if(version<29){
      if(Number(db.prepare('SELECT COUNT(*) n FROM operations_maintenance_state').get().n)>0)throw new Error('运维维护迁移发现未核对的历史状态');
      db.exec('PRAGMA user_version = 29');
    }
    if(version<30){
      for(const table of ['knowledge_doc_sources','knowledge_embedding_indexes','knowledge_embeddings','knowledge_embedding_requests'])if(Number(db.prepare('SELECT COUNT(*) n FROM '+table).get().n)>0)throw new Error('知识导入迁移发现未核对历史记录');
      db.exec('PRAGMA user_version = 30');
    }
    if(version<31){
      for(const t of ['guardian_academic_permissions','guardian_academic_events'])if(Number(db.prepare('SELECT COUNT(*) n FROM '+t).get().n)>0)throw new Error('家长教务扩展迁移发现未核实记录');
      db.exec('PRAGMA user_version = 31');
    }
    retireGuardianLegacy(db,version);
    if (version < 33) {
      for (const [table, name, type] of [
        ['ai_providers','label','TEXT'], ['ai_providers','protocol','TEXT'],
        ['ai_models','options_json',"TEXT NOT NULL DEFAULT '{}'"],
      ]) {
        const columns = db.prepare('PRAGMA table_info('+table+')').all();
        if (!columns.some(c => c.name === name)) db.exec('ALTER TABLE '+table+' ADD COLUMN '+name+' '+type);
      }
      db.exec(`CREATE TRIGGER IF NOT EXISTS student_media_options_policy_retire AFTER UPDATE OF options_json ON ai_models
        WHEN NEW.options_json IS NOT OLD.options_json
        BEGIN UPDATE student_media_policies SET enabled=0,binding_version=NULL,updated_ms=CAST(strftime('%s','now') AS INTEGER)*1000
        WHERE (kind='image' AND NEW.name='kaka-image') OR (kind='audio' AND NEW.name='kaka-voice'); END;`);
      db.exec('PRAGMA user_version = 33');
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const rows = (db, sql, params = []) => db.prepare(sql).all(...params);
export const row = (db, sql, params = []) => db.prepare(sql).get(...params);
export const run = (db, sql, params = []) => db.prepare(sql).run(...params);

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function now() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

export function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function insertRow(db, table, data) {
  const keys = Object.keys(data);
  const sql = `INSERT INTO ${table} (${keys.map(k => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
  const res = db.prepare(sql).run(...keys.map(k => normalize(data[k])));
  return Number(res.lastInsertRowid);
}

export function updateRow(db, table, id, data) {
  const keys = Object.keys(data);
  if (!keys.length) return 0;
  const sql = `UPDATE ${table} SET ${keys.map(k => `"${k}" = ?`).join(', ')} WHERE id = ?`;
  const res = db.prepare(sql).run(...keys.map(k => normalize(data[k])), id);
  return Number(res.changes);
}

function normalize(v) {
  if (v === undefined) return null;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

export function placeholders(arr) {
  return arr.map(() => '?').join(',');
}

export function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** 计算并写入积分变动（同一事务内调用），返回最新余额。points 为负数表示扣减。 */
export function addPoints(db, orgId, { userId = null, kind, points, note = '', refType = null, refId = null }) {
  const org = row(db, 'SELECT balance_points FROM orgs WHERE id = ?', [orgId]);
  if (!org) throw new Error('机构不存在');
  const balance = Number(org.balance_points || 0) + Number(points);
  if (balance < 0) {
    const err = new Error('机构积分余额不足');
    err.statusCode = 402;
    err.code = 'insufficient_points';
    throw err;
  }
  run(db, 'UPDATE orgs SET balance_points = ? WHERE id = ?', [balance, orgId]);
  run(db, 'INSERT INTO point_ledger (org_id, user_id, kind, points, balance_after, note, ref_type, ref_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [orgId, userId, kind, points, balance, note, refType, refId, now()]);
  return balance;
}
