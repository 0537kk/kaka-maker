// 学生云端作品：快照、发布、撤回、作品社区、预览数据
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { rows, row, run, tx, now, insertRow, updateRow } from '../db.js';
import { guard } from '../auth.js';
import { HttpError } from '../crud.js';
import { assertPermission, auditAction } from '../permissions.js';
import {registerPortableWorkPath} from '../work-snapshot-paths.js';
import {draftHistoryReason} from '../privacy-storage.js';

const MAX_FILES = 80;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const COMMENT_KINDS = ['web', 'game', 'python', 'cpp', 'arduino', 'microbit', 'image', 'video', 'audio', 'doc'];

function safeRel(rel) {
  const raw = String(rel || '').replace(/\\/g, '/').trim();
  if (!raw || raw.length > 240 || raw.includes('\0')) throw new HttpError(400, '非法文件路径', 'invalid_path');
  const norm = path.posix.normalize(raw);
  if (norm.startsWith('/') || norm === '..' || norm.startsWith('../') || norm.includes('/../')) throw new HttpError(400, '非法文件路径', 'invalid_path');
  return norm;
}


/** Read an exact stored revision; submissions require every original byte/hash to be intact. */
export function readRevisionFiles(cloudDir,rev,{requireIntact=false,strictPortable=false}={}){
  const unavailable=()=>{throw new HttpError(409,'提交的原始快照不可用','snapshot_unavailable');};
  const dir=path.resolve(cloudDir,String(rev.storage_dir||''));
  const expected=path.resolve(cloudDir,'works',String(rev.work_id),`r${rev.number}`);
  if(dir!==expected){if(requireIntact)unavailable();throw new HttpError(404,'快照不存在','not_found');}
  let manifest;
  try{manifest=JSON.parse(rev.manifest_json||'[]');}catch(e){if(requireIntact)unavailable();throw e;}
  if(requireIntact&&(!Array.isArray(manifest)||!manifest.length||manifest.length>MAX_FILES))unavailable();
  let total=0;
  const seen=new Set(),portableSeen=new Map();
  const files=manifest.map(m=>{
    let rel;
    try{rel=strictPortable?registerPortableWorkPath(portableSeen,m.path):safeRel(m.path);}catch(e){if(requireIntact)unavailable();throw e;}
    const abs=path.join(dir,...rel.split('/'));
    let buf=Buffer.alloc(0);
    try{
      if(requireIntact){
        const root=fs.realpathSync(cloudDir), real=fs.realpathSync(abs);
        const st=fs.statSync(real);
        if(real!==path.join(root,'works',String(rev.work_id),`r${rev.number}`,...rel.split('/'))||!st.isFile()||st.size>MAX_FILE_BYTES||st.size!==m.size||(strictPortable&&st.nlink!==1))unavailable();
      }
      if(strictPortable){const fd=fs.openSync(abs,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size!==m.size||st.size>MAX_FILE_BYTES)unavailable();buf=fs.readFileSync(fd);}finally{fs.closeSync(fd);}}else buf=fs.readFileSync(abs);
    }catch(e){if(requireIntact)unavailable();}
    total+=buf.length;
    if(requireIntact&&(seen.has(rel)||buf.length>MAX_FILE_BYTES||total>MAX_TOTAL_BYTES||m.size!==buf.length||m.sha256!==crypto.createHash('sha256').update(buf).digest('hex')))unavailable();
    seen.add(rel);
    return {path:m.path,size:buf.length,sha256:m.sha256,encoding:'base64',content:buf.toString('base64')};
  });
  if(requireIntact&&Number(rev.size_bytes)!==total)unavailable();
  return {revision:{id:rev.id,number:rev.number,work_id:rev.work_id,note:rev.note,size_bytes:rev.size_bytes,created_at:rev.created_at},files};
}

