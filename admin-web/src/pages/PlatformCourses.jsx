import { canDuplicateCourse } from '../permissions.js';
import { useAuth } from '../api.js';
// 平台管理端 · 课程 / 课程广场审核 / 师资培训 / 官方连接器（原创本地实现）
import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  BookOpen, Plus, Pencil, Trash2, Copy, RefreshCw, Layers, Clock, CheckCircle2, XCircle, Globe2, ShieldCheck,
  GraduationCap, ArrowLeft, Save, Eye, ListChecks, AlertTriangle, Sparkles, Search, ExternalLink, Wrench, Plug,
  Server, PlayCircle, FileText, BadgeCheck, CircleDollarSign, ChevronRight, Timer, Send,
} from 'lucide-react';
import { api, fmtTime, fmtDate, fmtNum } from './platformCommon.jsx';
import { useAsync } from './OrgPages.jsx';
import {
  PageHeader, StatCard, Badge, Button, Modal, Field, Input, Textarea, Select, SearchBox, EmptyState, Loading,
  DataTable, useToast, useConfirm, StatusBadge, Switch, Tabs,
} from '../components.jsx';
import { CourseCover, CourseEditor, SOURCE_META } from './OrgCourses.jsx';
import { useOrgs, OrgName, OrgSelectOptions } from './platformCommon.jsx';

const SRC_LABEL = { official: '官方课程', school: '机构课程', plaza: '课程广场' };
const DIFF_TEXT = { easy: '入门', medium: '进阶', hard: '挑战', advanced: '挑战', beginner: '入门', intermediate: '进阶', expert: '挑战' };
const PLAZA_STATUS = { none: { label: '未申请', tone: 'gray' }, pending: { label: '待审核', tone: 'amber' }, approved: { label: '已上架', tone: 'green' }, rejected: { label: '已驳回', tone: 'red' } };
const tagsOf = (c) => { try { const t = c.tags; return Array.isArray(t) ? t : JSON.parse(t || '[]'); } catch { return []; } };

