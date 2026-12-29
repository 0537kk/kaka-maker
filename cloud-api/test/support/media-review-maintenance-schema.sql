-- Exact media-review table/index/immutability DDL from independent 6b branch for pre-merge fixtures; current integrated schema takes precedence.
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
