import {brand,brandStorageKey} from '../brand.js';
// 课程中心（机构端 + 平台端共用编辑器）
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  BookOpen, GraduationCap, FolderKanban, Sparkles, Clock, Star, ChevronLeft, ChevronRight, Plus, Pencil, Trash2, Copy,
  CheckCircle2, Circle, PlayCircle, Layers, FileText, Code2, Image as ImageIcon, Link2, Video, Music, Paperclip,
  MessageSquareText, Send, Globe2, ShieldCheck, Eye, EyeOff, Save, X, ArrowUpRight, LibraryBig, Lightbulb, Upload,
  ListChecks, Rocket, Award, BookMarked, RefreshCw, AlertTriangle, Info, Search,
} from 'lucide-react';
import { canEditCourse, canDuplicateCourse } from '../permissions.js';
import {CourseFileUpload,CourseAttachmentActions} from './CourseAssetFiles.jsx';
import { api, useAuth, fmtTime, fmtDate, fmtNum, parseJsonField, STATUS_LABEL } from '../api.js';
import {
  PageHeader, StatCard, Badge, Button, Modal, Field, Input, Select, Textarea, Tabs, SearchBox, EmptyState, Loading,
  useToast, useConfirm, Avatar, StatusBadge,
} from '../components.jsx';
import { useAsync } from './OrgPages.jsx';

export const SOURCE_META = {
  official: { label: '官方课程', tone: 'purple', icon: ShieldCheck },
  school: { label: '本校课程', tone: 'blue', icon: GraduationCap },
  plaza: { label: '课程广场', tone: 'pink', icon: Globe2 },
};
const PALETTE = [['#6c5ce7', '#a29bfe'], ['#ff8a4c', '#ffc074'], ['#16a36a', '#67d5a8'], ['#2f7cf6', '#7db4ff'], ['#e8508f', '#ff9bc2'], ['#0ea5b7', '#7dd3fc']];
const DIFF_LABEL = { easy: '入门', basic: '入门', beginner: '入门', medium: '进阶', intermediate: '进阶', hard: '挑战', advanced: '挑战', expert: '挑战' };
const STATUS_TONE = { published: 'green', draft: 'gray', hidden: 'gray', offline: 'gray' };
const STATUS_TEXT = { published: '已发布', draft: '草稿', hidden: '已隐藏', offline: '已下架' };
const PLAZA_TEXT = { none: '未申请', pending: '广场审核中', approved: '已上架广场', rejected: '广场申请被驳回' };

export function CourseCover({ course, index = 0, large = false }) {
  const [bad, setBad] = useState(false);
  const [c1, c2] = PALETTE[(Number(course?.id || index) + index) % PALETTE.length];
  const cover = course?.cover;
  const showImg = cover && !bad && /^(https?:)?\/\//.test(cover) || (cover && !bad && (cover.startsWith('/') || cover.startsWith('data:')));
  return (
    <div className={`course-cover ${large ? 'lg' : ''}`} style={{ background: `linear-gradient(135deg, ${c1}, ${c2})`, height: large ? 190 : undefined }}>
      {showImg ? <img src={cover} alt="" onError={() => setBad(true)} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: .9 }} /> : null}
      <div className="cc-badges">
        {course?.source ? (() => { const m = SOURCE_META[course.source] || SOURCE_META.official; return <Badge tone={m.tone} style={{ background: 'rgba(255,255,255,.24)', color: '#fff' }}><m.icon size={12} />{m.label}</Badge>; })() : null}
      </div>
      <div className="cc-lessons">{(course?.grade ? `${course.grade} · ` : '') + `${Number(course?.lesson_count ?? (course?.lessons || []).length)} 课时`}</div>
      {!showImg ? (
        <div style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: 16, color: '#fff' }}>
          <div style={{ fontSize: 10, letterSpacing: 2.5, opacity: .85 }}>{brand.name_en} COURSE</div>
          <div style={{ fontSize: large ? 24 : 18, fontWeight: 800, lineHeight: 1.35, marginTop: 4, textShadow: '0 2px 10px rgba(0,0,0,.12)' }}>{course?.title || '新课程'}</div>
        </div>
      ) : null}
    </div>
  );
}

const diffLabel = (v) => DIFF_LABEL[v] || v || '不限';
const tagsOf = (c) => parseJsonField(c?.tags, []).length ? parseJsonField(c.tags, []) : (Array.isArray(c?.tags) ? c.tags : []);
const statusLabel = (s) => STATUS_TEXT[s] || STATUS_LABEL[s] || s || '—';