export default async function worksRoutes(app, { db, cloudDir }) {
  const orgAny = guard(db, ['org_admin', 'teacher', 'student'], 'work.read');
  const orgWrite = guard(db, ['org_admin', 'teacher', 'student'], 'work.manage');
  const orgOf = (req) => { if (!req.user.org_id) throw new HttpError(403, '账号未归属机构', 'no_org'); return Number(req.user.org_id); };
  const isStaff = (req) => ['org_admin', 'teacher'].includes(req.user.role);
  const isOwner = (req,w) => Number(w.user_id) === Number(req.user.id);
  const teachingSql = `EXISTS (SELECT 1 FROM classes cl JOIN class_members cm ON cm.class_id=cl.id WHERE cl.id=w.class_id AND cl.org_id=w.org_id AND cl.teacher_id=? AND cm.user_id=w.user_id)`;
  const isTeachingWork = (req,w) => req.user.role === 'teacher' && Boolean(row(db,
    'SELECT 1 AS ok FROM classes cl JOIN class_members cm ON cm.class_id=cl.id WHERE cl.id=? AND cl.org_id=? AND cl.teacher_id=? AND cm.user_id=?',[w.class_id,w.org_id,req.user.id,w.user_id]));
  const handoffClass = req => req.auth?.scope === 'meeting' ? row(db,'SELECT class_id FROM meetings WHERE id=? AND org_id=?',[req.auth.meeting_id,orgOf(req)])?.class_id : null;
  const assertHandoffWork = (req,w) => {
    if (req.auth?.scope === 'meeting' && (!isOwner(req,w) || w.meeting_id !== req.auth.meeting_id || w.class_id !== handoffClass(req))) throw new HttpError(403,'课堂令牌仅允许访问本课堂的本人作品','forbidden');
  };
  const classFor = (req, value) => {
    const forced = handoffClass(req);
    if (req.auth?.scope === 'meeting') {
      if (!forced || (value !== undefined && Number(value) !== Number(forced))) throw new HttpError(403,'课堂令牌只能关联本课堂班级','forbidden');
      value=forced;
    }
    if (value === undefined || value === null || value === '') return null;
    if (!Number.isSafeInteger(Number(value)) || Number(value)<1) throw new HttpError(400,'班级编号不合法','invalid_class');
    const cls = row(db,"SELECT * FROM classes WHERE id=? AND org_id=? AND status='active'",[Number(value),orgOf(req)]);
    if (!cls || (req.user.role === 'teacher' && Number(cls.teacher_id) !== Number(req.user.id))
        || (req.user.role === 'student' && !row(db,'SELECT 1 AS ok FROM class_members WHERE class_id=? AND user_id=?',[cls?.id,req.user.id])))
      throw new HttpError(400,'班级不存在或不属于本人','invalid_class');
    return cls.id;
  };

  // Only a student with recorded attendance and a current active class membership
  // can create or sync an explicitly classroom-linked work. Ended meetings keep
  // historical attendance, so previously joined students can still upload their work.
  const meetingFor = (req, value, suppliedClass) => {
    if (req.auth?.scope === 'meeting') {
      if (value !== undefined && value !== req.auth.meeting_id) throw new HttpError(403,'课堂令牌只能关联本课堂','forbidden');
      value = req.auth.meeting_id;
    }
    if (value === undefined || value === null) return null;
    if (!Number.isSafeInteger(value) || value < 1) throw new HttpError(400,'课堂编号不合法','invalid_meeting');
    if (req.user.role !== 'student') throw new HttpError(403,'仅已签到学员可关联课堂作品','forbidden');
    const m = row(db,`SELECT m.id,m.class_id,m.state,c.status AS class_status
      FROM meetings m LEFT JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id
      WHERE m.id=? AND m.org_id=?`, [value,orgOf(req)]);
    if (!m) throw new HttpError(404,'课堂不存在','not_found');
    if (suppliedClass !== undefined && suppliedClass !== m.class_id) throw new HttpError(403,'班级与实际课堂不一致','forbidden');
    const member = row(db,`SELECT 1 AS ok FROM meeting_members mm
      JOIN class_members cm ON cm.class_id=? AND cm.user_id=mm.user_id
      JOIN users u ON u.id=mm.user_id AND u.org_id=? AND u.role='student' AND u.status='active'
      WHERE mm.meeting_id=? AND mm.user_id=?`,[m.class_id,orgOf(req),m.id,req.user.id]);
    if (req.auth?.scope === 'meeting' && m.state !== 'live') throw new HttpError(401,'课堂交接会话已结束，请正常登录','session_revoked');
    if (!member || m.class_status !== 'active' || !['live','ended'].includes(m.state)) throw new HttpError(403,'未签到或已不属于有效班级，不能同步课堂作品','forbidden');
    return m;
  };
  const associationConflict = () => { throw new HttpError(409,'已有作品不能更改课堂或班级关联，请使用新的项目','work_meeting_conflict'); };
  const assertAssociationUpdate = (w,b) => {
    if (b.meeting_id !== undefined && b.meeting_id !== w.meeting_id) associationConflict();
    if (w.meeting_id !== null && b.class_id !== undefined && b.class_id !== w.class_id) associationConflict();
  };
  const assertClassroomSync = (req,w) => {
    if (w.meeting_id !== null) meetingFor(req,w.meeting_id,w.class_id);
  };

  const workDto = (w, extra = {}) => {
    if (!w) return null;
    const rev = w.current_revision_id ? row(db, 'SELECT id, number, size_bytes, manifest_json, note, created_at FROM work_revisions WHERE id = ? AND work_id=?', [w.current_revision_id,w.id]) : null;
    const pub = w.published_revision_id ? row(db, 'SELECT id, number, size_bytes, created_at FROM work_revisions WHERE id = ? AND work_id=?', [w.published_revision_id,w.id]) : null;
    return {
      ...w,
      current_revision: rev ? { id: rev.id, number: rev.number, size_bytes: rev.size_bytes, note: rev.note, created_at: rev.created_at, file_count: JSON.parse(rev.manifest_json || '[]').length } : null,
      published_revision: pub || null,
      ...extra,
    };
  };

  const loadWork = (req, id) => {
    const orgId = orgOf(req);
    const w = row(db, 'SELECT * FROM works WHERE id = ?', [id]);
    if (!w || Number(w.org_id) !== orgId) throw new HttpError(404, '作品不存在', 'not_found');
    assertHandoffWork(req,w);
    return w;
  };
  const assertOwner = (req, w) => {
    assertPermission(req.user,'work.manage');
    if (!isOwner(req,w)) throw new HttpError(403, '只能操作自己的作品', 'forbidden');
  };
  const canReadFiles = (req, w) => isOwner(req,w) || isTeachingWork(req,w);
  const canReadMetadata = (req,w) => canReadFiles(req,w) || req.user.role === 'org_admin';
  const moderationDto = w => {
    const {id,org_id,user_id,class_id,meeting_id,title,kind,status,views,created_at,updated_at,published_at,takedown_reason,user_name,class_name,revision_count} = w;
    return {id,org_id,user_id,class_id,meeting_id,title,kind,status,views,created_at,updated_at,published_at,takedown_reason,user_name,class_name,revision_count,can_edit:false};
  };

  // ======================= 我的云端作品 =======================
  app.get('/api/org/cloud/works', { preHandler: orgAny }, async (req) => {
    const orgId = orgOf(req); const q = req.query || {};
    const scope = q.scope || (isStaff(req) ? 'org' : 'mine');
    const where = ['w.org_id = ?']; const params = [orgId];
    if (scope !== 'org' || !isStaff(req) || req.auth?.scope === 'meeting') { where.push('w.user_id = ?'); params.push(req.user.id); }
    else if (req.user.role === 'teacher') { where.push(`(w.user_id=? OR ${teachingSql})`); params.push(req.user.id,req.user.id); }
    if (req.auth?.scope === 'meeting') { where.push('w.meeting_id=? AND w.class_id=?'); params.push(req.auth.meeting_id,handoffClass(req)); }
    if (q.meeting_id !== undefined) {
      if (typeof q.meeting_id !== 'string' || !/^[1-9][0-9]*$/.test(q.meeting_id) || !Number.isSafeInteger(Number(q.meeting_id))) throw new HttpError(400,'课堂编号不合法','invalid_meeting');
      const id = Number(q.meeting_id);
      if (req.auth?.scope === 'meeting' && id !== req.auth.meeting_id) throw new HttpError(403,'课堂令牌仅允许访问本课堂的本人作品','forbidden');
      where.push('w.meeting_id=?'); params.push(id);
    }
    if (q.status && q.status !== 'all') { where.push('w.status = ?'); params.push(q.status); }
    if (q.kind && q.kind !== 'all') { where.push('w.kind = ?'); params.push(q.kind); }
    if (q.project_id) { where.push('w.project_id = ?'); params.push(q.project_id); }
    if (q.q) { where.push('w.title LIKE ?'); params.push(`%${q.q}%`); }
    const list = rows(db, `SELECT w.*, u.name AS user_name, c.name AS class_name, (SELECT COUNT(*) FROM work_revisions r WHERE r.work_id = w.id) AS revision_count
      FROM works w LEFT JOIN users u ON u.id = w.user_id AND u.org_id=w.org_id LEFT JOIN classes c ON c.id = w.class_id AND c.org_id=w.org_id WHERE ${where.join(' AND ')} ORDER BY COALESCE(w.updated_at, w.created_at) DESC, w.id DESC LIMIT 200`, params);
    return { data: list.map(w => canReadFiles(req,w) ? {...workDto(w),can_edit:isOwner(req,w)} : moderationDto(w)) };
  });

  app.post('/api/org/cloud/works', { preHandler: orgWrite }, async (req, reply) => {
    const orgId = orgOf(req); const b = req.body || {};
    const projectId = String(b.project_id || 'default').trim().slice(0, 120) || 'default';
    const kind = COMMENT_KINDS.includes(b.kind) ? b.kind : 'web';
    const title = String(b.title || '').trim().slice(0, 120) || '未命名作品';
    // The ownership lookup, attendance validation and write are one transaction.
    // This also prevents duplicate rows from concurrent attempts with the same project ID.
    const result = tx(db, () => {
      const meeting = meetingFor(req,b.meeting_id,b.class_id);
      const meetingId = meeting?.id ?? null;
      const candidates = rows(db, 'SELECT * FROM works WHERE org_id=? AND user_id=? AND project_id=? LIMIT 2', [orgId,req.user.id,projectId]);
      if (candidates.length > 1) associationConflict(); // Do not guess which legacy duplicate is authoritative.
      const existing = candidates[0];
      if (existing) {
        if (existing.meeting_id !== meetingId) associationConflict();
        assertHandoffWork(req,existing);
        assertAssociationUpdate(existing,b);
        assertClassroomSync(req,existing);
        if (existing.status === 'taken_down') throw new HttpError(409, '该作品已被平台下架，暂不能同步', 'work_taken_down');
        const data = { title, kind:existing.status==='published'?existing.kind:kind, updated_at: now() };
        if (b.description !== undefined) data.description = String(b.description).slice(0, 2000);
        if (b.cover !== undefined) data.cover = String(b.cover || '');
        if (meetingId === null && b.class_id !== undefined) data.class_id = classFor(req,b.class_id);
        updateRow(db, 'works', existing.id, data);
        return workDto(row(db,'SELECT * FROM works WHERE id=?',[existing.id]),{created:false});
      }
      // 没有明确关联时创建个人作品，而不是猜测机构的第一班。
      const classId = meeting ? meeting.class_id : classFor(req,b.class_id);
      const id = insertRow(db, 'works', {
        org_id: orgId, user_id: req.user.id, class_id: classId, meeting_id: meetingId, project_id: projectId, title, kind,
        description: String(b.description || '').slice(0, 2000), cover: String(b.cover || ''), status: 'draft',
        current_revision_id: null, published_revision_id: null, privacy_draft_proof:classId===null&&meetingId===null?1:0, views: 0, created_at: now(), updated_at: now(),
      });
      if (meeting) auditAction(db,req,{action:'work.classroom.create',target_type:'work',target_id:id,org_id:orgId,detail:{meeting_id:meeting.id,class_id:classId}});
      return workDto(row(db,'SELECT * FROM works WHERE id=?',[id]),{created:true});
    });
    return reply.code(result.created ? 201 : 200).send({data:result});
  });

  app.get('/api/org/cloud/works/:id', { preHandler: orgAny }, async (req) => {
    const w = loadWork(req, req.params.id);
    if (!canReadMetadata(req,w)) throw new HttpError(403, '无权查看该作品，请通过作品社区查看公开作品', 'forbidden');
    if (!canReadFiles(req,w)) return {data:moderationDto(w)};
    const revisions = rows(db, 'SELECT id, work_id, number, size_bytes, note, created_at FROM work_revisions WHERE work_id = ? ORDER BY number DESC', [w.id]);
    return { data: { ...workDto(w), revisions, can_edit: isOwner(req,w) } };
  });

  app.put('/api/org/cloud/works/:id', { preHandler: orgWrite }, async (req) => {
    return tx(db, () => {
      const w = loadWork(req, req.params.id); assertOwner(req, w);
      if (w.status === 'taken_down') throw new HttpError(409, '作品已被下架，暂不能修改', 'work_taken_down');
      const b = req.body || {}; const data = {};
      assertAssociationUpdate(w,b);
      assertClassroomSync(req,w);
      if (b.title !== undefined) { data.title = String(b.title).trim().slice(0, 120) || w.title; }
      if (b.description !== undefined) data.description = String(b.description).slice(0, 2000);
      if (b.cover !== undefined) data.cover = String(b.cover || '');
      if (b.kind !== undefined && COMMENT_KINDS.includes(b.kind)) data.kind = b.kind;
      if (w.meeting_id === null && b.class_id !== undefined) {
        data.class_id = classFor(req,b.class_id);
      }
      data.updated_at = now();
      updateRow(db, 'works', w.id, data);
      return { data: workDto(row(db, 'SELECT * FROM works WHERE id = ?', [w.id])) };
    });
  });

  app.delete('/api/org/cloud/works/:id', { preHandler: orgWrite }, async (req) => {
    const w = loadWork(req, req.params.id); assertOwner(req, w);
    if(req.user.role==='student')throw new HttpError(409,'请在隐私处理页面明确申请清理本人云端草稿；本机项目不受影响','privacy_request_required');
    if (w.status !== 'draft' || w.published_revision_id) throw new HttpError(409, '已发布或下架的作品不能删除，请先撤回发布', 'invalid_state');
    const revs = tx(db,()=>{
      if(row(db,'SELECT id FROM assignment_submissions WHERE work_id=? LIMIT 1',[w.id]))throw new HttpError(409,'该作品已有作业提交记录，不能删除','work_submitted');
      if(draftHistoryReason(db,w,{proof:false}))throw new HttpError(409,'作品已有教学或公开历史记录，不能删除','work_history_retained');
      const revs = rows(db, 'SELECT * FROM work_revisions WHERE work_id = ?', [w.id]);
      run(db, 'DELETE FROM work_revisions WHERE work_id = ?', [w.id]);
      run(db, 'DELETE FROM cloud_kv WHERE work_id = ?', [w.id]);
      run(db, 'DELETE FROM works WHERE id = ?', [w.id]);
      return revs;
    });
    for (const r of revs) { try { fs.rmSync(path.join(cloudDir, r.storage_dir), { recursive: true, force: true }); } catch {} }
    return { ok: true };
  });

  // ======================= 作品快照（revision）===============
  app.post('/api/org/cloud/works/:id/revisions', { preHandler: orgWrite,bodyLimit:34*1024*1024 }, async (req, reply) => {
    const w = loadWork(req, req.params.id); assertOwner(req, w);
    if (w.status === 'taken_down') throw new HttpError(409, '作品已被下架，暂不能同步', 'work_taken_down');
    assertAssociationUpdate(w,req.body || {});
    assertClassroomSync(req,w);
    const files = Array.isArray(req.body?.files) ? req.body.files : null;
    if (!files || !files.length) throw new HttpError(400, '快照至少包含一个文件', 'empty_files');
    if (files.length > MAX_FILES) throw new HttpError(400, `单次快照最多 ${MAX_FILES} 个文件`, 'too_many_files');
    const bufs = []; const seen = new Map(); let total = 0;
    for (const f of files) {
      if(!f||typeof f.content!=='string')throw new HttpError(400,'作品文件内容格式不合法','invalid_files');
      const rel = registerPortableWorkPath(seen,f.path);
      let buf;
      if (f.encoding === 'base64' || f.encoding === 'binary') {
        if(f.content.length>Math.ceil(MAX_FILE_BYTES/3)*4)throw new HttpError(413,'快照单文件过大','file_too_large');
        buf=Buffer.from(f.content,'base64');if(buf.toString('base64')!==f.content)throw new HttpError(400,'作品文件Base64格式不合法','invalid_files');
      }else if(f.encoding===undefined||f.encoding==='utf8') buf=Buffer.from(f.content,'utf8');
      else throw new HttpError(400,'作品文件编码不支持','invalid_files');
      if((f.size!==undefined&&f.size!==buf.length)||(f.sha256!==undefined&&f.sha256!==crypto.createHash('sha256').update(buf).digest('hex')))throw new HttpError(400,'作品文件大小或摘要不匹配','snapshot_integrity_failed');
      if (buf.length > MAX_FILE_BYTES) throw new HttpError(413, `文件过大（单文件最多 8MB）：${rel}`, 'file_too_large');
      total += buf.length;
      if (total > MAX_TOTAL_BYTES) throw new HttpError(413, '快照总大小超过 24MB', 'snapshot_too_large');
      bufs.push({ rel, buf });
    }
    let allocatedDir=null;
    let result;
    try {
      // A version pinned by an assignment must never be overwritten. Allocate both
      // revision number and exclusive storage directory under the SQLite write lock.
      result=tx(db,()=>{
        const current=loadWork(req,req.params.id);assertOwner(req,current);
        if(current.status==='taken_down')throw new HttpError(409,'作品已被下架，暂不能同步','work_taken_down');
        assertAssociationUpdate(current,req.body||{});assertClassroomSync(req,current);
        const parent=path.resolve(cloudDir,'works',String(current.id));
        fs.mkdirSync(parent,{recursive:true});
        const realRoot=fs.realpathSync(cloudDir);
        if(fs.realpathSync(parent)!==path.join(realRoot,'works',String(current.id)))throw new HttpError(409,'作品存储目录不可用','snapshot_unavailable');
        let number=Number(row(db,'SELECT COALESCE(MAX(number),0) AS n FROM work_revisions WHERE work_id=?',[current.id]).n)+1;
        // Keep crash leftovers intact; skip their identifiers rather than guessing
        // which files are safe to delete or overwrite.
        for(let attempt=0;attempt<1000;attempt++,number++){
          const candidate=path.join(parent,`r${number}`);
          try{fs.mkdirSync(candidate);allocatedDir=candidate;break;}
          catch(e){if(e.code!=='EEXIST')throw e;}
        }
        if(!allocatedDir)throw new HttpError(409,'作品版本目录暂不可用，请联系管理员','snapshot_unavailable');
        const relDir=path.posix.join('works',String(current.id),`r${number}`);
        const manifest=[];
        for(const {rel,buf} of bufs){
          const target=path.join(allocatedDir,...rel.split('/'));
          if(!target.startsWith(allocatedDir+path.sep))throw new HttpError(400,'非法文件路径','invalid_path');
          fs.mkdirSync(path.dirname(target),{recursive:true});
          fs.writeFileSync(target,buf,{flag:'wx'});
          manifest.push({path:rel,size:buf.length,sha256:crypto.createHash('sha256').update(buf).digest('hex'),encoding:'base64'});
        }
        const revId=insertRow(db,'work_revisions',{work_id:current.id,number,manifest_json:JSON.stringify(manifest),note:String(req.body?.note||'').slice(0,300),storage_dir:relDir,size_bytes:total,created_at:now()});
        run(db,'UPDATE works SET current_revision_id=?,updated_at=? WHERE id=?',[revId,now(),current.id]);
        return {data:workDto(row(db,'SELECT * FROM works WHERE id=?',[current.id])),revision:{...row(db,'SELECT * FROM work_revisions WHERE id=?',[revId]),manifest}};
      });
    }catch(e){
      // Only remove a directory exclusively allocated by this failed transaction.
      if(allocatedDir)try{fs.rmSync(allocatedDir,{recursive:true,force:true});}catch{}
      throw e;
    }
    return reply.code(201).send(result);
  });

  app.get('/api/org/cloud/works/:id/revisions', { preHandler: orgAny }, async (req) => {
    const w = loadWork(req, req.params.id);
    if (!canReadFiles(req, w)) throw new HttpError(403, '无权查看该作品', 'forbidden');
    const list = rows(db, 'SELECT id, work_id, number, size_bytes, manifest_json, note, created_at FROM work_revisions WHERE work_id = ? ORDER BY number DESC', [w.id]);
    return { data: list.map(r => ({ ...r, manifest: JSON.parse(r.manifest_json || '[]') })) };
  });

  const revisionFiles = rev => readRevisionFiles(cloudDir,rev);

  app.get('/api/org/cloud/works/:id/revisions/:rid/files', { preHandler: orgAny }, async (req) => {
    const w = loadWork(req, req.params.id);
    if (!canReadFiles(req, w)) throw new HttpError(403, '无权查看该作品', 'forbidden');
    const rev = row(db, 'SELECT * FROM work_revisions WHERE id = ? AND work_id = ?', [req.params.rid, w.id]);
    if (!rev) throw new HttpError(404, '快照不存在', 'not_found');
    return { data: revisionFiles(rev) };
  });

  // Recovery is deliberately separate from review/files: only the author, a
  // normal account session, and an exact complete immutable snapshot may clone.
  app.get('/api/org/cloud/works/:id/revisions/:rid/restore', {preHandler:orgWrite},async(req,reply)=>{
    const w=loadWork(req,req.params.id);assertOwner(req,w);
    if(req.auth?.scope==='meeting')throw new HttpError(403,'课堂临时会话不能恢复个人云端备份','meeting_scope');
    if(w.status==='taken_down')throw new HttpError(409,'下架作品暂不能复制恢复，请联系机构管理员','work_taken_down');
    const rev=row(db,'SELECT * FROM work_revisions WHERE id=? AND work_id=?',[req.params.rid,w.id]);
    if(!rev)throw new HttpError(404,'快照不存在','not_found');
    const snapshot=readRevisionFiles(cloudDir,rev,{requireIntact:true,strictPortable:true});
    let classroom=null;
    if(w.meeting_id!==null){const m=row(db,'SELECT m.id,m.title,m.class_id,m.lesson_id,c.name AS class_name FROM meetings m JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE m.id=? AND m.org_id=?',[w.meeting_id,w.org_id]);if(!m||m.class_id!==w.class_id||!Number.isSafeInteger(m.lesson_id)||m.lesson_id<1)throw new HttpError(409,'无法确认原课堂来源','snapshot_unavailable');classroom={meetingId:m.id,classId:m.class_id,lessonId:m.lesson_id,title:m.title||'课堂作品',className:m.class_name||'课堂班级'};}
    reply.header('Cache-Control','no-store, max-age=0');
    return {data:{work:{id:w.id,user_id:w.user_id,org_id:w.org_id,title:w.title,kind:w.kind,status:w.status},classroom,...snapshot}};
  });

  // ======================= 发布 / 撤回 =======================
  app.post('/api/org/cloud/works/:id/publish', { preHandler: orgWrite }, async (req) => {
    const w = loadWork(req, req.params.id); assertOwner(req, w);
    if (req.user.role === 'student' && Number(w.user_id) !== Number(req.user.id)) throw new HttpError(403, '只能发布自己的作品', 'forbidden');
    if (w.status === 'taken_down') throw new HttpError(409, '作品已被平台下架，不能自行重新发布', 'work_taken_down');
    const revId = req.body?.revision_id ? Number(req.body.revision_id) : w.current_revision_id;
    const rev = revId ? row(db, 'SELECT * FROM work_revisions WHERE id = ? AND work_id = ?', [revId, w.id]) : null;
    if (!rev) throw new HttpError(400, '请先同步作品文件后再发布', 'no_revision');
    run(db, "UPDATE works SET status = 'published', published_revision_id = ?, published_at = COALESCE(published_at, ?), updated_at = ? WHERE id = ?", [rev.id, now(), now(), w.id]);
    auditAction(db,req,{action:'work.publish',target_type:'work',target_id:w.id,org_id:w.org_id});
    return { data: workDto(row(db, 'SELECT * FROM works WHERE id = ?', [w.id])) };
  });

  app.post('/api/org/cloud/works/:id/unpublish', { preHandler: orgWrite }, async (req) => {
    const w = loadWork(req, req.params.id); assertOwner(req, w);
    if (w.status === 'taken_down') throw new HttpError(409, '作品已被平台下架', 'work_taken_down');
    run(db, "UPDATE works SET status = 'draft', published_at = NULL, published_revision_id = NULL, updated_at = ? WHERE id = ?", [now(), w.id]);
    auditAction(db,req,{action:'work.unpublish',target_type:'work',target_id:w.id,org_id:w.org_id});
    return { data: workDto(row(db, 'SELECT * FROM works WHERE id = ?', [w.id])) };
  });

  // ======================= 云端 KV（云端变量 / 进度等小状态一键上云）==========
  app.put('/api/org/cloud/works/:id/kv/:key', { preHandler: orgWrite }, async (req) => {
    const w = loadWork(req, req.params.id); assertOwner(req, w);
    const key = String(req.params.key || '').slice(0, 120);
    if (!key) throw new HttpError(400, 'key 不能为空', 'invalid_key');
    const value = JSON.stringify(req.body?.value ?? null);
    if (value.length > 256 * 1024) throw new HttpError(413, 'value 过大', 'value_too_large');
    tx(db,()=>{
      assertClassroomSync(req,w);
      run(db, `INSERT INTO cloud_kv (work_id, key, value_json, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(work_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`, [w.id, key, value, now()]);
    });
    return { data: { work_id: w.id, key, value: JSON.parse(value), updated_at: now() } };
  });
  app.get('/api/org/cloud/works/:id/kv', { preHandler: orgAny }, async (req) => {
    const w = loadWork(req, req.params.id);
    if (!isOwner(req,w)) throw new HttpError(403, '仅作品本人可以访问私有状态', 'forbidden');
    const list = rows(db, 'SELECT key, value_json, updated_at FROM cloud_kv WHERE work_id = ? ORDER BY key', [w.id]);
    return { data: list.map(k => ({ key: k.key, value: JSON.parse(k.value_json), updated_at: k.updated_at })) };
  });
  app.get('/api/org/cloud/works/:id/kv/:key', { preHandler: orgAny }, async (req) => {
    const w = loadWork(req, req.params.id);
    if (!isOwner(req,w)) throw new HttpError(403, '仅作品本人可以访问私有状态', 'forbidden');
    const k = row(db, 'SELECT * FROM cloud_kv WHERE work_id = ? AND key = ?', [w.id, String(req.params.key).slice(0, 120)]);
    return { data: k ? { key: k.key, value: JSON.parse(k.value_json), updated_at: k.updated_at } : null };
  });

  // ======================= 作品社区（仅已发布；默认本机构，可切全部） ==========
  app.get('/api/org/works/community', { preHandler: orgAny }, async (req) => {
    const orgId = orgOf(req); const q = req.query || {};
    const scope = q.scope === 'all' ? 'all' : 'school';
    const where = ["w.status = 'published'"]; const params = [];
    if (scope === 'school') { where.push('w.org_id = ?'); params.push(orgId); }
    const kind = q.kind && q.kind !== 'all' ? q.kind : (q.type && q.type !== 'all' ? q.type : null);
    if (kind) { where.push('w.kind = ?'); params.push(kind); }
    if (q.q) { where.push('(w.title LIKE ? OR u.name LIKE ? OR w.description LIKE ?)'); params.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
    if (q.class_id && q.class_id !== 'all') { where.push('w.class_id = ?'); params.push(Number(q.class_id)); }
    const sort = q.sort === 'hot' ? 'w.views DESC, w.published_at DESC, w.id DESC' : 'w.published_at DESC, w.id DESC';
    const page = Math.max(1, Number(q.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(q.page_size) || 24));
    const base = `FROM works w LEFT JOIN users u ON u.id = w.user_id AND u.org_id=w.org_id LEFT JOIN classes c ON c.id = w.class_id AND c.org_id=w.org_id LEFT JOIN orgs o ON o.id = w.org_id WHERE ${where.join(' AND ')}`;
    const total = Number(row(db, `SELECT COUNT(*) AS n ${base}`, params).n);
    const list = rows(db, `SELECT w.id, w.title, w.kind, w.description, w.cover, w.status, w.views, w.published_at, w.updated_at,
      u.name AS user_name, c.name AS class_name, o.name AS org_name ${base} ORDER BY ${sort} LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]);
    return { data: list, total, page, page_size: pageSize, scope };
  });

  app.get('/api/org/works/community/:id', { preHandler: orgAny }, async (req) => {
    orgOf(req);
    const w = row(db, "SELECT w.id,w.title,w.kind,w.description,w.cover,w.status,w.views,w.published_at,w.updated_at,w.published_revision_id, u.name AS user_name, c.name AS class_name, o.name AS org_name FROM works w LEFT JOIN users u ON u.id = w.user_id AND u.org_id=w.org_id LEFT JOIN classes c ON c.id = w.class_id AND c.org_id=w.org_id LEFT JOIN orgs o ON o.id = w.org_id WHERE w.id = ? AND w.status = 'published'", [req.params.id]);
    if (!w) throw new HttpError(404, '作品不存在或未发布', 'not_found');
    const rev = w.published_revision_id ? row(db, 'SELECT * FROM work_revisions WHERE id = ? AND work_id = ?', [w.published_revision_id, w.id]) : null;
    const files = rev ? revisionFiles(rev).files : [];
    return { data: { ...w, published_revision: rev ? { id: rev.id, number: rev.number, size_bytes: rev.size_bytes, created_at: rev.created_at } : null, files, kv:[] } };
  });

  app.post('/api/org/works/:id/view', { preHandler: orgAny }, async (req) => {
    orgOf(req);
    const w = row(db, "SELECT id, views FROM works WHERE id = ? AND status = 'published'", [req.params.id]);
    if (!w) throw new HttpError(404, '作品不存在或未发布', 'not_found');
    run(db, 'UPDATE works SET views = views + 1 WHERE id = ?', [w.id]);
    return { data: { id: w.id, views: Number(w.views) + 1 } };
  });
}
