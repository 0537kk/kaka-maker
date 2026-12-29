// 课程中心 / 课包 → 课时 → 资源与提示词；官方、本校、广场三来源；教师个人提示词与账号级备注。
import { rows, row, run, tx, now, insertRow, updateRow, parseJson, pick } from '../db.js';
import { HttpError } from '../crud.js';
import { assertPermission, auditAction } from '../permissions.js';
import { canSeeCourse,allowCourseUnpublished,lessonAssetDto,safeCopyAssetRefs,retireAssetRefs,purgeRetiredAssets } from '../course-asset-storage.js';

export function registerCourseRoutes(app, db, { base, preHandler, scope,cloudDir }) {
  const platform = scope === 'platform';

  const ownSchool = (actor,c) => c.source === 'school' && actor.org_id != null && Number(c.org_id) === Number(actor.org_id);
  const allowUnpublished=(actor,c)=>allowCourseUnpublished(actor,c,platform);
  const courseVisible=(actor,c)=>canSeeCourse(actor,c,platform);
  const prepTeacherId = (req, fallback = null) => {
    const raw = req.query?.teacher_id;
    if (raw === undefined || raw === '') return fallback;
    const target = Number(raw);
    if (req.user.role === 'teacher') {
      if (target !== req.user.id) throw new HttpError(403, '只能查看本人备课资料', 'forbidden');
      return req.user.id;
    }
    if (req.user.role !== 'org_admin') throw new HttpError(403, '无权查看教师备课资料', 'forbidden');
    const teacher = row(db, "SELECT id FROM users WHERE id = ? AND org_id = ? AND role IN ('teacher','org_admin') AND status <> 'deleted'", [target,req.user.org_id]);
    if (!teacher) throw new HttpError(404, '教师不存在', 'not_found');
    return teacher.id;
  };
  const loadCourse = (req, id) => {
    const c = row(db, 'SELECT * FROM course_series WHERE id = ?', [id]);
    if (!c || !courseVisible(req.user, c)) throw new HttpError(404, '课程不存在', 'not_found');
    return c;
  };
  const assertManager = (req, c) => {
    assertPermission(req.user,'course.manage');
    if (platform) return;
    if (req.user.role !== 'org_admin') throw new HttpError(403, '仅机构管理员可维护课程内容', 'forbidden');
    if (c.source !== 'school' || Number(c.org_id) !== Number(req.user.org_id)) throw new HttpError(403, '不能修改官方或广场课程（请先复制为校本课包）', 'readonly_course');
  };
  const assertOrgStaff = (req) => {
    assertPermission(req.user,'course.prepare');
    if (platform) return;
    if (!['org_admin', 'teacher'].includes(req.user.role)) throw new HttpError(403, '仅机构管理员或教师可操作', 'forbidden');
  };
  const touch = (courseId) => run(db, "UPDATE course_series SET updated_at = ?, version = version + 1, plaza_status = CASE WHEN plaza_status = 'approved' AND source = 'school' THEN 'pending' ELSE plaza_status END WHERE id = ?", [now(), courseId]);
  const loadLesson = (req, id) => {
    const lesson = row(db, 'SELECT * FROM lessons WHERE id = ?', [id]);
    if (!lesson) throw new HttpError(404, '课时不存在', 'not_found');
    const course = loadCourse(req, lesson.series_id);
    if (!allowUnpublished(req.user,course) && lesson.status !== 'published') throw new HttpError(404, '课时不存在', 'not_found');
    return { lesson, course };
  };
  const loadAsset = (req, id) => {
    const asset = row(db, 'SELECT * FROM lesson_assets WHERE id = ?', [id]);
    if (!asset) throw new HttpError(404, '资源不存在', 'not_found');
    const { lesson, course } = loadLesson(req, asset.lesson_id);
    return { asset, lesson, course };
  };
  const decorate = (c) => ({ ...c, lesson_count: Number(c.lesson_count ?? row(db, 'SELECT COUNT(*) AS n FROM lessons WHERE series_id = ?', [c.id]).n), tags: parseJson(c.tags, []) });

  const visibleCourseDto = (req,c) => {
    const decorated=decorate(c);
    if (!platform && !(ownSchool(req.user,c) && req.user.role==='org_admin')) { delete decorated.plaza_note; }
    return decorated;
  };

  // ---------- 课程列表 ----------
  app.get(`${base}/courses`, { preHandler }, async (req) => {
    assertPermission(req.user,'course.read');
    const q = req.query || {};
    const where = []; const params = [];
    if (platform) {
      if (q.source && q.source !== 'all') { where.push('source = ?'); params.push(q.source); }
      if (q.status && q.status !== 'all') { where.push('status = ?'); params.push(q.status); }
      if (q.plaza_status && q.plaza_status !== 'all') { where.push('plaza_status = ?'); params.push(q.plaza_status); }
      if (q.org_id && q.org_id !== 'all') { where.push('org_id = ?'); params.push(Number(q.org_id)); }
    } else {
      const orgId = Number(req.user.org_id);
      const src = q.source || 'all';
      if (src === 'official') { where.push("source = 'official' AND status = 'published'"); }
      else if (src === 'school') { where.push("source = 'school' AND org_id = ?"); params.push(orgId); }
      else if (src === 'plaza') { where.push("source IN ('school','plaza') AND plaza_status = 'approved' AND status = 'published' AND (org_id IS NULL OR org_id <> ?)"); params.push(orgId); }
      else { where.push("((source = 'official' AND status = 'published') OR (source = 'school' AND org_id = ?) OR (source IN ('school','plaza') AND plaza_status = 'approved' AND status = 'published'))"); params.push(orgId); }
      if (req.user.role === 'student') where.push("status = 'published'");
    }
    if (q.q) { where.push('(title LIKE ? OR COALESCE(description, \'\') LIKE ?)'); params.push(`%${q.q}%`, `%${q.q}%`); }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(q.page_size) || 50));
    const total = row(db, `SELECT COUNT(*) AS n FROM course_series ${whereSql}`, params).n;
    const list = rows(db, `SELECT c.*, (SELECT COUNT(*) FROM lessons l WHERE l.series_id = c.id) AS lesson_count FROM course_series c ${whereSql}
      ORDER BY CASE c.source WHEN 'official' THEN 0 ELSE 1 END, COALESCE(c.updated_at, c.created_at) DESC, c.id DESC LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]);
    return { data: list.map(c => visibleCourseDto(req,{ ...c, lesson_count: allowUnpublished(req.user,c) ? c.lesson_count : row(db, "SELECT COUNT(*) AS n FROM lessons WHERE series_id = ? AND status = 'published'", [c.id]).n })), total, page, page_size: pageSize };
  });

  // ---------- 新建 / 详情 / 修改 / 删除 ----------
  app.post(`${base}/courses`, { preHandler }, async (req, reply) => {
    assertPermission(req.user,'course.manage');
    if (!platform && req.user.role !== 'org_admin') throw new HttpError(403, '仅机构管理员可新建课包', 'forbidden');
    const b = req.body || {};
    if (!b.title || !String(b.title).trim()) throw new HttpError(400, '请填写课包名称', 'invalid_title');
    const data = {
      title: String(b.title).trim(), description: b.description ?? '', grade: b.grade ?? '', difficulty: Number(b.difficulty) || 3,
      cover: b.cover ?? '', tags: JSON.stringify(b.tags ?? []), status: b.status === 'published' ? 'published' : 'draft',
      created_by: req.user.id, created_at: now(), updated_at: now(),
    };
    if (platform) { data.source = b.source === 'plaza' ? 'plaza' : 'official'; data.org_id = null; if (data.source === 'plaza') data.plaza_status = 'approved'; }
    else { data.source = 'school'; data.org_id = Number(req.user.org_id); if (b.status === 'published') data.status = 'published'; }
    const id = insertRow(db, 'course_series', data);
    return reply.code(201).send({ data: decorate(row(db, 'SELECT * FROM course_series WHERE id = ?', [id])) });
  });

  app.get(`${base}/courses/:id`, { preHandler }, async (req) => {
    assertPermission(req.user,'course.read');
    const c = loadCourse(req, req.params.id);
    const teacherId = prepTeacherId(req,req.user.role === 'teacher' ? req.user.id : null);
    const lessons = rows(db, "SELECT * FROM lessons WHERE series_id = ?" + (allowUnpublished(req.user,c) ? "" : " AND status = 'published'") + " ORDER BY position ASC, id ASC", [c.id]).map((l) => ({
      ...l,
      assets: rows(db, 'SELECT * FROM lesson_assets WHERE lesson_id = ? ORDER BY "group" ASC, sort ASC, id ASC', [l.id]).map(a=>lessonAssetDto(db,a)),
      prompts: rows(db, 'SELECT * FROM prompt_templates WHERE lesson_id = ? ORDER BY sort ASC, id ASC', [l.id]),
      override: teacherId ? (row(db, 'SELECT * FROM prompt_overrides WHERE lesson_id = ? AND teacher_id = ?', [l.id, teacherId]) || null) : null,
      note: teacherId ? (row(db, 'SELECT * FROM lesson_notes WHERE lesson_id = ? AND teacher_id = ?', [l.id, teacherId]) || null) : null,
      examples: rows(db, "SELECT e.* FROM lesson_examples e JOIN works w ON w.id = e.work_id WHERE e.lesson_id = ? AND w.status = 'published' AND w.org_id = ? ORDER BY e.sort ASC, e.id ASC", [l.id,c.org_id]),
    }));
    return { data: { ...visibleCourseDto(req,{...c,lesson_count:lessons.length}), lessons } };
  });

  app.put(`${base}/courses/:id`, { preHandler }, async (req) => {
    const c = loadCourse(req, req.params.id);
    assertManager(req, c);
    const b = pick(req.body || {}, ['title', 'description', 'grade', 'difficulty', 'cover', 'tags', 'status']);
    if (b.title !== undefined && !String(b.title).trim()) throw new HttpError(400, '课包名称不能为空', 'invalid_title');
    if (b.status && !['draft', 'published', 'archived'].includes(b.status)) throw new HttpError(400, '状态不合法', 'invalid_status');
    if (b.tags !== undefined) b.tags = JSON.stringify(b.tags);
    if (b.difficulty !== undefined) b.difficulty = Number(b.difficulty) || 3;
    b.updated_at = now();
    updateRow(db, 'course_series', c.id, b); touch(c.id);
    return { data: decorate(row(db, 'SELECT * FROM course_series WHERE id = ?', [c.id])) };
  });

  app.delete(`${base}/courses/:id`, { preHandler }, async (req) => {
    const c = loadCourse(req, req.params.id);
    assertManager(req, c);
    const retired=tx(db, () => {
      const lessonIds = rows(db, 'SELECT id FROM lessons WHERE series_id = ?', [c.id]).map(l => l.id);
      const refs=rows(db,'SELECT a.blob_id,a.preview_blob_id FROM lesson_assets a JOIN lessons l ON l.id=a.lesson_id WHERE l.series_id=?',[c.id]).flatMap(a=>[a.blob_id,a.preview_blob_id]);
      if(row(db,'SELECT a.id FROM assignments a JOIN lessons l ON l.id=a.lesson_id WHERE l.series_id=? LIMIT 1',[c.id]))throw new HttpError(409,'课包已有作业关联，请归档而非删除','course_in_use');
      for (const lid of lessonIds) {
        run(db, 'DELETE FROM lesson_assets WHERE lesson_id = ?', [lid]);
        run(db, 'DELETE FROM prompt_templates WHERE lesson_id = ?', [lid]);
        run(db, 'DELETE FROM prompt_overrides WHERE lesson_id = ?', [lid]);
        run(db, 'DELETE FROM lesson_notes WHERE lesson_id = ?', [lid]);
        run(db, 'DELETE FROM lesson_examples WHERE lesson_id = ?', [lid]);
      }
      run(db, 'DELETE FROM lessons WHERE series_id = ?', [c.id]);
      run(db, 'DELETE FROM course_series WHERE id = ?', [c.id]);
      return retireAssetRefs(db,refs);
    });
    purgeRetiredAssets(db,cloudDir,retired);
    return { ok: true };
  });

  app.post(`${base}/courses/:id/duplicate`, { preHandler }, async (req, reply) => {
    assertPermission(req.user,'course.manage');
    if (!platform && req.user.role !== 'org_admin') throw new HttpError(403, '仅机构管理员可复制课包', 'forbidden');
    let newId;
    tx(db, () => {
      const src = loadCourse(req, req.params.id);
      newId = insertRow(db, 'course_series', {
        org_id: platform ? (src.source === 'school' ? src.org_id : null) : Number(req.user.org_id), source: platform ? src.source : 'school', origin_series_id: src.id,
        title: `${src.title}（副本）`, description: src.description, grade: src.grade, difficulty: src.difficulty, cover: src.cover,
        status: 'draft', plaza_status: null, version: 1, tags: src.tags, created_by: req.user.id, created_at: now(), updated_at: now(),
      });
      const target=row(db,'SELECT * FROM course_series WHERE id=?',[newId]);
      for (const l of rows(db, "SELECT * FROM lessons WHERE series_id = ?" + (allowUnpublished(req.user,src) ? '' : " AND status = 'published'") + ' ORDER BY position', [src.id])) {
        const nl = insertRow(db, 'lessons', { series_id: newId, position: l.position, title: l.title, summary: l.summary, minutes: l.minutes, points_estimate: l.points_estimate, status: l.status, created_at: now() });
        for (const a of rows(db, 'SELECT * FROM lesson_assets WHERE lesson_id = ?', [l.id])) {
          const refs=safeCopyAssetRefs(db,a,src,target,nl);
          insertRow(db,'lesson_assets',{lesson_id:nl,group:a.group,title:a.title,kind:a.kind,url:a.blob_id?null:a.url,content:a.blob_id?null:a.content,meta_json:a.meta_json,sort:a.sort,...refs});
        }
        for (const p of rows(db, 'SELECT * FROM prompt_templates WHERE lesson_id = ?', [l.id])) {
          insertRow(db, 'prompt_templates', { lesson_id: nl, title: p.title, body: p.body, summary: p.summary, category: p.category, sort: p.sort });
        }
      }
    });
    return reply.code(201).send({ data: decorate(row(db, 'SELECT * FROM course_series WHERE id = ?', [newId])) });
  });

  if (!platform) {
    app.post(`${base}/courses/:id/submit-plaza`, { preHandler }, async (req) => {
      assertPermission(req.user,'course.manage');
      if (req.user.role !== 'org_admin') throw new HttpError(403, '仅机构管理员可提交广场', 'forbidden');
      const c = loadCourse(req, req.params.id);
      if (c.source !== 'school' || Number(c.org_id) !== Number(req.user.org_id)) throw new HttpError(403, '只能提交本校课包', 'forbidden');
      if (!Number(row(db, 'SELECT COUNT(*) AS n FROM lessons WHERE series_id = ?', [c.id]).n)) throw new HttpError(400, '课包至少需要 1 个课时才能提交广场', 'empty_course');
      run(db, "UPDATE course_series SET plaza_status = 'pending', plaza_note = NULL, updated_at = ? WHERE id = ?", [now(), c.id]);
      auditAction(db,req,{action:'course.submit_plaza',target_type:'course',target_id:c.id,org_id:c.org_id});
      return { data: row(db, 'SELECT * FROM course_series WHERE id = ?', [c.id]) };
    });
  } else {
    app.post(`${base}/courses/:id/review-plaza`, { preHandler }, async (req) => {
      const c = loadCourse(req, req.params.id);
      assertPermission(req.user,'course.manage');
      const { action, note = '' } = req.body || {};
      if (!['approve', 'reject'].includes(action)) throw new HttpError(400, 'action 仅支持 approve / reject', 'invalid_action');
      if (c.plaza_status !== 'pending') throw new HttpError(409, '该课包不在待审核状态', 'not_pending');
      run(db, 'UPDATE course_series SET plaza_status = ?, plaza_note = ?, updated_at = ? WHERE id = ?', [action === 'approve' ? 'approved' : 'rejected', note, now(), c.id]);
      auditAction(db,req,{action:'course.review_plaza',target_type:'course',target_id:c.id,org_id:c.org_id,detail:{decision:action}});
      return { data: row(db, 'SELECT * FROM course_series WHERE id = ?', [c.id]) };
    });
  }

  // ---------- 课时 ----------
  app.post(`${base}/courses/:id/lessons`, { preHandler }, async (req, reply) => {
    const c = loadCourse(req, req.params.id); assertManager(req, c);
    const b = req.body || {};
    if (!b.title) throw new HttpError(400, '请填写课时标题', 'invalid_title');
    const maxPos = Number(row(db, 'SELECT COALESCE(MAX(position), 0) AS m FROM lessons WHERE series_id = ?', [c.id]).m);
    const id = insertRow(db, 'lessons', {
      series_id: c.id, position: Number.isFinite(Number(b.position)) && Number(b.position) > 0 ? Number(b.position) : maxPos + 1,
      title: String(b.title).trim(), summary: b.summary ?? '', minutes: Number(b.minutes) || 40, points_estimate: Number(b.points_estimate) || 100, status: 'published', created_at: now(),
    });
    touch(c.id);
    return reply.code(201).send({ data: { ...row(db, 'SELECT * FROM lessons WHERE id = ?', [id]), assets: [], prompts: [], examples: [] } });
  });

  app.put(`${base}/lessons/:id`, { preHandler }, async (req) => {
    const { lesson, course } = loadLesson(req, req.params.id); assertManager(req, course);
    const data = pick(req.body || {}, ['title', 'summary', 'minutes', 'points_estimate', 'status', 'position']);
    if (data.title !== undefined && !String(data.title).trim()) throw new HttpError(400, '课时标题不能为空', 'invalid_title');
    if (data.status !== undefined && !['draft','published','archived'].includes(data.status)) throw new HttpError(400,'状态不合法','invalid_status');
    for (const k of ['minutes', 'points_estimate', 'position']) if (data[k] !== undefined) data[k] = Number(data[k]) || 0;
    updateRow(db, 'lessons', lesson.id, data); touch(course.id);
    return { data: row(db, 'SELECT * FROM lessons WHERE id = ?', [lesson.id]) };
  });

  app.delete(`${base}/lessons/:id`, { preHandler }, async (req) => {
    const { lesson, course } = loadLesson(req, req.params.id); assertManager(req, course);
    const retired=tx(db,()=>{
      const refs=rows(db,'SELECT blob_id,preview_blob_id FROM lesson_assets WHERE lesson_id=?',[lesson.id]).flatMap(a=>[a.blob_id,a.preview_blob_id]);
      if(row(db,'SELECT id FROM assignments WHERE lesson_id=? LIMIT 1',[lesson.id]))throw new HttpError(409,'课时已有作业关联，请归档而非删除','lesson_in_use');
      for (const t of ['lesson_assets', 'prompt_templates', 'prompt_overrides', 'lesson_notes', 'lesson_examples']) run(db, `DELETE FROM ${t} WHERE lesson_id = ?`, [lesson.id]);
      run(db, 'DELETE FROM lessons WHERE id = ?', [lesson.id]); touch(course.id);return retireAssetRefs(db,refs);
    });
    purgeRetiredAssets(db,cloudDir,retired);
    return { ok: true };
  });

  // ---------- 资源 ----------
  app.post(`${base}/lessons/:id/assets`, { preHandler }, async (req, reply) => {
    const { lesson, course } = loadLesson(req, req.params.id); assertManager(req, course);
    const b = req.body || {};
    if (!b.title) throw new HttpError(400, '请填写资源标题', 'invalid_title');
    if(Object.hasOwn(b,'blob_id')||Object.hasOwn(b,'preview_blob_id')||Object.hasOwn(b,'attachment'))throw new HttpError(400,'实际课件只能通过认证上传入口创建','asset_upload_required');
    const id = insertRow(db, 'lesson_assets', {
      lesson_id: lesson.id, group: b.group || b.group_name || '课件', title: b.title, kind: b.kind || 'html', file_path: b.file_path ?? null, url: b.url ?? null,
      content: b.content ?? null, meta_json: typeof b.meta_json === 'object' && b.meta_json ? JSON.stringify(b.meta_json) : (b.meta_json ?? '{}'), sort: Number(b.sort) || 0,
    });
    touch(course.id);
    return reply.code(201).send({ data: lessonAssetDto(db,row(db,'SELECT * FROM lesson_assets WHERE id=?',[id])) });
  });

  app.put(`${base}/assets/:id`, { preHandler }, async (req) => {
    const { asset, course } = loadAsset(req, req.params.id); assertManager(req, course);
    const raw=req.body||{};
    if(Object.hasOwn(raw,'blob_id')||Object.hasOwn(raw,'preview_blob_id')||Object.hasOwn(raw,'attachment'))throw new HttpError(400,'不能直接改变私有课件引用','asset_upload_required');
    const data=pick(raw,asset.blob_id?['group','title','sort']:['group','title','kind','file_path','url','content','meta_json','sort']);
    if (data.meta_json && typeof data.meta_json === 'object') data.meta_json = JSON.stringify(data.meta_json);
    updateRow(db, 'lesson_assets', asset.id, data); touch(course.id);
    return { data: lessonAssetDto(db,row(db,'SELECT * FROM lesson_assets WHERE id=?',[asset.id])) };
  });

  app.delete(`${base}/assets/:id`, { preHandler }, async (req) => {
    const retired=tx(db,()=>{const { asset, course } = loadAsset(req, req.params.id); assertManager(req, course);run(db,'DELETE FROM lesson_assets WHERE id=?',[asset.id]);touch(course.id);return retireAssetRefs(db,[asset.blob_id,asset.preview_blob_id]);});
    purgeRetiredAssets(db,cloudDir,retired);
    return {ok:true};
  });

  // ---------- 内置提示词 ----------
  app.post(`${base}/lessons/:id/prompts`, { preHandler }, async (req, reply) => {
    const { lesson, course } = loadLesson(req, req.params.id); assertManager(req, course);
    const b = req.body || {};
    if (!b.title || !b.body) throw new HttpError(400, '提示词标题与内容不能为空', 'invalid_prompt');
    const id = insertRow(db, 'prompt_templates', { lesson_id: lesson.id, title: b.title, body: b.body, summary: b.summary ?? '', category: b.category ?? '课堂', sort: Number(b.sort) || 0 });
    touch(course.id);
    return reply.code(201).send({ data: row(db, 'SELECT * FROM prompt_templates WHERE id = ?', [id]) });
  });

  app.put(`${base}/prompts/:id`, { preHandler }, async (req) => {
    const p = row(db, 'SELECT * FROM prompt_templates WHERE id = ?', [req.params.id]);
    if (!p) throw new HttpError(404, '提示词不存在', 'not_found');
    const { course } = loadLesson(req, p.lesson_id); assertManager(req, course);
    updateRow(db, 'prompt_templates', p.id, pick(req.body || {}, ['title', 'body', 'summary', 'category', 'sort'])); touch(course.id);
    return { data: row(db, 'SELECT * FROM prompt_templates WHERE id = ?', [p.id]) };
  });

  app.delete(`${base}/prompts/:id`, { preHandler }, async (req) => {
    const p = row(db, 'SELECT * FROM prompt_templates WHERE id = ?', [req.params.id]);
    if (!p) throw new HttpError(404, '提示词不存在', 'not_found');
    const { course } = loadLesson(req, p.lesson_id); assertManager(req, course);
    run(db, 'DELETE FROM prompt_templates WHERE id = ?', [p.id]); touch(course.id);
    return { ok: true };
  });

  if (!platform) {
    // ---------- 教师个人提示词 / 账号级备注 / 课堂提示词板 ----------
    app.put(`${base}/lessons/:id/override`, { preHandler }, async (req) => {
      assertOrgStaff(req);
      const { lesson } = loadLesson(req, req.params.id);
      const b = req.body || {};
      if (!b.body) throw new HttpError(400, '提示词内容不能为空', 'invalid_prompt');
      run(db, `INSERT INTO prompt_overrides (lesson_id, teacher_id, title, body, summary, updated_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(lesson_id, teacher_id) DO UPDATE SET title=excluded.title, body=excluded.body, summary=excluded.summary, updated_at=excluded.updated_at`,
        [lesson.id, req.user.id, b.title || '我的提示词', b.body, b.summary ?? '', now()]);
      return { data: row(db, 'SELECT * FROM prompt_overrides WHERE lesson_id = ? AND teacher_id = ?', [lesson.id, req.user.id]) };
    });

    app.delete(`${base}/lessons/:id/override`, { preHandler }, async (req) => {
      assertOrgStaff(req); const { lesson } = loadLesson(req, req.params.id);
      run(db, 'DELETE FROM prompt_overrides WHERE lesson_id = ? AND teacher_id = ?', [lesson.id, req.user.id]);
      return { ok: true };
    });

    app.put(`${base}/lessons/:id/note`, { preHandler }, async (req) => {
      assertOrgStaff(req); const { lesson } = loadLesson(req, req.params.id);
      const body = String(req.body?.body ?? req.body?.note ?? '');
      run(db, `INSERT INTO lesson_notes (lesson_id, teacher_id, body, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(lesson_id, teacher_id) DO UPDATE SET body=excluded.body, updated_at=excluded.updated_at`, [lesson.id, req.user.id, body, now()]);
      return { data: row(db, 'SELECT * FROM lesson_notes WHERE lesson_id = ? AND teacher_id = ?', [lesson.id, req.user.id]) };
    });

    app.get(`${base}/lessons/:id/prompt-board`, { preHandler }, async (req) => {
      assertOrgStaff(req); const { lesson } = loadLesson(req, req.params.id);
      const teacherId = prepTeacherId(req,req.user.id);
      const override = row(db, 'SELECT * FROM prompt_overrides WHERE lesson_id = ? AND teacher_id = ?', [lesson.id, teacherId]);
      const builtin = rows(db, 'SELECT id, title, body, summary, category, sort FROM prompt_templates WHERE lesson_id = ? ORDER BY sort, id', [lesson.id]).map(p => ({ ...p, source: 'builtin' }));
      const prompts = override ? [{ id: 'personal', source: 'personal', title: override.title || '我的提示词', body: override.body, summary: override.summary || '' }, ...builtin] : builtin;
      const note = row(db, 'SELECT * FROM lesson_notes WHERE lesson_id = ? AND teacher_id = ?', [lesson.id, teacherId]);
      return { lesson: { id: lesson.id, title: lesson.title, summary: lesson.summary, minutes: lesson.minutes }, prompts, note: note?.body || '' };
    });

    // ---------- 课时成果样例 ----------
    app.post(`${base}/lessons/:id/examples`, { preHandler }, async (req, reply) => {
      const { lesson, course } = loadLesson(req, req.params.id); assertManager(req,course);
      const work = row(db, 'SELECT * FROM works WHERE id = ?', [req.body?.work_id]);
      if (!work || Number(work.org_id) !== Number(req.user.org_id)) throw new HttpError(404, '作品不存在', 'not_found');
      if (work.status !== 'published') throw new HttpError(400, '只能挑选已发布的作品作为课时样例', 'not_published');
      if (row(db, 'SELECT id FROM lesson_examples WHERE lesson_id = ? AND work_id = ?', [lesson.id, work.id])) throw new HttpError(409, '该作品已在本课时样例中', 'duplicate');
      const sort = Number(row(db, 'SELECT COALESCE(MAX(sort), 0) AS m FROM lesson_examples WHERE lesson_id = ?', [lesson.id]).m) + 1;
      const id = insertRow(db, 'lesson_examples', { lesson_id: lesson.id, work_id: work.id, title: work.title, cover: work.cover ?? '', sort, created_at: now() });
      touch(course.id);
      return reply.code(201).send({ data: row(db, 'SELECT * FROM lesson_examples WHERE id = ?', [id]) });
    });

    app.delete(`${base}/examples/:id`, { preHandler }, async (req) => {
      const ex = row(db, 'SELECT * FROM lesson_examples WHERE id = ?', [req.params.id]);
      if (!ex) throw new HttpError(404, '样例不存在', 'not_found');
      const { course } = loadLesson(req, ex.lesson_id); assertManager(req,course);
      run(db, 'DELETE FROM lesson_examples WHERE id = ?', [ex.id]); touch(course.id);
      return { ok: true };
    });
  }
}