/* ============================================================
   机构课程中心
============================================================ */
export function OrgCourses() {
  const {user}=useAuth();const manage=canDuplicateCourse(user,'org');
  const nav = useNavigate(); const toast = useToast(); const confirm = useConfirm();
  const [tab, setTab] = useState('official');
  const [q, setQ] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [open, setOpen] = useState(false); const [form, setForm] = useState({}); const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const list = useAsync(() => api(`/org/courses?source=${tab}&page_size=200`), [tab]);
  const counts = useAsync(() => api('/org/courses?source=all&page_size=200'), []);
  const all = counts.data || [];
  const cnt = { official: all.filter((c) => c.source === 'official').length, school: all.filter((c) => c.source === 'school').length, plaza: all.filter((c) => c.source === 'plaza').length };
  const rows = (list.data || []).filter((c) => { const k = q.trim().toLowerCase(); return !k || `${c.title || ''}${c.description || ''}${tagsOf(c).join(' ')}`.toLowerCase().includes(k); });
  const openCreate = () => { if(!manage)return; setErr(''); setForm({ title: '', description: '', grade: '', difficulty: 'easy', tags: '', status: 'draft' }); setOpen(true); };
  const create = async () => {
    if(!manage)return;
    setErr(''); if (!form.title.trim()) { setErr('请填写课程名称'); return; }
    setSaving(true);
    try {
      const r = await api('/org/courses', { method: 'POST', body: { title: form.title.trim(), description: form.description || '', grade: form.grade || '', difficulty: form.difficulty || 'easy', tags: String(form.tags || '').split(/[，,]/).map((x) => x.trim()).filter(Boolean), status: 'draft' } });
      toast.success('校本课程已创建，去添加课时和内容吧'); setOpen(false); nav(`/org/courses/${r.data.id}`);
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const duplicate = async (c) => {
    if(!manage)return;
    setBusyId(c.id);
    try { const r = await api(`/org/courses/${c.id}/duplicate`, { method: 'POST', body: {} }); toast.success('已复制为本校课程草稿'); await list.reload(true); counts.reload(true).catch(() => {}); nav(`/org/courses/${r.data.id}`); }
    catch (e) { toast.error(e); } finally { setBusyId(null); }
  };
  return (
    <>
      <PageHeader title="课程中心" icon={BookOpen} sub="官方课程由平台统一研发；本校课程可以自由创建、复制与编辑；课程广场可以挑选其他机构公开分享的课程，复制到本校后改造成适合自己的版本。"
        actions={manage?<Button icon={Plus} onClick={openCreate}>新建校本课程</Button>:null} />
      <div className="grid g3 mb16">
        <StatCard label="官方课程" value={fmtNum(cnt.official)} icon={ShieldCheck} tone="purple" hint="平台出品，持续更新" onClick={() => setTab('official')} />
        <StatCard label="本校课程" value={fmtNum(cnt.school)} icon={GraduationCap} tone="blue" hint="含草稿，可编辑可发布" onClick={() => setTab('school')} />
        <StatCard label="课程广场" value={fmtNum(cnt.plaza)} icon={Globe2} tone="pink" hint="来自其他机构的公开课" onClick={() => setTab('plaza')} />
      </div>
      <div className="card pad-0">
        <div style={{ padding: '14px 16px 0' }} className="row wrap between">
          <Tabs value={tab} onChange={(k) => setTab(k)} tabs={[{ key: 'official', label: '官方课程', count: cnt.official, icon: ShieldCheck }, { key: 'school', label: '本校课程', count: cnt.school, icon: GraduationCap }, { key: 'plaza', label: '课程广场', count: cnt.plaza, icon: Globe2 }]} />
          <div className="row wrap"><SearchBox value={q} onChange={setQ} placeholder="搜索课程名称或标签…" /><button type="button" className="icon-btn" title="刷新" onClick={() => { list.reload().catch(() => {}); counts.reload(true).catch(() => {}); }}><RefreshCw size={15} /></button></div>
        </div>
        <div style={{ padding: '4px 16px 20px' }}>
          {list.loading && !list.data ? <Loading /> : rows.length === 0 ? (
            tab === 'school' ? <EmptyState icon={BookOpen} title="还没有校本课程" desc={manage?"把机构自己的课堂经验沉淀成课程：新建一门课程，添加课时、素材和提示词，就能在课堂上使用。":"当前账号只有查看权限，等待机构发布或新增课程。"} action={manage?<Button icon={Plus} onClick={openCreate}>新建校本课程</Button>:null} /> :
            <EmptyState icon={tab === 'official' ? ShieldCheck : Globe2} title={tab === 'official' ? '还没有官方课程' : '课程广场暂时空着'} desc={tab === 'official' ? '平台发布官方课程后会出现在这里，可以先从「本校课程」开始创建自己的课程。' : '本校课程可以申请上架课程广场，审核通过后会展示在这里。'} action={tab === 'plaza' ? <Button variant="outline" icon={GraduationCap} onClick={() => setTab('school')}>查看本校课程</Button> : undefined} />
          ) : (
            <div className="course-grid">
              {rows.map((c, i) => {
                const st = SOURCE_META[c.source] || SOURCE_META.official; const tags = tagsOf(c);
                return (
                  <div key={c.id} className="course-card">
                    <div style={{ cursor: 'pointer' }} onClick={() => nav(`/org/courses/${c.id}`)}><CourseCover course={c} index={i} /></div>
                    <div className="course-body">
                      <div className="row wrap" style={{ gap: 6 }}>
                        <Badge tone={st.tone}><st.icon size={12} />{st.label}</Badge>
                        {c.source === 'school' ? <StatusBadge status={c.status} label={statusLabel(c.status)} /> : null}
                        {c.source === 'school' && c.plaza_status === 'pending' ? <Badge tone="amber">广场审核中</Badge> : null}
                        {c.source === 'school' && c.plaza_status === 'approved' ? <Badge tone="green">已上架广场</Badge> : null}
                      </div>
                      <h3 style={{ fontSize: 15.5, lineHeight: 1.4, marginTop: 2 }}>{c.title}</h3>
                      <div className="cdesc">{c.description || '暂无课程简介'}</div>
                      <div className="row wrap" style={{ gap: 6 }}>{tags.slice(0, 3).map((t) => <span key={t} className="tag-chip">#{t}</span>)}{tags.length > 3 ? <span className="small muted">+{tags.length - 3}</span> : null}</div>
                      <div className="course-meta">
                        <span><GraduationCap size={13} />{c.grade || '全学段'}</span>
                        <span><Star size={13} />{diffLabel(c.difficulty)}</span>
                        <span><ListChecks size={13} />{Number(c.lesson_count ?? 0)} 课时</span>
                      </div>
                      <div className="course-foot">
                        {c.source === 'official' ? (
                          <>
                            <Button variant="outline" size="sm" icon={Eye} onClick={() => nav(`/org/courses/${c.id}`)}>查看大纲</Button>
                            <Button size="sm" icon={PlayCircle} onClick={() => nav(`/org/courses/${c.id}/learn`)}>开始上课</Button>
                          </>
                        ) : c.source === 'school' ? (
                          <>
                            <Button variant="outline" size="sm" icon={canEditCourse(user,c,'org')?Pencil:Eye} onClick={() => nav(`/org/courses/${c.id}`)}>{canEditCourse(user,c,'org')?'编辑内容':'查看大纲'}</Button>
                            <Button size="sm" icon={PlayCircle} onClick={() => nav(`/org/courses/${c.id}/learn`)}>进入课堂</Button>
                          </>
                        ) : (
                          <>
                            <Button variant="outline" size="sm" icon={Eye} onClick={() => nav(`/org/courses/${c.id}`)}>查看大纲</Button>
                            {manage?<Button size="sm" icon={Copy} loading={busyId === c.id} onClick={() => duplicate(c)}>复制到本校</Button>:null}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <Modal open={manage&&open} title="新建校本课程" onClose={() => setOpen(false)} width={560}
        footer={<><Button variant="outline" onClick={() => setOpen(false)}>取消</Button><Button loading={saving} onClick={create}>创建并编辑内容</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="form-grid">
          <Field label="课程名称" required className="span2"><Input value={form.title || ''} onChange={(e) => setForm((s) => ({ ...s, title: e.target.value }))} placeholder="如：用 micro:bit 做一个会呼吸的小夜灯" autoFocus /></Field>
          <Field label="课程简介" className="span2"><Textarea rows={3} value={form.description || ''} onChange={(e) => setForm((s) => ({ ...s, description: e.target.value }))} placeholder="这门课孩子会学到什么、完成什么作品？" /></Field>
          <Field label="适合学段"><Select value={form.grade || ''} onChange={(e) => setForm((s) => ({ ...s, grade: e.target.value }))} placeholder="不限" options={['小学低年级', '小学高年级', '初中', '高中', '全学段'].map((x) => ({ value: x, label: x }))} /></Field>
          <Field label="难度"><Select value={form.difficulty || 'easy'} onChange={(e) => setForm((s) => ({ ...s, difficulty: e.target.value }))} options={[{ value: 'easy', label: '入门' }, { value: 'medium', label: '进阶' }, { value: 'hard', label: '挑战' }]} /></Field>
          <Field label="标签" className="span2" hint="用逗号分隔，如：micro:bit, 传感器, 创意造物"><Input value={form.tags || ''} onChange={(e) => setForm((s) => ({ ...s, tags: e.target.value }))} placeholder="micro:bit, 传感器, 创意造物" /></Field>
        </div>
        <div className="notice info mt12"><Info size={15} /><span>新课程会以「草稿」状态保存到本校课程库，只有你所在机构的老师和管理员可以看到。编辑好内容并发布后即可用于课堂；也可以申请上架到课程广场。</span></div>
      </Modal>
    </>
  );
}

/* ============================================================
   课程编辑器（机构端 / 平台端共用）
============================================================ */
export function CourseEditor({ courseId, scope = 'org', backTo, onAfterDelete }) {
  const nav = useNavigate(); const toast = useToast(); const confirm = useConfirm(); const { user } = useAuth();
  const base = scope === 'platform' ? '/admin/courses' : '/org/courses';
  const cr = useAsync(() => api(`${base}/${courseId}`), [base, courseId]);
  const course = cr.data;
  const editable = canEditCourse(user,course,scope);
  const canDuplicate = canDuplicateCourse(user,scope);
  const lessons = course?.lessons || [];
  const [expanded, setExpanded] = useState(null);
  useEffect(() => { if (lessons.length && expanded === null) setExpanded(lessons[0].id); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [course?.id]);
  useEffect(() => { if (lessons.length && !lessons.some((l) => l.id === expanded)) setExpanded(lessons[0].id); }, [lessons, expanded]);

  // 课程信息
  const [infoOpen, setInfoOpen] = useState(false); const [info, setInfo] = useState({}); const [infoErr, setInfoErr] = useState(''); const [infoBusy, setInfoBusy] = useState(false);
  const openInfo = () => { setInfoErr(''); setInfo({ title: course.title || '', description: course.description || '', grade: course.grade || '', difficulty: course.difficulty || 'easy', tags: tagsOf(course).join('，'), cover: course.cover || '' }); setInfoOpen(true); };
  const saveInfo = async () => {
    if (!String(info.title || '').trim()) { setInfoErr('课程名称不能为空'); return; }
    setInfoBusy(true); setInfoErr('');
    try { await api(`${base}/${course.id}`, { method: 'PUT', body: { title: info.title.trim(), description: info.description || '', grade: info.grade || '', difficulty: info.difficulty || 'easy', tags: String(info.tags || '').split(/[，,]/).map((x) => x.trim()).filter(Boolean), cover: info.cover || '' } }); toast.success('课程信息已保存'); setInfoOpen(false); await cr.reload(true); }
    catch (e) { setInfoErr(e.message); } finally { setInfoBusy(false); }
  };
  const togglePublish = async () => {
    const next = course.status === 'published' ? 'draft' : 'published';
    if (next === 'draft') { const ok = await confirm({ title: '下架课程', okText: '下架为草稿', message: `下架「${course.title}」后，老师和学员将不能在课程中心看到它，但内容和数据都会保留。` }); if (!ok) return; }
    try { await api(`${base}/${course.id}`, { method: 'PUT', body: { status: next } }); toast.success(next === 'published' ? '课程已发布' : '课程已下架为草稿'); await cr.reload(true); }
    catch (e) { toast.error(e); }
  };
  const [delBusy, setDelBusy] = useState(false);
  const removeCourse = async () => {
    const ok = await confirm({ title: '删除课程', danger: true, okText: '确认删除', message: `确定删除「${course.title}」吗？将同时移除它的所有课时、素材和提示词，且不可恢复。` }); if (!ok) return;
    setDelBusy(true);
    try { await api(`${base}/${course.id}`, { method: 'DELETE' }); toast.success('课程已删除'); if (onAfterDelete) onAfterDelete(backTo); else nav(backTo || (scope === 'platform' ? '/admin/courses' : '/org/courses')); }
    catch (e) { toast.error(e); } finally { setDelBusy(false); }
  };
  const [busyDup, setBusyDup] = useState(false);
  const duplicate = async () => {
    if(!canDuplicate)return;
    setBusyDup(true);
    try { const r = await api(`${base}/${course.id}/duplicate`, { method: 'POST', body: {} }); toast.success(scope === 'org' ? '已复制为本校课程草稿' : '课程已复制'); if (scope === 'org') nav(`/org/courses/${r.data.id}`); else await cr.reload(true); }
    catch (e) { toast.error(e); } finally { setBusyDup(false); }
  };
  const [plazaBusy, setPlazaBusy] = useState(false);
  const submitPlaza = async () => {
    if (!lessons.length) { toast.error('请先添加至少一个课时，再申请上架课程广场'); return; }
    const ok = await confirm({ title: '申请上架课程广场', okText: '提交申请', message: '提交后平台管理员会审核课程内容，审核期间可以继续编辑，但不能重复提交。' }); if (!ok) return;
    setPlazaBusy(true);
    try { await api(`${base}/${course.id}/submit-plaza`, { method: 'POST', body: {} }); toast.success('已提交到课程广场审核'); await cr.reload(true); }
    catch (e) { toast.error(e); } finally { setPlazaBusy(false); }
  };
  // 平台审核广场
  const [review, setReview] = useState(null); const [reviewNote, setReviewNote] = useState(''); const [reviewBusy, setReviewBusy] = useState(false);
  const submitReview = async () => {
    setReviewBusy(true);
    try { await api(`${base}/${course.id}/review-plaza`, { method: 'POST', body: { action: review, note: reviewNote } }); toast.success(review === 'approve' ? '已通过，课程已上架课程广场' : '已驳回该课程的广场申请'); setReview(null); await cr.reload(true); }
    catch (e) { toast.error(e); } finally { setReviewBusy(false); }
  };

  // 课时
  const [lessonModal, setLessonModal] = useState(null); const [lessonForm, setLessonForm] = useState({}); const [lessonErr, setLessonErr] = useState(''); const [lessonBusy, setLessonBusy] = useState(false);
  const openLesson = (mode, lesson) => { setLessonErr(''); setLessonForm({ title: lesson?.title || '', summary: lesson?.summary || '', minutes: lesson?.minutes ?? 45, points_estimate: lesson?.points_estimate ?? 100, status: lesson?.status || 'published' }); setLessonModal({ mode, lesson }); };
  const saveLesson = async () => {
    if (!String(lessonForm.title || '').trim()) { setLessonErr('请填写课时标题'); return; }
    setLessonBusy(true); setLessonErr('');
    const body = { title: lessonForm.title.trim(), summary: lessonForm.summary || '', minutes: Number(lessonForm.minutes) || 0, points_estimate: Number(lessonForm.points_estimate) || 0 };
    try {
      if (lessonModal.mode === 'add') { const r = await api(`${base}/${course.id}/lessons`, { method: 'POST', body }); toast.success('课时已添加'); setLessonModal(null); setExpanded(r.data?.id ?? null); await cr.reload(true); }
      else { await api(`${base}/lessons/${lessonModal.lesson.id}`, { method: 'PUT', body: { ...body, status: lessonForm.status || undefined } }); toast.success('课时已保存'); setLessonModal(null); await cr.reload(true); }
    } catch (e) { setLessonErr(e.message); } finally { setLessonBusy(false); }
  };
  const removeLesson = async (l) => {
    const ok = await confirm({ title: '删除课时', danger: true, okText: '删除课时', message: `确定删除第 ${l.position ?? l.sort ?? ''} 课时「${l.title}」吗？该课时的素材与提示词也会一并移除。` }); if (!ok) return;
    try { await api(`${base}/lessons/${l.id}`, { method: 'DELETE' }); toast.success('课时已删除'); await cr.reload(true); } catch (e) { toast.error(e); }
  };

  // 素材
  const [assetModal, setAssetModal] = useState(null); const [uploadLesson,setUploadLesson]=useState(null); const [assetForm, setAssetForm] = useState({}); const [assetErr, setAssetErr] = useState(''); const [assetBusy, setAssetBusy] = useState(false);
  const openAsset = (lesson, asset) => { setAssetErr(''); setAssetForm({ group: asset?.group || asset?.group_name || 'slides', title: asset?.title || '', kind: asset?.kind || '', file_path: asset?.file_path || '', url: asset?.url || '', content: asset?.content || '', sort: asset?.sort ?? 1 }); setAssetModal({ lesson, asset }); };
  const saveAsset = async () => {
    if (!String(assetForm.title || '').trim()) { setAssetErr('请填写素材标题'); return; }
    setAssetBusy(true); setAssetErr('');
    const body = { group: assetForm.group || 'slides', title: assetForm.title.trim(), sort: Number(assetForm.sort) || 0,...(assetModal?.asset?.attachment||assetModal?.asset?.managed_unavailable?{}:{kind:assetForm.kind||'',url:assetForm.url||'',content:assetForm.content||''}) };
    try {
      if (assetModal.asset) await api(`${base}/assets/${assetModal.asset.id}`, { method: 'PUT', body });
      else await api(`${base}/lessons/${assetModal.lesson.id}/assets`, { method: 'POST', body });
      toast.success(assetModal.asset ? '素材已保存' : '素材已添加'); setAssetModal(null); await cr.reload(true);
    } catch (e) { setAssetErr(e.message); } finally { setAssetBusy(false); }
  };
  const removeAsset = async (a) => { const ok = await confirm({ title: '删除素材', danger: true, okText: '删除', message: `确定删除素材「${a.title}」吗？` }); if (!ok) return; try { await api(`${base}/assets/${a.id}`, { method: 'DELETE' }); toast.success('素材已删除'); await cr.reload(true); } catch (e) { toast.error(e); } };

  // 提示词
  const [promptModal, setPromptModal] = useState(null); const [promptForm, setPromptForm] = useState({}); const [promptErr, setPromptErr] = useState(''); const [promptBusy, setPromptBusy] = useState(false);
  const openPrompt = (lesson, p) => { setPromptErr(''); setPromptForm({ title: p?.title || '', summary: p?.summary || '', body: p?.body || '', category: p?.category || '', sort: p?.sort ?? 1 }); setPromptModal({ lesson, prompt: p }); };
  const savePrompt = async () => {
    if (!String(promptForm.title || '').trim() || !String(promptForm.body || '').trim()) { setPromptErr('请填写提示词标题和正文'); return; }
    setPromptBusy(true); setPromptErr('');
    const body = { title: promptForm.title.trim(), summary: promptForm.summary || '', body: promptForm.body, category: promptForm.category || '', sort: Number(promptForm.sort) || 0 };
    try {
      if (promptModal.prompt) await api(`${base}/prompts/${promptModal.prompt.id}`, { method: 'PUT', body });
      else await api(`${base}/lessons/${promptModal.lesson.id}/prompts`, { method: 'POST', body });
      toast.success(promptModal.prompt ? '提示词已保存' : '提示词已添加'); setPromptModal(null); await cr.reload(true);
    } catch (e) { setPromptErr(e.message); } finally { setPromptBusy(false); }
  };
  const removePrompt = async (p) => { const ok = await confirm({ title: '删除提示词', danger: true, okText: '删除', message: `确定删除提示词「${p.title}」吗？` }); if (!ok) return; try { await api(`${base}/prompts/${p.id}`, { method: 'DELETE' }); toast.success('提示词已删除'); await cr.reload(true); } catch (e) { toast.error(e); } };

  if (cr.loading && !course) return <Loading text="正在加载课程…" />;
  if (!course) return <EmptyState icon={AlertTriangle} title="课程不存在或无权查看" desc={cr.error?.message || '课程可能已被删除，或不在你的机构可见范围内。'} action={<Button onClick={() => nav(backTo || '/org/courses')}>返回课程中心</Button>} />;
  const st = SOURCE_META[course.source] || SOURCE_META.official;
  const tags = tagsOf(course);
  const totalMinutes = lessons.reduce((s, l) => s + Number(l.minutes || 0), 0);
  const totalPoints = lessons.reduce((s, l) => s + Number(l.points_estimate || 0), 0);
  const assetIcon = (kind) => { const k = String(kind || '').toLowerCase(); if (k.includes('code') || k.includes('码')) return Code2; if (k.includes('image') || k.includes('图')) return ImageIcon; if (k.includes('video') || k.includes('视')) return Video; if (k.includes('audio') || k.includes('音')) return Music; if (k.includes('link') || k.includes('链')) return Link2; if (k.includes('slides') || k.includes('课') || k.includes('ppt')) return FileText; return Paperclip; };
  const GROUP_LABEL = { slides: '课件', code: '代码', video: '视频', image: '图片', audio: '音频', pdf: '文档', link: '链接', docs: '文档', other: '其他' };
  return (
    <>
      <div className="row between wrap mb12" style={{ gap: 8 }}>
        <div className="row"><Button variant="ghost" size="sm" icon={ChevronLeft} onClick={() => nav(backTo || (scope === 'platform' ? '/admin/courses' : '/org/courses'))}>返回课程列表</Button></div>
        <div className="row wrap" style={{ gap: 8 }}>
          {scope === 'org' ? <Button variant="outline" size="sm" icon={PlayCircle} onClick={() => nav(`/org/courses/${course.id}/learn`)}>预览课程</Button> : null}
          {editable ? (
            <>
              <Button variant="outline" size="sm" icon={Pencil} onClick={openInfo}>编辑信息</Button>
              <Button variant="outline" size="sm" icon={course.status === 'published' ? EyeOff : Send} onClick={togglePublish}>{course.status === 'published' ? '下架为草稿' : '发布课程'}</Button>
              {scope === 'org' && course.source === 'school' && course.plaza_status !== 'pending' && course.plaza_status !== 'approved' ? <Button variant="soft" size="sm" icon={Globe2} loading={plazaBusy} onClick={submitPlaza}>{course.plaza_status === 'rejected' ? '重新申请上架广场' : '申请上架课程广场'}</Button> : null}
              <Button variant="ghost-danger" size="sm" icon={Trash2} loading={delBusy} onClick={removeCourse}>删除课程</Button>
            </>
          ) : canDuplicate && scope === 'org' && course.source !== 'school' ? (
            <Button icon={Copy} loading={busyDup} onClick={duplicate}>复制到本校后编辑</Button>
          ) : null}
          {scope === 'platform' && canDuplicate ? <Button variant="outline" size="sm" icon={Copy} loading={busyDup} onClick={duplicate}>复制课程</Button> : null}
          {scope === 'platform' && editable && course.plaza_status === 'pending' ? (
            <>
              <Button variant="success" size="sm" icon={CheckCircle2} onClick={() => { setReviewNote(''); setReview('approve'); }}>通过广场申请</Button>
              <Button variant="danger" size="sm" icon={X} onClick={() => { setReviewNote(''); setReview('reject'); }}>驳回申请</Button>
            </>
          ) : null}
        </div>
      </div>

      <div className="card mb16" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="course-hero">
          <div style={{ width: 300, flex: '0 0 auto', maxWidth: '100%' }}><CourseCover course={course} index={0} large /></div>
          <div style={{ flex: 1, minWidth: 250, padding: '6px 4px' }}>
            <div className="row wrap" style={{ gap: 6 }}>
              <Badge tone={st.tone}><st.icon size={12} />{st.label}</Badge>
              {scope !== 'platform' ? <Badge tone={course.status === 'published' ? 'green' : 'gray'} dot>{statusLabel(course.status)}</Badge> : null}
              {course.plaza_status && course.plaza_status !== 'none' && course.source === 'school' ? <Badge tone={course.plaza_status === 'approved' ? 'green' : course.plaza_status === 'pending' ? 'amber' : 'red'}>{PLAZA_TEXT[course.plaza_status] || course.plaza_status}</Badge> : null}
              {course.plaza_status && course.plaza_status !== 'none' && course.source === 'plaza' ? <Badge tone={course.plaza_status === 'approved' ? 'green' : course.plaza_status === 'pending' ? 'amber' : 'red'}>{PLAZA_TEXT[course.plaza_status] || course.plaza_status}</Badge> : null}
              {course.org_name ? <span className="small muted">来自 {course.org_name}</span> : null}
            </div>
            <h2 style={{ fontSize: 22, margin: '10px 0 6px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>{course.title}{!editable ? <Badge tone="gray"><Eye size={12} />只读</Badge> : null}</h2>
            <p className="small muted" style={{ lineHeight: 1.8, maxWidth: 760 }}>{course.description || '暂无简介'}</p>
            <div className="row wrap mt12" style={{ gap: 8 }}>
              <span className="tag-chip"><GraduationCap size={13} />{course.grade || '全学段'}</span>
              <span className="tag-chip"><Star size={13} />{diffLabel(course.difficulty)}</span>
              <span className="tag-chip"><ListChecks size={13} />{lessons.length} 课时</span>
              <span className="tag-chip"><Clock size={13} />共约 {totalMinutes} 分钟</span>
              <span className="tag-chip" style={{ color: 'var(--primary-d)', background: 'var(--primary-l)', borderColor: 'transparent' }}><Sparkles size={13} />预计消耗 {fmtNum(totalPoints)} 积分</span>
            </div>
            {tags.length ? <div className="row wrap mt12" style={{ gap: 6 }}>{tags.map((t) => <span key={t} className="tag-chip">#{t}</span>)}</div> : null}
            <div className="small muted" style={{ marginTop: 12 }}>最后更新 {fmtTime(course.updated_at || course.created_at)}{course.owner_name ? ` · 负责老师 ${course.owner_name}` : ''}{course.teacher_id && course.teacher_name ? ` · 授课老师 ${course.teacher_name}` : ''}</div>
          </div>
        </div>
      </div>

      {!editable ? (
        <div className="notice info mb16"><Info size={15} /><span>{!canDuplicate ? '当前账号只有课程查看权限，不能新增、修改、复制或删除课程。' : course.source === 'school' ? '该课程属于其他机构，只能查看课程内容。' : '官方课程与课程广场课程为只读内容。复制到本校课程库后，才可以编辑独立的本校副本。'}</span></div>
      ) : (
        <div className="notice ok mb16"><CheckCircle2 size={15} /><span>你正在管理这门课程：可以新增和编辑课时，为每个课时维护素材（课件、代码、视频、链接等）与提示词卡片，并在编辑完成后发布课程。</span></div>
      )}

      <div className="row between wrap mb12"><div><h3 style={{ fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}><Layers size={17} color="var(--primary)" />课程大纲 <span className="small muted" style={{ fontWeight: 400 }}>· {lessons.length} 个课时</span></h3><div className="small muted" style={{ marginTop: 3 }}>点击课时展开查看素材、提示词与示例作品</div></div>{editable ? <Button icon={Plus} onClick={() => openLesson('add')}>新增课时</Button> : null}</div>

      {lessons.length === 0 ? <div className="card"><EmptyState icon={ListChecks} title="还没有课时" desc={editable ? '添加第一个课时：给它起个名字，写上学习目标与时长，再补充课件和提示词卡片。' : '这门课程暂时还没有公开的课时内容。'} action={editable ? <Button icon={Plus} onClick={() => openLesson('add')}>新增第一个课时</Button> : undefined} /></div> : (
        <div className="stack" style={{ gap: 10 }}>
          {lessons.map((l, i) => {
            const open = expanded === l.id; const assets = l.assets || []; const prompts = l.prompts || []; const examples = l.examples || [];
            return (
              <div key={l.id} className="card pad-0" style={{ overflow: 'hidden' }}>
                <div className="row between" style={{ padding: '13px 16px', cursor: 'pointer', gap: 10 }} onClick={() => setExpanded(open ? null : l.id)}>
                  <div className="row" style={{ gap: 12, minWidth: 0 }}>
                    <div style={{ width: 34, height: 34, borderRadius: 10, background: 'var(--primary-l)', color: 'var(--primary-d)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 13, flex: '0 0 auto' }}>{String(i + 1).padStart(2, '0')}</div>
                    <div style={{ minWidth: 0 }}><div className="row wrap" style={{ gap: 8 }}><b style={{ fontSize: 14.5 }}>{l.title}</b>{l.status && l.status !== 'published' ? <Badge tone="gray">{statusLabel(l.status)}</Badge> : null}{l.override ? <Badge tone="blue">已定制</Badge> : null}</div><div className="row wrap small muted" style={{ gap: 10, marginTop: 3 }}><span><Clock size={12} style={{ verticalAlign: -1 }} /> {l.minutes || 0} 分钟</span><span><Sparkles size={12} style={{ verticalAlign: -1 }} /> 预计 {fmtNum(l.points_estimate || 0)} 积分</span><span><FileText size={12} style={{ verticalAlign: -1 }} /> {assets.length} 个素材</span><span><MessageSquareText size={12} style={{ verticalAlign: -1 }} /> {prompts.length} 条提示词</span>{l.summary ? <span className="ellipsis" style={{ maxWidth: 360 }}>{l.summary}</span> : null}</div></div>
                  </div>
                  <div className="row" style={{ flex: '0 0 auto' }} onClick={(e) => e.stopPropagation()}>
                    {editable ? (
                      <>
                        <button type="button" className="icon-btn" title="编辑课时" onClick={() => openLesson('edit', l)}><Pencil size={15} /></button>
                        <button type="button" className="icon-btn" title="删除课时" onClick={() => removeLesson(l)}><Trash2 size={15} /></button>
                      </>
                    ) : null}
                    <button type="button" className="icon-btn" title={open ? '收起' : '展开'} onClick={() => setExpanded(open ? null : l.id)}>{open ? <ChevronRight size={16} style={{ transform: 'rotate(90deg)' }} /> : <ChevronRight size={16} />}</button>
                  </div>
                </div>
                {open ? (
                  <div style={{ borderTop: '1px solid var(--line)', padding: '14px 16px 18px', background: '#fbfbfe' }}>
                    {l.summary ? <div className="small" style={{ lineHeight: 1.8, color: 'var(--ink-2)', marginBottom: 12 }}>{l.summary}</div> : null}
                    <div className="grid g2" style={{ alignItems: 'start', gap: 14 }}>
                      <div style={{ minWidth: 0 }}>
                        <div className="row between mb8"><b className="small" style={{ color: 'var(--ink)' }}><Paperclip size={14} style={{ verticalAlign: -2 }} /> 课时素材（{assets.length}）</b>{editable ? <Button variant="soft" size="sm" icon={Plus} onClick={() => openAsset(l)}>添加说明/链接</Button> : null}{editable?<Button variant="soft" size="sm" icon={Upload} onClick={()=>setUploadLesson(l)}>上传真实附件</Button>:null}</div>
                        {assets.length === 0 ? <div className="small muted" style={{ padding: '10px 0' }}>还没有素材。{editable ? '可上传真实 PPTX、PDF、视频、图片，或添加说明/链接。' : ''}</div> : (
                          <div className="stack" style={{ gap: 8 }}>
                            {assets.map((a) => { const Ico = assetIcon(a.kind); return (
                              <div key={a.id} className="row between" style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 12, padding: '9px 11px', gap: 8 }}>
                                <div className="row" style={{ gap: 9, minWidth: 0 }}><div className="stat-ico purple" style={{ width: 30, height: 30, borderRadius: 9 }}><Ico size={15} /></div><div style={{ minWidth: 0 }}><div className="row wrap" style={{ gap: 6 }}><b className="small">{a.title}</b><Badge tone="gray">{GROUP_LABEL[a.group || a.group_name] || a.group || a.group_name || '素材'}{a.kind ? ` · ${a.kind}` : ''}</Badge></div><div className="small muted ellipsis" style={{ maxWidth: 330 }}>{a.attachment?'实际文件已托管':a.managed_unavailable?'实际文件当前不可用':a.legacy_path_present?'历史资源路径未托管，需上传原件':a.content||a.url||'（无链接与正文）'}</div>{a.attachment&&<CourseAttachmentActions scope={scope} asset={a} editable={editable} siblings={assets} onChange={()=>cr.reload(true)}/>}</div></div>
                                {editable ? <div className="row" style={{ flex: '0 0 auto' }}><button type="button" className="icon-btn" title="编辑素材" onClick={() => openAsset(l, a)}><Pencil size={14} /></button><button type="button" className="icon-btn" title="删除素材" onClick={() => removeAsset(a)}><Trash2 size={14} /></button></div> : null}
                              </div>
                            ); })}
                          </div>
                        )}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div className="row between mb8"><b className="small" style={{ color: 'var(--ink)' }}><MessageSquareText size={14} style={{ verticalAlign: -2 }} /> 提示词卡片（{prompts.length}）</b>{editable ? <Button variant="soft" size="sm" icon={Plus} onClick={() => openPrompt(l)}>添加提示词</Button> : null}</div>
                        {prompts.length === 0 ? <div className="small muted" style={{ padding: '10px 0' }}>还没有提示词卡片。{editable ? '把课堂上引导孩子思考的提问写进来，学员端上课时会用到。' : ''}</div> : (
                          <div className="stack" style={{ gap: 8 }}>
                            {prompts.map((p) => (
                              <div key={p.id} style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 12, padding: '9px 11px' }}>
                                <div className="row between" style={{ gap: 8 }}><div className="row wrap" style={{ gap: 6 }}><b className="small">{p.title}</b>{p.category ? <Badge tone="purple">{p.category}</Badge> : null}</div>{editable ? <div className="row" style={{ flex: '0 0 auto' }}><button type="button" className="icon-btn" title="编辑提示词" onClick={() => openPrompt(l, p)}><Pencil size={14} /></button><button type="button" className="icon-btn" title="删除提示词" onClick={() => removePrompt(p)}><Trash2 size={14} /></button></div> : null}</div>
                                <div className="small" style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7, marginTop: 6, color: 'var(--ink-2)' }}>{p.body}</div>
                                {p.summary ? <div className="small muted" style={{ marginTop: 5 }}>说明：{p.summary}</div> : null}
                              </div>
                            ))}
                          </div>
                        )}
                        {examples.length ? (
                          <>
                            <div className="small" style={{ margin: '14px 0 8px', fontWeight: 600 }}><Award size={14} style={{ verticalAlign: -2 }} /> 示例作品（{examples.length}）</div>
                            <div className="row wrap" style={{ gap: 8 }}>{examples.map((ex) => <div key={ex.id} className="row" style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 10, padding: '6px 10px', gap: 6 }}><div style={{ width: 34, height: 26, borderRadius: 6, overflow: 'hidden', background: 'linear-gradient(135deg,#8b7bff,#5a4bd8)', flex: '0 0 auto' }}>{ex.cover ? <img src={ex.cover} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}</div><span className="small">{ex.title || `作品 #${ex.work_id}`}</span></div>)}</div>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* 编辑课程信息 */}
      <Modal open={infoOpen} title="编辑课程信息" onClose={() => setInfoOpen(false)} width={580}
        footer={<><Button variant="outline" onClick={() => setInfoOpen(false)}>取消</Button><Button loading={infoBusy} icon={Save} onClick={saveInfo}>保存课程信息</Button></>}>
        {infoErr ? <div className="login-err">{infoErr}</div> : null}
        <div className="form-grid">
          <Field label="课程名称" required className="span2"><Input value={info.title || ''} onChange={(e) => setInfo((s) => ({ ...s, title: e.target.value }))} /></Field>
          <Field label="课程简介" className="span2"><Textarea rows={3} value={info.description || ''} onChange={(e) => setInfo((s) => ({ ...s, description: e.target.value }))} /></Field>
          <Field label="适合学段"><Select value={info.grade || ''} onChange={(e) => setInfo((s) => ({ ...s, grade: e.target.value }))} placeholder="不限" options={['小学低年级', '小学高年级', '初中', '高中', '全学段'].map((x) => ({ value: x, label: x }))} /></Field>
          <Field label="难度"><Select value={info.difficulty || 'easy'} onChange={(e) => setInfo((s) => ({ ...s, difficulty: e.target.value }))} options={[{ value: 'easy', label: '入门' }, { value: 'medium', label: '进阶' }, { value: 'hard', label: '挑战' }]} /></Field>
          <Field label="标签" hint="用逗号分隔" className="span2"><Input value={info.tags || ''} onChange={(e) => setInfo((s) => ({ ...s, tags: e.target.value }))} placeholder="micro:bit, 传感器, 创意造物" /></Field>
          <Field label="封面图片地址（可选）" hint="留空则使用系统生成的渐变色封面；支持 https:// 或站内 / 开头的路径" className="span2"><Input value={info.cover || ''} onChange={(e) => setInfo((s) => ({ ...s, cover: e.target.value }))} placeholder="https://… 或留空" /></Field>
        </div>
      </Modal>

      {/* 新增/编辑课时 */}
      <Modal open={!!lessonModal} title={lessonModal?.mode === 'add' ? '新增课时' : '编辑课时'} onClose={() => setLessonModal(null)} width={540}
        footer={<><Button variant="outline" onClick={() => setLessonModal(null)}>取消</Button><Button loading={lessonBusy} icon={Save} onClick={saveLesson}>{lessonModal?.mode === 'add' ? '添加课时' : '保存课时'}</Button></>}>
        {lessonErr ? <div className="login-err">{lessonErr}</div> : null}
        <div className="form-grid">
          <Field label="课时标题" required className="span2"><Input value={lessonForm.title || ''} onChange={(e) => setLessonForm((s) => ({ ...s, title: e.target.value }))} placeholder="如：第一课 · 点亮第 1 颗 RGB 灯" autoFocus /></Field>
          <Field label="学习目标 / 简介" className="span2"><Textarea rows={3} value={lessonForm.summary || ''} onChange={(e) => setLessonForm((s) => ({ ...s, summary: e.target.value }))} placeholder="这节课孩子将认识什么、完成什么？" /></Field>
          <Field label="建议时长（分钟）"><Input type="number" min={0} value={lessonForm.minutes ?? 45} onChange={(e) => setLessonForm((s) => ({ ...s, minutes: e.target.value }))} /></Field>
          <Field label="预计消耗积分" hint="用于教师与机构了解课堂用量"><Input type="number" min={0} value={lessonForm.points_estimate ?? 100} onChange={(e) => setLessonForm((s) => ({ ...s, points_estimate: e.target.value }))} /></Field>
          {lessonModal?.mode === 'edit' ? <Field label="课时状态" className="span2"><Select value={lessonForm.status || 'published'} onChange={(e) => setLessonForm((s) => ({ ...s, status: e.target.value }))} options={[{ value: 'published', label: '已发布（学生可见）' }, { value: 'draft', label: '草稿' }, { value: 'hidden', label: '隐藏' }]} /></Field> : null}
        </div>
        {lessonModal?.mode === 'add' ? <div className="small muted mt12">添加后可立即为此课时添加素材与提示词卡片。</div> : null}
      </Modal>

      {uploadLesson&&<CourseFileUpload key={uploadLesson.id} scope={scope} lesson={uploadLesson} onClose={()=>setUploadLesson(null)} onUploaded={()=>{toast.success('真实附件已上传并通过完整性校验');setUploadLesson(null);void cr.reload(true);}}/>}
      {/* 新增/编辑素材 */}
      <Modal open={!!assetModal} title={assetModal?.asset ? '编辑素材' : '添加课时素材'} onClose={() => setAssetModal(null)} width={580}
        footer={<><Button variant="outline" onClick={() => setAssetModal(null)}>取消</Button><Button loading={assetBusy} icon={Save} onClick={saveAsset}>{assetModal?.asset ? '保存素材' : '添加素材'}</Button></>}>
        {assetErr ? <div className="login-err">{assetErr}</div> : null}
        <div className="form-grid">
          <Field label="素材标题" required className="span2"><Input value={assetForm.title || ''} onChange={(e) => setAssetForm((s) => ({ ...s, title: e.target.value }))} placeholder="如：课堂演示课件 / 点亮 LED 示例代码" autoFocus /></Field>
          <Field label="分组" hint="如 slides（课件）、code（代码）、video、image、link；可自定义"><Input value={assetForm.group || ''} onChange={(e) => setAssetForm((s) => ({ ...s, group: e.target.value }))} placeholder="slides" /></Field>
          {!assetModal?.asset?.attachment&&!assetModal?.asset?.managed_unavailable&&<>
          <Field label="类型 kind" hint="如 ppt / pdf / python / video / link"><Input value={assetForm.kind || ''} onChange={(e) => setAssetForm((s) => ({ ...s, kind: e.target.value }))} placeholder="pdf" /></Field>
          <Field label="外部 / 站内链接（可选）" className="span2"><Input value={assetForm.url || ''} onChange={(e) => setAssetForm((s) => ({ ...s, url: e.target.value }))} placeholder="https://… 或留空" /></Field>
          {assetModal?.asset?.legacy_path_present&&<div className="notice info span2">历史路径未托管，不是可下载附件。请使用「上传真实附件」上传原件。</div>}
          <Field label="正文 / 说明 / 代码内容（可选）" className="span2"><Textarea rows={5} value={assetForm.content || ''} onChange={(e) => setAssetForm((s) => ({ ...s, content: e.target.value }))} placeholder="可以粘贴示例代码、操作说明或素材备注；课堂中会展示在素材卡片上" /></Field>
          </>}
          <Field label="排序"><Input type="number" value={assetForm.sort ?? 1} onChange={(e) => setAssetForm((s) => ({ ...s, sort: e.target.value }))} /></Field>
        </div>
      </Modal>

      {/* 新增/编辑提示词 */}
      <Modal open={!!promptModal} title={promptModal?.prompt ? '编辑提示词卡片' : '添加提示词卡片'} onClose={() => setPromptModal(null)} width={600}
        footer={<><Button variant="outline" onClick={() => setPromptModal(null)}>取消</Button><Button loading={promptBusy} icon={Save} onClick={savePrompt}>{promptModal?.prompt ? '保存提示词' : '添加提示词'}</Button></>}>
        {promptErr ? <div className="login-err">{promptErr}</div> : null}
        <div className="form-grid">
          <Field label="卡片标题" required><Input value={promptForm.title || ''} onChange={(e) => setPromptForm((s) => ({ ...s, title: e.target.value }))} placeholder="如：让 LED 灯闪起来" autoFocus /></Field>
          <Field label="分类（可选）" hint="如 基础 / 进阶 / 创意"><Input value={promptForm.category || ''} onChange={(e) => setPromptForm((s) => ({ ...s, category: e.target.value }))} placeholder="基础" /></Field>
          <Field label="提示词正文" required className="span2" hint="可以直接复制到桌面端 AI 对话框中的完整描述"><Textarea rows={6} value={promptForm.body || ''} onChange={(e) => setPromptForm((s) => ({ ...s, body: e.target.value }))} placeholder="用 micro:bit 写一个程序：让板子上的 LED 灯每隔 500 毫秒闪烁一次，并在屏幕上显示一个笑脸。" /></Field>
          <Field label="使用说明（可选）" className="span2"><Textarea rows={2} value={promptForm.summary || ''} onChange={(e) => setPromptForm((s) => ({ ...s, summary: e.target.value }))} placeholder="适合在什么环节使用？可以怎么引导孩子修改它？" /></Field>
          <Field label="排序"><Input type="number" value={promptForm.sort ?? 1} onChange={(e) => setPromptForm((s) => ({ ...s, sort: e.target.value }))} /></Field>
        </div>
      </Modal>

      {/* 平台广场审核 */}
      <Modal open={!!review} title={review === 'approve' ? '通过课程广场申请' : '驳回课程广场申请'} onClose={() => setReview(null)} width={460}
        footer={<><Button variant="outline" onClick={() => setReview(null)}>取消</Button><Button variant={review === 'approve' ? 'success' : 'danger'} loading={reviewBusy} onClick={submitReview}>{review === 'approve' ? '确认通过并上架' : '确认驳回'}</Button></>}>
        <div className="pay-order-box"><div><div className="po-k">课程</div><div className="po-v">{course.title}</div></div><div><div className="po-k">来源机构</div><div className="po-v">{course.org_name || '—'}</div></div></div>
        <Field label={review === 'approve' ? '审核备注（可选）' : '驳回原因（会展示给提交机构）'} className="mt12"><Textarea rows={3} value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder={review === 'approve' ? '内容质量不错，同意上架。' : '请补充课时素材后再提交。'} /></Field>
      </Modal>
    </>
  );
}

/* ============================================================
   机构端课程详情 / 平台端复用包装
============================================================ */
export function OrgCourseDetail() {
  const { id } = useParams();
  return <CourseEditor key={id} courseId={id} scope="org" backTo="/org/courses" />;
}

/* ============================================================
   课程学习页（机构端 / 本地学习记录）
============================================================ */
export function OrgCourseReader({ mode = 'learn' }) {
  const { id } = useParams(); const nav = useNavigate(); const toast = useToast(); const {user}=useAuth();
  const cr = useAsync(() => api(`/org/courses/${id}`), [id]);
  const course = cr.data; const lessons = course?.lessons || [];
  const [cur, setCur] = useState(0);
  const [doneMap, setDoneMap] = useState({});
  const storageKey = brandStorageKey(`kaka_learned_${id}`);
  useEffect(() => { try { const raw = localStorage.getItem(storageKey); setDoneMap(raw ? JSON.parse(raw) || {} : {}); } catch { setDoneMap({}); } }, [storageKey]);
  useEffect(() => { if (cur >= lessons.length) setCur(0); }, [lessons.length, cur]);
  const toggleDone = (lid) => {
    setDoneMap((m) => {
      const next = { ...m, [lid]: !m[lid] };
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* 忽略本地存储失败 */ }
      return next;
    });
  };
  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); toast.success('提示词已复制到剪贴板'); }
    catch { toast.info('浏览器未允许访问剪贴板，请手动选中复制'); }
  };
  if (cr.loading && !course) return <Loading text="正在打开课程…" />;
  if (!course) return <EmptyState icon={AlertTriangle} title="课程不存在或尚未发布" desc={cr.error?.message || '可能已被下架，请返回课程中心重新选择。'} action={<Button onClick={() => nav('/org/courses')}>返回课程中心</Button>} />;
  const lesson = lessons[cur] || null;
  const doneCount = lessons.filter((l) => doneMap[l.id]).length;
  const pct = lessons.length ? Math.round((doneCount / lessons.length) * 100) : 0;
  const assets = lesson?.assets || []; const prompts = lesson?.prompts || []; const examples = lesson?.examples || [];
  const groupLabel = (g) => ({ slides: '课件', code: '代码', video: '视频', image: '图片', audio: '音频', pdf: '文档', link: '链接', other: '其他' }[g] || g || '素材');
  const assetIcon = (kind) => { const k = String(kind || '').toLowerCase(); if (k.includes('code') || k.includes('python') || k.includes('源码')) return Code2; if (k.includes('image') || k.includes('图')) return ImageIcon; if (k.includes('video') || k.includes('视')) return Video; if (k.includes('audio') || k.includes('音')) return Music; if (k.includes('link') || k.includes('链')) return Link2; if (k.includes('pdf') || k.includes('slide') || k.includes('ppt') || k.includes('文档')) return FileText; return Paperclip; };
  return (
    <>
      <div className="row between wrap mb12" style={{ gap: 8 }}>
        <div className="row wrap" style={{ gap: 6 }}>
          <Button variant="ghost" size="sm" icon={ChevronLeft} onClick={() => nav('/org/courses')}>返回课程中心</Button>
          {canEditCourse(user,course,'org') && mode !== 'library' ? <Button variant="ghost" size="sm" icon={Pencil} onClick={() => nav(`/org/courses/${course.id}`)}>编辑课程</Button> : null}
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          {lessons.length ? <span className="tag-chip"><Sparkles size={13} />本课预计共消耗 {fmtNum(lessons.reduce((s, l) => s + Number(l.points_estimate || 0), 0))} 积分</span> : null}
          <Badge tone={pct === 100 ? 'green' : 'purple'}><CheckCircle2 size={12} />已掌握 {doneCount} / {lessons.length} 节</Badge>
        </div>
      </div>
      <div className="reader">
        <div className="card reader-nav">
          <div style={{ marginBottom: 12 }}>
            <div className="small muted" style={{ fontWeight: 600, letterSpacing: 1 }}>{mode === 'library' ? '课程阅读' : '课堂学习'}</div>
            <div style={{ fontWeight: 800, fontSize: 15, marginTop: 4, lineHeight: 1.5 }}>{course.title}</div>
            <div className="small muted" style={{ marginTop: 4 }}>{lessons.length} 课时 · 约 {lessons.reduce((s, l) => s + Number(l.minutes || 0), 0)} 分钟</div>
          </div>
          <div className="row between small mb8"><span className="muted">我的掌握进度</span><b>{pct}%</b></div>
          <div className="meter mb12"><i style={{ width: `${pct}%` }} /></div>
          {lessons.length === 0 ? <div className="small muted">暂无课时</div> : lessons.map((l, i) => (
            <button key={l.id} type="button" className={`reader-lesson ${cur === i ? 'active' : ''}`} onClick={() => setCur(i)}>
              {doneMap[l.id] ? <CheckCircle2 size={15} color="var(--green)" style={{ marginTop: 2, flex: '0 0 auto' }} /> : <span className="n">{String(i + 1).padStart(2, '0')}</span>}
              <span style={{ flex: 1 }}>{l.title}<span style={{ display: 'block', fontWeight: 400, fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>{l.minutes || 0} 分钟 · 预计 {fmtNum(l.points_estimate || 0)} 积分</span></span>
            </button>
          ))}
          <div className="divider" />
          <div className="small muted" style={{ lineHeight: 1.7 }}>进度只保存在这台设备的浏览器中，换设备后不会同步；老师端不会看到这里的「已掌握」标记。</div>
        </div>
        <div className="reader-content">
          {lesson ? (
            <>
              <div className="row wrap mb10" style={{ gap: 6 }}><Badge tone="purple">第 {cur + 1} / {lessons.length} 课时</Badge><span className="tag-chip"><Clock size={12} />建议 {lesson.minutes || 0} 分钟</span><span className="tag-chip" style={{ color: 'var(--primary-d)', background: 'var(--primary-l)', borderColor: 'transparent' }}><Sparkles size={12} />预计消耗 {fmtNum(lesson.points_estimate || 0)} 积分</span>{doneMap[lesson.id] ? <Badge tone="green"><CheckCircle2 size={12} />已掌握</Badge> : null}</div>
              <h2 style={{ fontSize: 23, lineHeight: 1.4 }}>{lesson.title}</h2>
              {lesson.summary ? <div className="small muted" style={{ marginTop: 8, lineHeight: 1.8 }}>{lesson.summary}</div> : null}
              <div className="divider" />

              <h3 style={{ fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}><Paperclip size={16} color="var(--primary)" />学习素材 <span className="small muted" style={{ fontWeight: 400 }}>· {assets.length} 项</span></h3>
              {assets.length === 0 ? <div className="small muted mt8">本节课暂无素材，跟着老师的讲解与提示词卡片一起动手试试吧。</div> : (
                <div className="stack mt12" style={{ gap: 10 }}>
                  {assets.map((a) => { const Ico = assetIcon(a.kind); const link = a.url && /^https?:\/\//.test(a.url) ? a.url : null; return (
                    <div key={a.id} style={{ border: '1px solid var(--line)', borderRadius: 14, padding: '12px 14px', background: '#fcfcff' }}>
                      <div className="row between" style={{ gap: 10 }}>
                        <div className="row" style={{ gap: 10 }}><div className="stat-ico purple" style={{ width: 34, height: 34, borderRadius: 10 }}><Ico size={17} /></div><div><b style={{ fontSize: 14 }}>{a.title}</b><div className="small muted">{groupLabel(a.group || a.group_name)}{a.kind ? ` · ${a.kind}` : ''}{a.file_path ? ` · ${a.file_path}` : ''}</div></div></div>
                        {link ? <a href={link} target="_blank" rel="noreferrer" className="btn outline sm" style={{ textDecoration: 'none' }}><ArrowUpRight size={14} />打开链接</a> : null}
                      </div>
                      {a.attachment&&<CourseAttachmentActions scope="org" asset={a}/>}{a.legacy_path_present&&!a.attachment&&<p className="small muted">历史路径未托管，暂无可下载原件。</p>}{a.managed_unavailable&&<p className="small muted">附件当前不可用，请联系课程管理员。</p>}
                      {a.content ? <div className="rich-text" style={{ marginTop: 10, whiteSpace: 'pre-wrap', background: '#fff', border: '1px solid var(--line)', borderRadius: 10, padding: '10px 12px', fontSize: 13, lineHeight: 1.8 }}>{a.content}</div> : null}
                    </div>
                  ); })}
                </div>
              )}

              <div className="divider" />
              <h3 style={{ fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}><MessageSquareText size={16} color="var(--primary)" />提示词卡片 <span className="small muted" style={{ fontWeight: 400 }}>· {prompts.length} 条</span></h3>
              {prompts.length === 0 ? <div className="small muted mt8">本节课暂无提示词卡片。可以试着用自己的话向{brand.persona}描述你想做的作品。</div> : (
                <div className="stack mt12" style={{ gap: 10 }}>
                  {prompts.map((p) => (
                    <div key={p.id} className="prompt-card">
                      <div className="row between" style={{ gap: 8 }}><div className="row wrap" style={{ gap: 6 }}><b style={{ fontSize: 14 }}>{p.title}</b>{p.category ? <Badge tone="purple">{p.category}</Badge> : null}</div><Button variant="soft" size="sm" icon={Copy} onClick={() => copyText(p.body)}>复制提示词</Button></div>
                      <div className="pt-body" style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{p.body}</div>
                      {p.summary ? <div className="small muted" style={{ marginTop: 8 }}><Lightbulb size={13} style={{ verticalAlign: -2 }} /> {p.summary}</div> : null}
                    </div>
                  ))}
                </div>
              )}

              {examples.length ? (
                <>
                  <div className="divider" />
                  <h3 style={{ fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}><Award size={16} color="var(--orange)" />示例作品 <span className="small muted" style={{ fontWeight: 400 }}>· {examples.length} 件</span></h3>
                  <div className="grid g3 mt12" style={{ gap: 10 }}>
                    {examples.map((ex) => (
                      <div key={ex.id} style={{ border: '1px solid var(--line)', borderRadius: 14, overflow: 'hidden', background: '#fff' }}>
                        <div style={{ height: 90, background: 'linear-gradient(135deg,#6c5ce7,#a29bfe)', position: 'relative' }}>{ex.cover ? <img src={ex.cover} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}</div>
                        <div style={{ padding: '8px 10px' }}><div className="small" style={{ fontWeight: 600 }}>{ex.title || `作品 #${ex.work_id}`}</div><div className="small muted" style={{ marginTop: 2 }}>来自同学的创意参考</div></div>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}

              <div className="divider" />
              <div className="row between wrap" style={{ gap: 10 }}>
                <div className="row wrap">
                  <Button variant="outline" icon={ChevronLeft} disabled={cur <= 0} onClick={() => setCur((i) => Math.max(0, i - 1))}>上一课</Button>
                  <Button variant="outline" disabled={cur >= lessons.length - 1} onClick={() => setCur((i) => Math.min(lessons.length - 1, i + 1))}>下一课 <ChevronRight size={15} /></Button>
                </div>
                <Button variant={doneMap[lesson.id] ? 'soft' : 'primary'} icon={doneMap[lesson.id] ? CheckCircle2 : Circle} onClick={() => toggleDone(lesson.id)}>{doneMap[lesson.id] ? '已掌握（点击取消）' : '我学会啦，标记已掌握'}</Button>
              </div>
              {doneMap[lesson.id] && cur < lessons.length - 1 ? <div className="notice ok mt12"><Sparkles size={15} /><span>太棒了！点击「下一课」继续下一段创作旅程。</span></div> : null}
            </>
          ) : <EmptyState icon={BookOpen} title="这门课程还没有课时" desc="老师还没有为课程添加内容，去其他课程看看吧。" action={<Button onClick={() => nav('/org/courses')}>返回课程中心</Button>} />}
        </div>
      </div>
    </>
  );
}