/* ============================================================
   课程管理
============================================================ */
export function SuperCourses() {
  const {user}=useAuth();const manage=canDuplicateCourse(user,'platform');
  const nav = useNavigate(); const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(() => api('/admin/courses?page_size=100'), []);
  const { orgMap } = useOrgs();
  const [search, setSearch] = useState(''); const [source, setSource] = useState(''); const [status, setStatus] = useState('');
  const [createOpen, setCreateOpen] = useState(false); const [form, setForm] = useState({ title: '', description: '', grade: '', difficulty: 'easy', source: 'official', org_id: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [duping, setDuping] = useState(null);
  const all = q.data || [];
  const rows = useMemo(() => (Array.isArray(all) ? all : []).filter((c) => {
    if (source && c.source !== source) return false;
    if (status && c.status !== status) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${c.title || ''}${c.description || ''}${tagsOf(c).join(' ')}`.toLowerCase().includes(k); }
    return true;
  }), [all, source, status, search]);
  const stats = useMemo(() => {
    const arr = Array.isArray(all) ? all : [];
    return { total: arr.length, official: arr.filter((c) => c.source === 'official').length, published: arr.filter((c) => c.status === 'published').length, lessons: arr.reduce((s, c) => s + Number(c.lesson_count || 0), 0), school: arr.filter((c) => c.source === 'school').length };
  }, [all]);
  const openCreate = () => { if(!manage)return;setErr(''); setForm({ title: '', description: '', grade: '', difficulty: 'easy', source: 'official', org_id: '' }); setCreateOpen(true); };
  const create = async () => {
    if(!manage)return;
    setErr('');
    if (!form.title.trim()) { setErr('请填写课程名称'); return; }
    setBusy(true);
    try {
      const body = { title: form.title.trim(), description: form.description || '', grade: form.grade || '', difficulty: form.difficulty || 'easy', tags: [], status: 'draft', source: 'official' };
      const r = await api('/admin/courses', { method: 'POST', body });
      toast.success('课程已创建，现在可以添加课时与素材'); setCreateOpen(false); nav(`/admin/courses/${r.data.id}`);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const duplicate = async (c) => {
    if(!manage)return;
    setDuping(c.id);
    try { const r = await api(`/admin/courses/${c.id}/duplicate`, { method: 'POST', body: {} }); toast.success(`已复制为「${r.data.title}」`); await q.reload(true); }
    catch (e) { toast.error(e); } finally { setDuping(null); }
  };
  const remove = async (c) => {
    if(!manage)return;
    const ok = await confirm({ title: '删除课程', danger: true, okText: '确认删除', message: `删除「${c.title}」会同时移除其全部 ${fmtNum(c.lesson_count)} 个课时、素材和提示词，且不可恢复。已上架到课程广场的课程也将被一并移除。` });
    if (!ok) return;
    try { await api(`/admin/courses/${c.id}`, { method: 'DELETE' }); toast.success('课程已删除'); await q.reload(true); } catch (e) { toast.error(e); }
  };
  return (
    <>
      <PageHeader title="课程管理" icon={BookOpen} sub="管理平台官方课程与机构提交的全部课程：编辑内容、发布上下架、复制课程，或查看课程广场上架状态。"
        actions={<><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>{manage?<Button icon={Plus} onClick={openCreate}>新建课程</Button>:null}</>} />
      <div className="grid g4 mb16">
        <StatCard label="课程总数" value={fmtNum(stats.total)} icon={BookOpen} tone="purple" hint={`官方 ${stats.official} 门 · 机构 ${stats.school} 门`} />
        <StatCard label="已发布" value={fmtNum(stats.published)} icon={CheckCircle2} tone="green" hint={`草稿 / 下架 ${stats.total - stats.published} 门`} />
        <StatCard label="课时总数" value={fmtNum(stats.lessons)} icon={Layers} tone="blue" hint="所有课程的课时合计" />
        <StatCard label="课程广场" value={fmtNum((Array.isArray(all) ? all : []).filter((c) => c.plaza_status === 'approved').length)} icon={Globe2} tone="pink" hint={`待审核 ${(Array.isArray(all) ? all : []).filter((c) => c.plaza_status === 'pending').length} 门`} />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索课程名称、简介或标签…" width={250} />
          <Select value={source} onChange={(e) => setSource(e.target.value)} placeholder="全部来源" options={[{ value: 'official', label: '官方课程' }, { value: 'school', label: '机构课程' }, { value: 'plaza', label: '课程广场' }]} style={{ width: 'auto', minWidth: 130 }} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }, { value: 'hidden', label: '已隐藏' }]} style={{ width: 'auto', minWidth: 120 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 门课程</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载课程…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载课程失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : rows.length === 0 ? (
          <EmptyState icon={BookOpen} title={all.length === 0 ? '还没有课程' : '没有符合条件的课程'} desc={all.length === 0 ? '点击右上角「新建课程」，创建第一门官方课程。' : '调整搜索关键词或筛选条件后再试。'} action={all.length === 0 && manage ? <Button icon={Plus} onClick={openCreate}>新建课程</Button> : null} />
        ) : (
          <div className="grid g3" style={{ padding: 16, gap: 16 }}>
            {rows.map((c) => {
              const ps = PLAZA_STATUS[c.plaza_status] || PLAZA_STATUS.none; const sm = SOURCE_META[c.source] || SOURCE_META.official;
              return (
                <div key={c.id} className="work-card" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--line)', borderRadius: 18, background: '#fff' }}>
                  <Link to={`/admin/courses/${c.id}`} style={{ textDecoration: 'none', color: 'inherit' }}><CourseCover course={c} /></Link>
                  <div style={{ padding: 15, display: 'flex', flexDirection: 'column', gap: 9, flex: 1 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <Badge tone={sm.tone}><sm.icon size={12} />{sm.label}</Badge>
                      <StatusBadge status={c.status} label={c.status === 'published' ? '已发布' : c.status === 'draft' ? '草稿' : c.status === 'hidden' ? '已隐藏' : c.status} />
                      {c.plaza_status && c.plaza_status !== 'none' ? <Badge tone={ps.tone}><Globe2 size={11} />{ps.label}</Badge> : null}
                    </div>
                    <Link to={`/admin/courses/${c.id}`} style={{ textDecoration: 'none', color: 'inherit' }}><div style={{ fontWeight: 800, fontSize: 15.5, lineHeight: 1.45 }}>{c.title}</div></Link>
                    <div className="small muted" style={{ lineHeight: 1.65, minHeight: 36, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{c.description || '暂无课程简介'}</div>
                    <div className="row wrap small muted" style={{ gap: 10 }}>
                      <span><Layers size={12} style={{ verticalAlign: -1 }} /> {fmtNum(c.lesson_count)} 课时</span>
                      {c.grade ? <span><GraduationCap size={12} style={{ verticalAlign: -1 }} /> {c.grade}</span> : null}
                      <span><Timer size={12} style={{ verticalAlign: -1 }} /> {DIFF_TEXT[c.difficulty] || (Number(c.difficulty) >= 5 ? '挑战' : Number(c.difficulty) >= 4 ? '进阶' : '入门')}</span>
                    </div>
                    <div className="small muted row between" style={{ gap: 8, marginTop: 2 }}>
                      <span className="ellipsis" style={{ minWidth: 0 }}>{c.source === 'official' ? '平台官方' : <OrgName orgId={c.org_id} orgMap={orgMap} />}</span>
                      <span style={{ flex: '0 0 auto' }}>更新于 {fmtDate(c.updated_at || c.created_at)}</span>
                    </div>
                    <div className="row wrap" style={{ gap: 6, marginTop: 'auto', paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                      <Button size="sm" icon={manage?Pencil:Eye} onClick={() => nav(`/admin/courses/${c.id}`)}>{manage?'编辑内容':'查看内容'}</Button>
                      {manage?<Button size="sm" variant="outline" icon={Copy} loading={duping === c.id} onClick={() => duplicate(c)}>复制</Button>:null}
                      <div className="spacer" />
                      {manage?<Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => remove(c)}>删除</Button>:null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Modal open={manage&&createOpen} title="新建官方课程" onClose={() => setCreateOpen(false)} width={520}
        footer={<><Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button><Button icon={Plus} onClick={create} loading={busy}>创建并开始编辑</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="stack" style={{ gap: 12 }}>
          <Field label="课程名称" required><Input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="例如：AI 创意表达 · 第一课" /></Field>
          <Field label="课程简介"><Textarea rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="这门课会带学生做什么？学完能掌握什么？" /></Field>
          <div className="form-grid">
            <Field label="适用年级 / 学段"><Input value={form.grade} onChange={(e) => setForm((f) => ({ ...f, grade: e.target.value }))} placeholder="例如：小学高年级" /></Field>
            <Field label="难度"><Select value={form.difficulty} onChange={(e) => setForm((f) => ({ ...f, difficulty: e.target.value }))} options={[{ value: 'easy', label: '入门' }, { value: 'medium', label: '进阶' }, { value: 'hard', label: '挑战' }]} /></Field>
          </div>
          <div className="notice info"><ShieldCheck size={15} /><span>新建的课程为「官方课程」草稿，创建后会自动进入课程编辑器，可添加课时、素材、提示词与课堂问题，再发布上架。</span></div>
        </div>
      </Modal>
    </>
  );
}

/* ============================================================
   课程编辑详情（复用机构端编辑器，平台模式）
============================================================ */
export function SuperCourseDetail() {
  const { id } = useParams();
  return <CourseEditor key={id} courseId={id} scope="platform" backTo="/admin/courses" />;
}

/* ============================================================
   课程广场审核
============================================================ */
export function SuperPlaza() {
  const toast = useToast(); const nav = useNavigate();
  const q = useAsync(() => api('/admin/courses?page_size=100'), []);
  const { orgMap } = useOrgs();
  const [tab, setTab] = useState('pending');
  const [review, setReview] = useState(null); const [note, setNote] = useState(''); const [busy, setBusyId] = useState(null); const [err, setErr] = useState('');
  const courses = Array.isArray(q.data) ? q.data : [];
  const applied = courses.filter((c) => c.plaza_status && c.plaza_status !== 'none');
  const counts = { pending: applied.filter((c) => c.plaza_status === 'pending').length, approved: applied.filter((c) => c.plaza_status === 'approved').length, rejected: applied.filter((c) => c.plaza_status === 'rejected').length };
  const rows = applied.filter((c) => c.plaza_status === tab);
  const openReview = (course, action) => { setErr(''); setNote(''); setReview({ course, action }); };
  const submitReview = async () => {
    if (!review) return; setErr(''); setBusyId(review.course.id);
    try {
      await api(`/admin/courses/${review.course.id}/review-plaza`, { method: 'POST', body: { action: review.action, note: note.trim() } });
      toast.success(review.action === 'approve' ? `已通过，机构课程「${review.course.title}」已上架课程广场` : `已驳回「${review.course.title}」的广场申请`);
      setReview(null); await q.reload(true);
    } catch (e) { setErr(e.message); } finally { setBusyId(null); }
  };
  return (
    <>
      <PageHeader title="课程广场审核" icon={Globe2} sub="机构可以把本校课程申请上架到课程广场，供其他机构选用。请在这里审核课程内容：通过后课程会进入课程广场，驳回时请填写明确的修改建议。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g3 mb16">
        <StatCard label="待审核申请" value={fmtNum(counts.pending)} icon={Clock} tone="amber" hint="等待平台管理员处理" onClick={() => setTab('pending')} />
        <StatCard label="已上架课程" value={fmtNum(counts.approved)} icon={Globe2} tone="green" hint="可以通过课程管理查看或下架" onClick={() => setTab('approved')} />
        <StatCard label="已驳回申请" value={fmtNum(counts.rejected)} icon={XCircle} tone="red" hint="机构可修改后重新提交" onClick={() => setTab('rejected')} />
      </div>
      <div className="card pad-0">
        <div style={{ padding: '8px 14px 0' }}>
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'pending', label: '待审核', icon: Clock, count: counts.pending }, { key: 'approved', label: '已上架', icon: CheckCircle2, count: counts.approved }, { key: 'rejected', label: '已驳回', icon: XCircle, count: counts.rejected }]} />
        </div>
        {q.loading && !q.data ? <Loading text="正在加载课程广场申请…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : rows.length === 0 ? (
          <EmptyState icon={Globe2} title={tab === 'pending' ? '没有待审核的课程申请' : tab === 'approved' ? '还没有已上架的机构课程' : '没有被驳回的申请'} desc={tab === 'pending' ? '机构管理员在课程编辑器中提交「申请上架课程广场」后，会出现在这里。' : '切换上方标签查看其他状态的申请。'} />
        ) : (
          <div className="stack" style={{ padding: 16, gap: 14 }}>
            {rows.map((c) => (
              <div key={c.id} className="card" style={{ padding: 0, overflow: 'hidden', display: 'flex', flexWrap: 'wrap', alignItems: 'stretch' }}>
                <div style={{ width: 220, flex: '0 0 auto', minHeight: 152 }}><CourseCover course={c} /></div>
                <div style={{ flex: '1 1 320px', padding: '15px 18px', minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 7, marginBottom: 7 }}>
                    <StatusBadge status={c.status} label={c.status === 'published' ? '已发布' : c.status === 'draft' ? '草稿' : c.status} />
                    <Badge tone={PLAZA_STATUS[c.plaza_status]?.tone || 'gray'}><Globe2 size={11} />{PLAZA_STATUS[c.plaza_status]?.label || c.plaza_status}</Badge>
                    <Badge tone="blue"><GraduationCap size={11} /><OrgName orgId={c.org_id} orgMap={orgMap} /></Badge>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 16 }}>{c.title}</div>
                  <div className="small muted" style={{ marginTop: 5, lineHeight: 1.65 }}>{c.description || '该课程还没有填写简介。'}</div>
                  <div className="row wrap small muted" style={{ gap: 12, marginTop: 8 }}>
                    <span><Layers size={12} style={{ verticalAlign: -1 }} /> {fmtNum(c.lesson_count)} 课时</span>
                    {c.grade ? <span>学段：{c.grade}</span> : null}
                    <span>更新于 {fmtTime(c.updated_at || c.created_at)}</span>
                  </div>
                  {Array.isArray(tagsOf(c)) && tagsOf(c).length ? <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>{tagsOf(c).slice(0, 8).map((t, i) => <span key={i} className="tag-chip">{t}</span>)}</div> : null}
                  {c.plaza_note ? <div className={`notice ${c.plaza_status === 'rejected' ? 'warn' : 'info'} mt12`} style={{ marginBottom: 0 }}><FileText size={14} /><span>审核意见：{c.plaza_note}</span></div> : null}
                </div>
                <div style={{ flex: '0 0 auto', padding: '15px 16px', display: 'flex', flexDirection: 'column', gap: 8, justifyContent: 'center', borderLeft: '1px solid var(--line)', background: '#fafbff' }}>
                  <Button variant="outline" size="sm" icon={Eye} onClick={() => nav(`/admin/courses/${c.id}`)}>查看完整课程</Button>
                  {c.plaza_status === 'pending' ? (
                    <><Button size="sm" icon={CheckCircle2} onClick={() => openReview(c, 'approve')}>通过并上架</Button><Button size="sm" variant="ghost-danger" icon={XCircle} onClick={() => openReview(c, 'reject')}>驳回申请</Button></>
                  ) : <span className="small muted" style={{ textAlign: 'center', maxWidth: 120 }}>{c.plaza_status === 'approved' ? '已通过审核，可在课程管理中下架' : '已驳回，等待机构修改后重新提交'}</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <Modal open={!!review} title={review?.action === 'approve' ? '通过课程广场申请' : '驳回课程广场申请'} onClose={() => setReview(null)} width={480}
        footer={<><Button variant="outline" onClick={() => setReview(null)}>取消</Button><Button variant={review?.action === 'reject' ? 'danger' : 'primary'} icon={review?.action === 'approve' ? CheckCircle2 : XCircle} loading={busy === review?.course?.id} onClick={submitReview}>{review?.action === 'approve' ? '确认通过并上架' : '确认驳回'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        {review ? (
          <div className="stack" style={{ gap: 12 }}>
            <div className={`notice ${review.action === 'approve' ? 'info' : 'warn'}`} style={{ marginBottom: 0 }}>
              {review.action === 'approve' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
              <span>{review.action === 'approve' ? <>通过后，<b>「{review.course.title}」</b>将由「<OrgName orgId={review.course.org_id} orgMap={orgMap} />」提交的机构课程上架到课程广场，所有机构的老师和学员都可以在「课程中心 → 课程广场」看到它。上架前请确认已预览课程内容。</> : <>驳回后，<b>「{review.course.title}」</b>不会出现在课程广场，机构管理员可以修改后重新提交申请。</>}</span>
            </div>
            <Field label={review.action === 'approve' ? '审核备注（可选）' : '驳回原因 / 修改建议（建议填写）'} hint={review.action === 'reject' ? '写明需要修改的地方，方便机构调整后重新提交' : ''}>
              <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={review.action === 'approve' ? '例如：课程结构完整，素材齐全，通过。' : '例如：第 2 课时的课堂问题不够清晰，请补充评分标准后重新提交。'} />
            </Field>
          </div>
        ) : null}
      </Modal>
    </>
  );
}

/* ============================================================
   师资培训
============================================================ */
export function SuperTrainings() {
  const nav = useNavigate(); const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(() => api('/admin/teacher-trainings?page_size=100'), []);
  const { orgs, orgMap } = useOrgs();
  const [tab, setTab] = useState('all'); const [modal, setModal] = useState(null); const [form, setForm] = useState({ title: '', org_id: '', description: '', minutes: 60, status: 'published' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const all = q.data || [];
  const official = all.filter((t) => !t.org_id); const rows = tab === 'all' ? all : tab === 'official' ? official : all.filter((t) => t.org_id && String(t.org_id) === String(tab));
  const open = (mode, t) => { setErr(''); setForm(t ? { title: t.title || '', org_id: t.org_id ? String(t.org_id) : '', description: t.description || '', minutes: t.minutes ?? 60, status: t.status || 'published' } : { title: '', org_id: '', description: '', minutes: 60, status: 'published' }); setModal({ mode, item: t }); };
  const save = async () => {
    setErr(''); if (!form.title.trim()) { setErr('请填写培训名称'); return; }
    setBusy(true);
    const body = { title: form.title.trim(), org_id: form.org_id ? Number(form.org_id) : null, description: form.description || '', minutes: Number(form.minutes) || 0, status: form.status || 'published' };
    try {
      if (modal.mode === 'create') { const r = await api('/admin/teacher-trainings', { method: 'POST', body }); toast.success('培训已创建'); setModal(null); nav(`/admin/teacher-trainings/${r.data.id}`); }
      else { await api(`/admin/teacher-trainings/${modal.item.id}`, { method: 'PUT', body }); toast.success('培训信息已保存'); setModal(null); await q.reload(true); }
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const remove = async (t) => {
    const ok = await confirm({ title: '删除培训', danger: true, okText: '确认删除', message: `确定删除培训「${t.title}」吗？请先确认已不再需要其中的章节内容。` }); if (!ok) return;
    try { await api(`/admin/teacher-trainings/${t.id}`, { method: 'DELETE' }); toast.success('培训已删除'); await q.reload(true); } catch (e) { toast.error(e); }
  };
  const options = [{ value: 'all', label: '全部培训' }, { value: 'official', label: '平台官方培训' }, ...OrgSelectOptions(orgs)];
  return (
    <>
      <PageHeader title="师资培训" icon={GraduationCap} sub="面向老师与机构管理员的成长课程。平台官方培训面向所有机构开放；也可以为指定机构创建内训，仅该机构成员可见。" actions={<><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button><Button icon={Plus} onClick={() => open('create')}>新建培训</Button></>} />
      <div className="grid g3 mb16">
        <StatCard label="培训总数" value={fmtNum(all.length)} icon={GraduationCap} tone="purple" hint={`官方 ${official.length} 个 · 机构内训 ${all.length - official.length} 个`} />
        <StatCard label="已发布" value={fmtNum(all.filter((t) => t.status === 'published').length)} icon={CheckCircle2} tone="green" hint="老师和机构管理员可在机构端学习" />
        <StatCard label="草稿 / 下架" value={fmtNum(all.filter((t) => t.status !== 'published').length)} icon={FileText} tone="gray" hint="仅平台管理员可见" />
      </div>
      <div className="card pad-0">
        <div style={{ padding: '8px 14px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'all', label: '全部', count: all.length }, { key: 'official', label: '官方培训', count: official.length }, ...orgs.filter((o) => all.some((t) => String(t.org_id) === String(o.id))).map((o) => ({ key: String(o.id), label: o.name, count: all.filter((t) => String(t.org_id) === String(o.id)).length }))]} />
        </div>
        <div style={{ padding: '0 12px 12px' }}>
          <DataTable loading={q.loading} rows={rows} emptyText="还没有师资培训" emptyDesc="点击右上角「新建培训」，添加面向老师们的培训内容。" columns={[
            { key: 'title', title: '培训名称', render: (t) => <div><b>{t.title}</b><div className="small muted" style={{ marginTop: 3, maxWidth: 480, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.description || '暂无简介'}</div></div> },
            { key: 'org', title: '开放范围', render: (t) => t.org_id ? <Badge tone="blue"><OrgName orgId={t.org_id} orgMap={orgMap} /></Badge> : <Badge tone="purple"><ShieldCheck size={11} />官方 · 全平台</Badge> },
            { key: 'minutes', title: '时长', render: (t) => <span className="small"><Clock size={12} style={{ verticalAlign: -1 }} /> {fmtNum(t.minutes)} 分钟</span> },
            { key: 'status', title: '状态', render: (t) => <StatusBadge status={t.status} label={t.status === 'published' ? '已发布' : '草稿'} /> },
            { key: 'updated_at', title: '更新时间', render: (t) => <span className="small muted">{fmtTime(t.updated_at || t.created_at)}</span> },
            { key: '__ops', title: '操作', width: 1, render: (t) => <div className="actions"><Button size="sm" icon={ListChecks} onClick={() => nav(`/admin/teacher-trainings/${t.id}`)}>管理章节</Button><Button size="sm" variant="ghost" icon={Pencil} onClick={() => open('edit', t)}>编辑</Button><Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => remove(t)}>删除</Button></div> },
          ]} />
        </div>
      </div>
      <Modal open={!!modal} title={modal?.mode === 'create' ? '新建师资培训' : '编辑师资培训'} onClose={() => setModal(null)} width={520}
        footer={<><Button variant="outline" onClick={() => setModal(null)}>取消</Button><Button icon={Save} onClick={save} loading={busy}>{modal?.mode === 'create' ? '创建并管理章节' : '保存修改'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="stack" style={{ gap: 12 }}>
          <Field label="培训名称" required><Input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="例如：AI 创意教学法 · 进阶工作坊" /></Field>
          <div className="form-grid">
            <Field label="开放范围"><Select value={form.org_id} onChange={(e) => setForm((f) => ({ ...f, org_id: e.target.value }))} options={[{ value: '', label: '🌍 平台官方 · 面向所有机构' }, ...OrgSelectOptions(orgs)]} /></Field>
            <Field label="预计总时长（分钟）"><Input type="number" value={form.minutes} onChange={(e) => setForm((f) => ({ ...f, minutes: e.target.value }))} /></Field>
            <Field label="发布状态" className="span2"><Select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))} options={[{ value: 'published', label: '已发布（机构端可见）' }, { value: 'draft', label: '草稿（暂不开放）' }]} /></Field>
          </div>
          <Field label="培训简介"><Textarea rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="这门培训面向谁？老师们能学到什么？" /></Field>
        </div>
      </Modal>
    </>
  );
}

export function SuperTrainingDetail() {
  const { id } = useParams(); const nav = useNavigate(); const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(async () => { const [t, l] = await Promise.all([api(`/admin/teacher-trainings/${id}`), api(`/admin/training-lessons?training_id=${id}&page_size=100`)]); return { training: t.data, lessons: l.data || [] }; }, [id]);
  const { orgMap } = useOrgs();
  const [lModal, setLModal] = useState(null); const [form, setForm] = useState({ position: 1, title: '', summary: '', minutes: 15, resource_url: '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const training = q.data?.training; const lessons = q.data?.lessons || [];
  const openLesson = (mode, l) => { setErr(''); setForm(l ? { position: l.position ?? 1, title: l.title || '', summary: l.summary || '', minutes: l.minutes ?? 15, resource_url: l.resource_url || '' } : { position: lessons.length + 1, title: '', summary: '', minutes: 15, resource_url: '' }); setLModal({ mode, lesson: l }); };
  const saveLesson = async () => {
    setErr(''); if (!form.title.trim()) { setErr('请填写章节标题'); return; }
    setBusy(true); const body = { training_id: Number(id), position: Number(form.position) || 1, title: form.title.trim(), summary: form.summary || '', minutes: Number(form.minutes) || 0, resource_url: form.resource_url || '' };
    try {
      if (lModal.mode === 'create') await api('/admin/training-lessons', { method: 'POST', body }); else await api(`/admin/training-lessons/${lModal.lesson.id}`, { method: 'PUT', body });
      toast.success(lModal.mode === 'create' ? '章节已添加' : '章节已保存'); setLModal(null); await q.reload(true);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const removeLesson = async (l) => { const ok = await confirm({ title: '删除章节', danger: true, okText: '删除章节', message: `确定删除第 ${l.position} 节「${l.title}」吗？删除后学员的完成记录也将无法对应。` }); if (!ok) return; try { await api(`/admin/training-lessons/${l.id}`, { method: 'DELETE' }); toast.success('章节已删除'); await q.reload(true); } catch (e) { toast.error(e); } };
  if (q.loading && !q.data) return <><PageHeader title="培训详情" icon={GraduationCap} /><Loading text="正在读取培训内容…" /></>;
  if (q.error && !q.data) return <><PageHeader title="培训详情" icon={GraduationCap} actions={<Button variant="outline" icon={ArrowLeft} onClick={() => nav('/admin/teacher-trainings')}>返回列表</Button>} /><EmptyState icon={AlertTriangle} title="加载培训失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /></>;
  if (!training) return null;
  const totalMinutes = lessons.reduce((s, l) => s + Number(l.minutes || 0), 0);
  return (
    <>
      <PageHeader title={training.title} sub={training.description || '管理该培训的章节内容与时长。'} icon={GraduationCap}
        actions={<><Button variant="outline" icon={ArrowLeft} onClick={() => nav('/admin/teacher-trainings')}>返回列表</Button><Button icon={Plus} onClick={() => openLesson('create')}>添加章节</Button></>} />
      <div className="card mb16" style={{ padding: 20 }}>
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>{training.org_id ? <Badge tone="blue"><OrgName orgId={training.org_id} orgMap={orgMap} /></Badge> : <Badge tone="purple"><ShieldCheck size={11} />官方 · 全平台开放</Badge>}<StatusBadge status={training.status} label={training.status === 'published' ? '已发布' : '草稿'} /></div>
        <div className="grid g4">
          <div><div className="small muted">章节数量</div><div style={{ fontWeight: 800, fontSize: 18 }}>{lessons.length} 节</div></div>
          <div><div className="small muted">章节总时长</div><div style={{ fontWeight: 800, fontSize: 18 }}>{fmtNum(totalMinutes)} 分钟</div></div>
          <div><div className="small muted">培训预计时长</div><div style={{ fontWeight: 800, fontSize: 18 }}>{fmtNum(training.minutes)} 分钟</div></div>
          <div><div className="small muted">最近更新</div><div style={{ fontWeight: 700, fontSize: 13.5, marginTop: 5 }}>{fmtTime(training.updated_at || training.created_at)}</div></div>
        </div>
      </div>
      <div className="card pad-0">
        <div className="row between" style={{ padding: '16px 16px 8px' }}><h3 style={{ fontSize: 15 }}><ListChecks size={16} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> 培训章节</h3><span className="small muted">按 position 升序展示</span></div>
        <div style={{ padding: '0 12px 14px' }}>
          <DataTable loading={q.loading} rows={lessons} emptyText="还没有章节" emptyDesc="点击右上角「添加章节」，为这门培训添加学习内容。" columns={[
            { key: 'position', title: '序号', width: 64, render: (l) => <Badge tone="purple">第 {l.position} 节</Badge> },
            { key: 'title', title: '章节', render: (l) => <div><b>{l.title}</b><div className="small muted" style={{ marginTop: 3, lineHeight: 1.6 }}>{l.summary || '暂无章节简介'}</div></div> },
            { key: 'minutes', title: '时长', width: 90, render: (l) => <span className="small">{fmtNum(l.minutes)} 分钟</span> },
            { key: 'resource_url', title: '学习资源链接', render: (l) => l.resource_url ? <span className="small mono ellipsis" style={{ display: 'inline-block', maxWidth: 220 }} title={l.resource_url}>{l.resource_url}</span> : <span className="muted small">—</span> },
            { key: '__ops', title: '操作', width: 1, render: (l) => <div className="actions"><Button size="sm" variant="ghost" icon={Pencil} onClick={() => openLesson('edit', l)}>编辑</Button><Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => removeLesson(l)}>删除</Button></div> },
          ]} />
        </div>
      </div>
      <Modal open={!!lModal} title={lModal?.mode === 'create' ? '添加培训章节' : `编辑章节 · ${lModal?.lesson?.title || ''}`} onClose={() => setLModal(null)} width={540}
        footer={<><Button variant="outline" onClick={() => setLModal(null)}>取消</Button><Button icon={Save} onClick={saveLesson} loading={busy}>{lModal?.mode === 'create' ? '添加章节' : '保存修改'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="stack" style={{ gap: 12 }}>
          <div className="form-grid">
            <Field label="章节标题" required className="span2"><Input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="例如：用 AI 设计一堂项目式课程" /></Field>
            <Field label="排序序号" hint="数字越小越靠前"><Input type="number" value={form.position} onChange={(e) => setForm((f) => ({ ...f, position: e.target.value }))} /></Field>
            <Field label="预计时长（分钟）"><Input type="number" value={form.minutes} onChange={(e) => setForm((f) => ({ ...f, minutes: e.target.value }))} /></Field>
          </div>
          <Field label="章节简介"><Textarea rows={3} value={form.summary} onChange={(e) => setForm((f) => ({ ...f, summary: e.target.value }))} placeholder="本节学习目标与主要内容" /></Field>
          <Field label="外部学习资源链接（可选）" hint="可填写文章、视频或文档链接，机构端学习中会展示为参考资源"><Input value={form.resource_url} onChange={(e) => setForm((f) => ({ ...f, resource_url: e.target.value }))} placeholder="https://…" /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ============================================================
   官方连接器（MCP）
============================================================ */
export function SuperConnectors() {
  const toast = useToast();
  const q = useAsync(() => api('/admin/mcp-connectors?page_size=100'), []);
  const all = q.data || [];
  const [qSearch, setQSearch] = useState(''); const [cat, setCat] = useState('');
  const [modal, setModal] = useState(null); const [form, setForm] = useState({}); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [toggleId, setToggleId] = useState(null);
  const cats = Array.from(new Set(all.map((c) => c.category).filter(Boolean)));
  const rows = all.filter((c) => { if (cat && c.category !== cat) return false; if (qSearch.trim()) { const k = qSearch.trim().toLowerCase(); return `${c.name || ''}${c.description || ''}${c.endpoint || ''}${c.category || ''}`.toLowerCase().includes(k); } return true; });
  const open = (conn) => { setErr(''); setForm(conn ? { name: conn.name || '', category: conn.category || '', transport: conn.transport || 'http', endpoint: conn.endpoint || '', description: conn.description || '', enabled: !!conn.enabled } : { name: '', category: '通用', transport: 'http', endpoint: '', description: '', enabled: true }); setModal({ mode: conn ? 'edit' : 'create', conn }); };
  const save = async () => {
    setErr(''); if (!form.name?.trim()) { setErr('请填写连接器名称'); return; }
    setBusy(true);
    const body = { name: form.name.trim(), category: form.category || '', transport: form.transport || 'http', endpoint: form.endpoint || '', description: form.description || '', enabled: form.enabled ? 1 : 0 };
    try {
      if (modal.mode === 'create') await api('/admin/mcp-connectors', { method: 'POST', body }); else await api(`/admin/mcp-connectors/${modal.conn.id}`, { method: 'PUT', body });
      toast.success(modal.mode === 'create' ? '连接器已添加' : '连接器已保存'); setModal(null); await q.reload(true);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const toggle = async (c) => { setToggleId(c.id); try { await api(`/admin/mcp-connectors/${c.id}`, { method: 'PUT', body: { enabled: c.enabled ? 0 : 1 } }); toast.success(c.enabled ? '连接器已停用' : '连接器已启用'); await q.reload(true); } catch (e) { toast.error(e); } finally { setToggleId(null); } };
  const remove = async (c) => { try { await api(`/admin/mcp-connectors/${c.id}`, { method: 'DELETE' }); toast.success('连接器已删除'); await q.reload(true); } catch (e) { toast.error(e); } };
  const transportLabel = { http: 'HTTP', sse: 'SSE', stdio: 'STDIO', streamable_http: 'Streamable HTTP', websocket: 'WebSocket' };
  return (
    <>
      <PageHeader title="官方连接器" icon={Plug} sub="平台为阿飞（AI 引擎）配置的官方 MCP 工具连接器清单：用于向引擎暴露搜索、课件读取、联网等外部能力。可在这里维护连接器的开关、分类与地址。" actions={<><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button><Button icon={Plus} onClick={() => open(null)}>添加连接器</Button></>} />
      <div className="grid g3 mb16">
        <StatCard label="连接器总数" value={fmtNum(all.length)} icon={Plug} tone="purple" hint={`${cats.length} 个分类`} />
        <StatCard label="已启用" value={fmtNum(all.filter((c) => c.enabled).length)} icon={CheckCircle2} tone="green" hint="对引擎开放使用" />
        <StatCard label="已停用" value={fmtNum(all.filter((c) => !c.enabled).length)} icon={XCircle} tone="gray" hint="保留配置但不开放" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={qSearch} onChange={setQSearch} placeholder="搜索连接器名称、描述或地址…" width={250} />
          <Select value={cat} onChange={(e) => setCat(e.target.value)} placeholder="全部分类" options={cats.map((c) => ({ value: c, label: c }))} style={{ width: 'auto', minWidth: 130 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 个连接器</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载连接器…" /> : rows.length === 0 ? <EmptyState icon={Plug} title={all.length === 0 ? '还没有配置连接器' : '没有符合条件的连接器'} desc="连接器只是本地演示配置，不会真正连接外部服务。" action={<Button icon={Plus} onClick={() => open(null)}>添加连接器</Button>} /> : (
          <div className="grid g2" style={{ padding: 16, gap: 14 }}>
            {rows.map((c) => (
              <div key={c.id} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div className="row between" style={{ gap: 10 }}>
                  <div className="row" style={{ gap: 10, minWidth: 0 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 12, background: c.enabled ? '#eef0ff' : '#f2f4f8', color: c.enabled ? '#5b4bd6' : '#9aa1b8', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' }}><Server size={19} /></div>
                    <div style={{ minWidth: 0 }}><div className="row wrap" style={{ gap: 6 }}><b style={{ fontSize: 14.5 }}>{c.name}</b><Badge tone="gray">{c.category || '未分类'}</Badge></div><div className="small muted" style={{ marginTop: 2 }}>{transportLabel[c.transport] || c.transport || '—'} · 连接器 ID #{c.id}</div></div>
                  </div>
                  <Switch checked={!!c.enabled} disabled={toggleId === c.id} onChange={() => toggle(c)} />
                </div>
                <div className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.65, minHeight: 34 }}>{c.description || '暂无描述'}</div>
                <div className="code-box small mono" style={{ padding: '8px 10px', borderRadius: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.endpoint || '未配置地址（本地内置）'}</div>
                <div className="row wrap" style={{ gap: 6, marginTop: 'auto' }}>
                  <Badge tone={c.enabled ? 'green' : 'gray'} dot>{c.enabled ? '已启用' : '已停用'}</Badge>
                  <div className="spacer" />
                  <Button size="sm" variant="ghost" icon={Pencil} onClick={() => open(c)}>编辑</Button>
                  <Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => remove(c)}>删除</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <Modal open={!!modal} title={modal?.mode === 'create' ? '添加连接器' : `编辑连接器 · ${modal?.conn?.name || ''}`} onClose={() => setModal(null)} width={520}
        footer={<><Button variant="outline" onClick={() => setModal(null)}>取消</Button><Button icon={Save} onClick={save} loading={busy}>{modal?.mode === 'create' ? '添加' : '保存修改'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="stack" style={{ gap: 12 }}>
          <div className="form-grid">
            <Field label="连接器名称" required><Input value={form.name || ''} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="例如：网页搜索" /></Field>
            <Field label="分类"><Input value={form.category || ''} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))} placeholder="例如：搜索 / 文件 / 效率" /></Field>
            <Field label="传输方式"><Select value={form.transport || 'http'} onChange={(e) => setForm((f) => ({ ...f, transport: e.target.value }))} options={[{ value: 'http', label: 'HTTP' }, { value: 'sse', label: 'SSE' }, { value: 'stdio', label: 'STDIO（本地进程）' }, { value: 'streamable_http', label: 'Streamable HTTP' }]} /></Field>
            <Field label="状态"><Select value={form.enabled ? '1' : '0'} onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.value === '1' }))} options={[{ value: '1', label: '启用' }, { value: '0', label: '停用' }]} /></Field>
          </div>
          <Field label="服务地址 / 启动命令"><Input value={form.endpoint || ''} onChange={(e) => setForm((f) => ({ ...f, endpoint: e.target.value }))} placeholder="http://127.0.0.1:PORT/mcp 或本地启动命令" /></Field>
          <Field label="功能描述"><Textarea rows={2} value={form.description || ''} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="这个连接器能帮老师和学员完成什么？" /></Field>
          <div className="notice info" style={{ marginBottom: 0 }}><AlertTriangle size={15} /><span>本页面仅维护平台侧的连接器配置清单，用于在本地演示环境展示与编辑；不会实际连接或调用外部 MCP 服务。</span></div>
        </div>
      </Modal>
    </>
  );
}
