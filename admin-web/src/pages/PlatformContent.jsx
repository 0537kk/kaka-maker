// 平台管理端 · 知识库 / 素材中心 / 宣传物料 / 平台管理员（原创本地实现）
import React, { useEffect, useMemo, useState } from 'react';
import {
  Library, FolderOpen, FileText, Plus, Pencil, Trash2, RefreshCw, Search, ExternalLink, Download, Eye, Save, Tags, Image as ImageIcon,
  Video, Music, LayoutTemplate, PackageOpen, Megaphone, Info, AlertTriangle, Building2, Globe2, Layers, X, FolderPlus,
  BookOpen, UploadCloud, Link2, ShieldCheck, KeyRound, UserCog, Phone, Lock, CheckCircle2, CircleSlash2,
} from 'lucide-react';
import { api, fmtTime, fmtNum, useOrgs, OrgSelectOptions, roleLabel } from './platformCommon.jsx';
import { useAuth } from '../api.js';
import { useAsync } from './OrgPages.jsx';
import {
  PageHeader, StatCard, Badge, Button, Modal, Field, Input, Textarea, Select, SearchBox, EmptyState, Loading, DataTable, useToast, useConfirm, Switch,
} from '../components.jsx';

const PUBLISH_LABEL = { published: ['已发布', 'green'], draft: ['草稿', 'gray'], archived: ['已下线', 'red'], hidden: ['已隐藏', 'red'] };
const MATERIAL_TYPES = { image: ['图片', ImageIcon, 'blue'], video: ['视频', Video, 'pink'], audio: ['音频', Music, 'amber'], doc: ['文档', FileText, 'purple'], template: ['模板', LayoutTemplate, 'green'], other: ['其他', PackageOpen, 'gray'] };
const PROMO_USAGES = { poster: '海报', banner: '横幅', flyer: '传单', social: '朋友圈素材', video: '短视频', other: '其他' };
function parseTags(v) { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return String(v || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean); } }
function ScopeBadge({ orgId, orgMap }) { return orgId ? <Badge tone="blue"><Building2 size={11} />{orgMap?.[Number(orgId)]?.name || `机构 #${orgId}`}</Badge> : <Badge tone="purple"><Globe2 size={11} />平台公共</Badge>; }

/* ============================================================
   知识库（平台公共库 + 机构库）
============================================================ */
export function SuperKnowledge() {
  const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(async () => { const r = await api('/admin/knowledge-bases?page_size=200'); return r.data || []; }, []);
  const { orgs, orgMap } = useOrgs();
  const [search, setSearch] = useState(''); const [org, setOrg] = useState(''); const [status, setStatus] = useState('');
  const [kbModal, setKbModal] = useState(null); const [kf, setKf] = useState({}); const [kErr, setKErr] = useState(''); const [kBusy, setKBusy] = useState(false);
  const [docKb, setDocKb] = useState(null); const [docs, setDocs] = useState([]); const [docLoading, setDocLoading] = useState(false); const [docErr, setDocErr] = useState('');
  const [docEdit, setDocEdit] = useState(null); const [df, setDf] = useState({ title: '', content: '' }); const [dBusy, setDBusy] = useState(false); const [dErr, setDErr] = useState('');
  const list = q.data || [];
  const stats = useMemo(() => ({ total: list.length, pub: list.filter((k) => k.status === 'published').length, docs: list.reduce((s, k) => s + Number(k.doc_count || 0), 0), global: list.filter((k) => !k.org_id).length }), [list]);
  const rows = useMemo(() => list.filter((k) => {
    if (org === 'global' ? !!k.org_id : org && String(k.org_id) !== org) return false;
    if (status && k.status !== status) return false;
    if (search.trim()) { const key = search.trim().toLowerCase(); return `${k.name || ''}${k.description || ''}`.toLowerCase().includes(key); }
    return true;
  }), [list, org, status, search]);

  const openKb = (kb) => { setKErr(''); if (kb) { setKbModal({ id: kb.id }); setKf({ org_id: kb.org_id ? String(kb.org_id) : '', name: kb.name || '', description: kb.description || '', status: kb.status || 'published', doc_count: kb.doc_count ?? 0 }); } else { setKbModal({}); setKf({ org_id: '', name: '', description: '', status: 'published', doc_count: 0 }); } };
  const saveKb = async () => {
    setKErr(''); if (!kf.name?.trim()) { setKErr('请填写知识库名称'); return; }
    setKBusy(true);
    const body = { name: kf.name.trim(), description: kf.description || '', status: kf.status || 'published', org_id: kf.org_id ? Number(kf.org_id) : null, doc_count: Number(kf.doc_count) || 0 };
    try { if (kbModal?.id) await api(`/admin/knowledge-bases/${kbModal.id}`, { method: 'PUT', body }); else await api('/admin/knowledge-bases', { method: 'POST', body }); toast.success(kbModal?.id ? '知识库已保存' : '知识库已创建'); setKbModal(null); await q.reload(true); } catch (e) { setKErr(e.message); } finally { setKBusy(false); }
  };
  const removeKb = async (kb) => {
    const ok = await confirm({ title: '删除知识库', danger: true, okText: '确认删除', message: `确定删除知识库「${kb.name}」吗？其下的文档不会被自动删除，但会成为孤立文档，建议先清理文档。` }); if (!ok) return;
    try { await api(`/admin/knowledge-bases/${kb.id}`, { method: 'DELETE' }); toast.success('知识库已删除'); await q.reload(true); } catch (e) { toast.error(e); }
  };
  const loadDocs = async (kbId, silent = false) => { if (!silent) { setDocLoading(true); setDocErr(''); } try { const r = await api(`/admin/knowledge-docs?kb_id=${kbId}&page_size=200`); setDocs(r.data || []); } catch (e) { if (!silent) setDocErr(e.message); } finally { setDocLoading(false); } };
  const openDocs = (kb) => { setDocKb(kb); setDocs([]); setDocErr(''); loadDocs(kb.id); };
  const syncDocCount = async (kbId) => { try { const r = await api(`/admin/knowledge-docs?kb_id=${kbId}&page_size=200`); const arr = r.data || []; setDocs(arr); await api(`/admin/knowledge-bases/${kbId}`, { method: 'PUT', body: { doc_count: arr.length } }); await q.reload(true); } catch (e) { toast.error(e); } };
  const openDoc = (doc) => { setDErr(''); if (doc) { setDocEdit({ id: doc.id }); setDf({ title: doc.title || '', content: doc.content || '' }); } else { setDocEdit({}); setDf({ title: '', content: '' }); } };
  const saveDoc = async () => {
    setDErr(''); if (!df.title?.trim()) { setDErr('请填写文档标题'); return; }
    setDBusy(true);
    try { if (docEdit?.id) await api(`/admin/knowledge-docs/${docEdit.id}`, { method: 'PUT', body: { title: df.title.trim(), content: df.content || '' } }); else await api('/admin/knowledge-docs', { method: 'POST', body: { kb_id: docKb.id, title: df.title.trim(), content: df.content || '' } }); toast.success(docEdit?.id ? '文档已保存' : '文档已添加'); setDocEdit(null); await syncDocCount(docKb.id); } catch (e) { setDErr(e.message); } finally { setDBusy(false); }
  };
  const removeDoc = async (doc) => {
    const ok = await confirm({ title: '删除文档', danger: true, okText: '确认删除', message: `确定删除文档「${doc.title}」吗？` }); if (!ok) return;
    try { await api(`/admin/knowledge-docs/${doc.id}`, { method: 'DELETE' }); toast.success('文档已删除'); await syncDocCount(docKb.id); } catch (e) { toast.error(e); }
  };
  const viewDoc = useState(null);
  return (
    <>
      <PageHeader title="知识库" icon={Library} sub="管理平台公共知识库与各机构知识库：平台公共库对所有机构可见，机构自建库仅本机构可用。知识库内容覆盖全平台，供教学与 AI 检索使用。" actions={<div className="row wrap" style={{ gap: 8 }}><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button><Button icon={Plus} onClick={() => openKb(null)}>新建知识库</Button></div>} />
      <div className="grid g4 mb16">
        <StatCard label="知识库总数" value={fmtNum(stats.total)} icon={Library} tone="purple" hint={`平台公共 ${stats.global} 个 · 已发布 ${stats.pub} 个`} />
        <StatCard label="文档总数" value={fmtNum(stats.docs)} icon={FileText} tone="blue" hint="各知识库登记的文档数量合计" />
        <StatCard label="平台公共库" value={fmtNum(stats.global)} icon={Globe2} tone="green" hint="不绑定机构，全部机构可用" />
        <StatCard label="覆盖机构" value={fmtNum(new Set(list.filter((k) => k.org_id).map((k) => Number(k.org_id))).size)} icon={Building2} tone="amber" hint="拥有自建知识库的机构数" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索知识库名称、简介…" width={240} />
          <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部归属" options={[{ value: 'global', label: '平台公共库' }, ...orgs.map((o) => ({ value: String(o.id), label: o.name }))]} style={{ width: 'auto', minWidth: 150 }} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }, { value: 'archived', label: '已下线' }]} style={{ width: 'auto', minWidth: 110 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} / {list.length} 个知识库</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载知识库…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : rows.length === 0 ? <EmptyState icon={Library} title={list.length === 0 ? '还没有知识库' : '没有符合条件的知识库'} desc={list.length === 0 ? '新建一个平台公共知识库或机构知识库，随后添加文档内容。' : '调整筛选条件后再试。'} action={list.length === 0 ? <Button icon={Plus} onClick={() => openKb(null)}>新建知识库</Button> : null} /> : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} columns={[
              { key: 'name', title: '知识库', render: (k) => <div className="row" style={{ gap: 10 }}><div style={{ width: 38, height: 38, borderRadius: 12, background: 'var(--primary-soft)', color: 'var(--primary)', display: 'grid', placeItems: 'center', flex: '0 0 auto' }}><Library size={18} /></div><div><b style={{ fontSize: 13.5 }}>{k.name}</b><div className="small muted" style={{ marginTop: 3, maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{k.description || '暂无简介'}</div></div></div> },
              { key: 'scope', title: '归属', render: (k) => <ScopeBadge orgId={k.org_id} orgMap={orgMap} /> },
              { key: 'doc_count', title: '文档数', align: 'right', render: (k) => <b className="mono">{fmtNum(k.doc_count || 0)}</b> },
              { key: 'status', title: '状态', render: (k) => { const [label, tone] = PUBLISH_LABEL[k.status] || [k.status, 'gray']; return <Badge tone={tone} dot>{label}</Badge>; } },
              { key: 'created_at', title: '创建时间', render: (k) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(k.created_at)}</span> },
              { key: '__ops', title: '操作', width: 1, render: (k) => <div className="actions"><Button size="sm" icon={FolderOpen} onClick={() => openDocs(k)}>文档</Button><Button size="sm" variant="ghost" icon={Pencil} onClick={() => openKb(k)}>编辑</Button><Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => removeKb(k)}>删除</Button></div> },
            ]} />
          </div>
        )}
      </div>

      <Modal open={!!kbModal} title={kbModal?.id ? '编辑知识库' : '新建知识库'} onClose={() => setKbModal(null)} width={540}
        footer={<><Button variant="outline" onClick={() => setKbModal(null)}>取消</Button><Button icon={Save} loading={kBusy} onClick={saveKb}>{kbModal?.id ? '保存修改' : '创建知识库'}</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          {kErr ? <div className="login-err">{kErr}</div> : null}
          <Field label="知识库名称" required><Input value={kf.name || ''} onChange={(e) => setKf((f) => ({ ...f, name: e.target.value }))} maxLength={60} placeholder="例如：人工智能通识（小学高年级）" /></Field>
          <div className="form-grid">
            <Field label="归属" hint="平台公共库对所有机构可用；绑定机构后仅该机构可用"><Select value={kf.org_id || ''} onChange={(e) => setKf((f) => ({ ...f, org_id: e.target.value }))} options={[{ value: '', label: '平台公共（全部机构可用）' }, ...orgs.map((o) => ({ value: String(o.id), label: o.name }))]} /></Field>
            <Field label="发布状态"><Select value={kf.status || 'published'} onChange={(e) => setKf((f) => ({ ...f, status: e.target.value }))} options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }, { value: 'archived', label: '已下线' }]} /></Field>
          </div>
          <Field label="知识库简介"><Textarea rows={3} value={kf.description || ''} onChange={(e) => setKf((f) => ({ ...f, description: e.target.value }))} placeholder="介绍这个知识库面向的学段、主题和内容范围" /></Field>
          <Field label="文档数量（自动统计）" hint="添加 / 删除文档时会自动更新，无需手动维护"><Input type="number" value={kf.doc_count ?? 0} disabled /></Field>
        </div>
      </Modal>

      <Modal open={!!docKb} title={docKb ? `知识库文档 · ${docKb.name}` : ''} onClose={() => { setDocKb(null); setDocEdit(null); }} width={680}
        footer={<><span className="small muted" style={{ marginRight: 'auto' }}>共 {docs.length} 篇文档</span><Button variant="outline" onClick={() => { setDocKb(null); setDocEdit(null); }}>关闭</Button><Button icon={Plus} onClick={() => openDoc(null)}>添加文档</Button></>}>
        {docErr ? <div className="login-err">{docErr}</div> : null}
        {docLoading ? <Loading text="正在加载文档…" /> : docs.length === 0 ? <EmptyState icon={FileText} title="这个知识库还没有文档" desc="点击右下角“添加文档”，录入第一篇知识内容。" action={<Button icon={Plus} onClick={() => openDoc(null)}>添加文档</Button>} /> : (
          <div className="stack" style={{ gap: 8, maxHeight: 420, overflowY: 'auto' }}>
            {docs.map((d) => <div key={d.id} className="card" style={{ padding: '11px 13px', borderRadius: 12, boxShadow: 'none' }}>
              <div className="row between" style={{ gap: 10 }}><div style={{ minWidth: 0 }}><div className="row" style={{ gap: 6 }}><FileText size={14} className="muted" /><b style={{ fontSize: 13.5 }}>{d.title}</b></div><div className="small muted" style={{ marginTop: 4, whiteSpace: 'pre-wrap', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', lineHeight: 1.55 }}>{d.content || '（空文档）'}</div><div className="small muted" style={{ marginTop: 4 }}>{fmtTime(d.created_at)}</div></div>
                <div className="actions" style={{ flex: '0 0 auto' }}><Button size="sm" variant="ghost" icon={Pencil} onClick={() => openDoc(d)}>编辑</Button><Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => removeDoc(d)}>删除</Button></div></div>
            </div>)}
          </div>
        )}
      </Modal>

      <Modal open={!!docEdit} title={docEdit?.id ? '编辑文档' : '添加文档'} onClose={() => setDocEdit(null)} width={620}
        footer={<><Button variant="outline" onClick={() => setDocEdit(null)}>取消</Button><Button icon={Save} loading={dBusy} onClick={saveDoc}>{docEdit?.id ? '保存文档' : '添加文档'}</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          {dErr ? <div className="login-err">{dErr}</div> : null}
          <Field label="文档标题" required><Input value={df.title} onChange={(e) => setDf((f) => ({ ...f, title: e.target.value }))} maxLength={100} placeholder="例如：第一章 · 什么是人工智能" /></Field>
          <Field label="文档正文" hint="纯文本内容，建议按段落清晰组织；保存后会立即计入知识库文档数量"><Textarea rows={10} value={df.content} onChange={(e) => setDf((f) => ({ ...f, content: e.target.value }))} placeholder="输入知识内容…" /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ============================================================
   素材中心（创意素材 + 分类）
============================================================ */
export function SuperMaterials() {
  const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(async () => {
    const [m, c] = await Promise.all([api('/admin/creative-materials?page_size=200'), api('/admin/material-categories?page_size=100')]);
    return { materials: m.data || [], categories: c.data || [] };
  }, []);
  const { orgs, orgMap } = useOrgs();
  const [status, setStatus] = useState(''); const [type, setType] = useState(''); const [org, setOrg] = useState(''); const [cat, setCat] = useState(''); const [search, setSearch] = useState('');
  const [modal, setModal] = useState(null); const [f, setF] = useState({}); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [catModal, setCatModal] = useState(false); const [newCat, setNewCat] = useState(''); const [catBusy, setCatBusy] = useState(false);
  const [viewing, setViewing] = useState(null);
  const materials = q.data?.materials || []; const categories = q.data?.categories || [];
  const catMap = useMemo(() => Object.fromEntries(categories.map((c) => [Number(c.id), c.name])), [categories]);
  const stats = useMemo(() => ({ total: materials.length, pub: materials.filter((m) => m.status === 'published').length, downloads: materials.reduce((s, m) => s + Number(m.downloads || 0), 0), cats: categories.length }), [materials, categories]);
  const rows = useMemo(() => materials.filter((m) => {
    if (status && m.status !== status) return false; if (type && m.type !== type) return false; if (cat && String(m.category_id) !== cat) return false;
    if (org === 'global' ? !!m.org_id : org && String(m.org_id) !== org) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${m.title || ''}${m.tags || ''}${m.url || ''}`.toLowerCase().includes(k); }
    return true;
  }), [materials, status, type, cat, org, search]);
  const open = (m) => { setErr(''); if (m) { setModal({ id: m.id }); setF({ title: m.title || '', type: m.type || 'image', category_id: m.category_id ? String(m.category_id) : '', org_id: m.org_id ? String(m.org_id) : '', url: m.url || '', cover: m.cover || '', tags: parseTags(m.tags).join(', '), status: m.status || 'published' }); } else { setModal({}); setF({ title: '', type: 'image', category_id: categories[0] ? String(categories[0].id) : '', org_id: '', url: '', cover: '', tags: '', status: 'published' }); } };
  const save = async () => {
    setErr(''); if (!f.title?.trim()) { setErr('请填写素材标题'); return; } if (!f.url?.trim()) { setErr('请填写素材地址（本地演示可使用站内路径或示例地址）'); return; }
    setBusy(true);
    const body = { title: f.title.trim(), type: f.type, category_id: f.category_id ? Number(f.category_id) : null, org_id: f.org_id ? Number(f.org_id) : null, url: f.url.trim(), cover: f.cover?.trim() || '', tags: f.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean), status: f.status || 'published' };
    try { if (modal?.id) await api(`/admin/creative-materials/${modal.id}`, { method: 'PUT', body }); else await api('/admin/creative-materials', { method: 'POST', body }); toast.success(modal?.id ? '素材已保存' : '素材已添加'); setModal(null); await q.reload(true); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const remove = async (m) => { const ok = await confirm({ title: '删除素材', danger: true, okText: '确认删除', message: `确定删除素材「${m.title}」吗？机构端素材中心将不再展示。` }); if (!ok) return; try { await api(`/admin/creative-materials/${m.id}`, { method: 'DELETE' }); toast.success('素材已删除'); await q.reload(true); } catch (e) { toast.error(e); } };
  const toggleStatus = async (m) => { try { await api(`/admin/creative-materials/${m.id}`, { method: 'PUT', body: { status: m.status === 'published' ? 'draft' : 'published' } }); toast.success(m.status === 'published' ? '素材已下线' : '素材已发布'); await q.reload(true); } catch (e) { toast.error(e); } };
  const addCat = async () => { if (!newCat.trim()) return; setCatBusy(true); try { await api('/admin/material-categories', { method: 'POST', body: { name: newCat.trim(), sort: categories.length + 1 } }); toast.success('分类已添加'); setNewCat(''); await q.reload(true); } catch (e) { toast.error(e); } finally { setCatBusy(false); } };
  const removeCat = async (c) => { const ok = await confirm({ title: '删除分类', danger: true, okText: '删除分类', message: `确定删除分类「${c.name}」吗？该分类下已有素材的分类字段不会自动清空，请先调整这些素材的分类。` }); if (!ok) return; try { await api(`/admin/material-categories/${c.id}`, { method: 'DELETE' }); toast.success('分类已删除'); await q.reload(true); } catch (e) { toast.error(e); } };
  return (
    <>
      <PageHeader title="素材中心" icon={PackageOpen} sub="管理平台公共与各机构的创意素材（图片 / 视频 / 音频 / 文档 / 模板），机构端素材中心会读取已发布的素材。" actions={<div className="row wrap" style={{ gap: 8 }}><Button variant="outline" icon={Layers} onClick={() => setCatModal(true)}>分类管理</Button><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button><Button icon={Plus} onClick={() => open(null)}>上传 / 添加素材</Button></div>} />
      <div className="grid g4 mb16">
        <StatCard label="素材总数" value={fmtNum(stats.total)} icon={PackageOpen} tone="purple" hint={`已发布 ${stats.pub} 个`} />
        <StatCard label="素材分类" value={fmtNum(stats.cats)} icon={Layers} tone="blue" hint="用于机构端按分类筛选素材" />
        <StatCard label="累计下载" value={fmtNum(stats.downloads)} icon={Download} tone="green" hint="机构端点击下载 / 复制的次数" />
        <StatCard label="平台公共素材" value={fmtNum(materials.filter((m) => !m.org_id).length)} icon={Globe2} tone="amber" hint="全部机构可用；其余为机构专属素材" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索素材标题、标签、地址…" width={230} />
          <Select value={type} onChange={(e) => setType(e.target.value)} placeholder="全部类型" options={Object.entries(MATERIAL_TYPES).map(([value, [label]]) => ({ value, label }))} style={{ width: 'auto', minWidth: 100 }} />
          <Select value={cat} onChange={(e) => setCat(e.target.value)} placeholder="全部分类" options={categories.map((c) => ({ value: String(c.id), label: c.name }))} style={{ width: 'auto', minWidth: 110 }} />
          <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部归属" options={[{ value: 'global', label: '平台公共' }, ...orgs.map((o) => ({ value: String(o.id), label: o.name }))]} style={{ width: 'auto', minWidth: 140 }} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }]} style={{ width: 'auto', minWidth: 100 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} / {materials.length} 个素材</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载素材…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={materials.length === 0 ? '还没有创意素材' : '没有符合条件的素材'} emptyDesc={materials.length === 0 ? '点击右上角“上传 / 添加素材”，录入平台公共素材或机构专属素材。' : '调整筛选条件后再试。'} columns={[
              { key: 'title', title: '素材', render: (m) => { const [, Icon, tone] = MATERIAL_TYPES[m.type] || MATERIAL_TYPES.other; const tags = parseTags(m.tags); return <div className="row" style={{ gap: 10 }}><div style={{ width: 40, height: 40, borderRadius: 12, background: '#f1f4fb', display: 'grid', placeItems: 'center', color: '#6b7a99', flex: '0 0 auto' }}><Icon size={19} /></div><div><div className="row" style={{ gap: 6 }}><b style={{ fontSize: 13.5 }}>{m.title}</b><Badge tone={tone}>{MATERIAL_TYPES[m.type]?.[0] || m.type || '其他'}</Badge></div><div className="row wrap" style={{ gap: 4, marginTop: 4 }}>{tags.slice(0, 4).map((t, i) => <span key={i} className="small muted" style={{ background: '#f4f6fb', borderRadius: 6, padding: '1px 6px' }}>#{t}</span>)}{tags.length === 0 ? <span className="small muted">暂无标签</span> : null}</div></div></div>; } },
              { key: 'category', title: '分类', render: (m) => <span className="small">{catMap[Number(m.category_id)] || '未分类'}</span> },
              { key: 'scope', title: '归属', render: (m) => <ScopeBadge orgId={m.org_id} orgMap={orgMap} /> },
              { key: 'url', title: '素材地址', render: (m) => m.url ? <a className="small" href={m.url} target="_blank" rel="noreferrer" style={{ color: 'var(--primary)', display: 'inline-block', maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }} title={m.url}>{m.url}</a> : <span className="small muted">—</span> },
              { key: 'downloads', title: '下载', align: 'right', render: (m) => <span className="mono small">{fmtNum(m.downloads || 0)}</span> },
              { key: 'status', title: '状态', render: (m) => { const [label, tone] = PUBLISH_LABEL[m.status] || [m.status, 'gray']; return <Badge tone={tone} dot>{label}</Badge>; } },
              { key: 'created_at', title: '添加时间', render: (m) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(m.created_at)}</span> },
              { key: '__ops', title: '操作', width: 1, render: (m) => <div className="actions"><Button size="sm" variant="ghost" icon={Eye} onClick={() => setViewing(m)}>预览</Button><Button size="sm" variant="ghost" icon={Pencil} onClick={() => open(m)}>编辑</Button><Button size="sm" variant="ghost" onClick={() => toggleStatus(m)}>{m.status === 'published' ? '下线' : '发布'}</Button><Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => remove(m)}>删除</Button></div> },
            ]} />
          </div>
        )}
      </div>

      <Modal open={!!modal} title={modal?.id ? '编辑素材' : '添加素材'} onClose={() => setModal(null)} width={580}
        footer={<><Button variant="outline" onClick={() => setModal(null)}>取消</Button><Button icon={Save} loading={busy} onClick={save}>{modal?.id ? '保存修改' : '添加素材'}</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          {err ? <div className="login-err">{err}</div> : null}
          <div className="form-grid">
            <Field label="素材标题" required className="span2"><Input value={f.title || ''} onChange={(e) => setF((x) => ({ ...x, title: e.target.value }))} maxLength={80} placeholder="例如：卡通小机器人素材包" /></Field>
            <Field label="素材类型"><Select value={f.type || 'image'} onChange={(e) => setF((x) => ({ ...x, type: e.target.value }))} options={Object.entries(MATERIAL_TYPES).map(([value, [label]]) => ({ value, label }))} /></Field>
            <Field label="素材分类"><Select value={f.category_id || ''} onChange={(e) => setF((x) => ({ ...x, category_id: e.target.value }))} placeholder="未分类" options={categories.map((c) => ({ value: String(c.id), label: c.name }))} /></Field>
            <Field label="归属" hint="不选则为平台公共素材，全部机构可用"><Select value={f.org_id || ''} onChange={(e) => setF((x) => ({ ...x, org_id: e.target.value }))} options={[{ value: '', label: '平台公共（全部机构可用）' }, ...orgs.map((o) => ({ value: String(o.id), label: o.name }))]} /></Field>
            <Field label="发布状态"><Select value={f.status || 'published'} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))} options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }]} /></Field>
            <Field label="素材地址 URL" required className="span2" hint="本地演示环境不会自动上传文件，可填写站内路径或示例地址用于展示"><Input value={f.url || ''} onChange={(e) => setF((x) => ({ ...x, url: e.target.value }))} placeholder="https://example.invalid/materials/robot.svg 或 /assets/demo.png" /></Field>
            <Field label="封面地址（选填）" className="span2"><Input value={f.cover || ''} onChange={(e) => setF((x) => ({ ...x, cover: e.target.value }))} placeholder="封面图 URL，留空则使用默认图标" /></Field>
            <Field label="标签（用逗号分隔）" className="span2"><Input value={f.tags || ''} onChange={(e) => setF((x) => ({ ...x, tags: e.target.value }))} placeholder="机器人, 卡通, 背景透明" /></Field>
          </div>
        </div>
      </Modal>

      <Modal open={!!viewing} title={viewing ? `素材预览 · ${viewing.title}` : ''} onClose={() => setViewing(null)} width={520}
        footer={<><Button variant="outline" onClick={() => setViewing(null)}>关闭</Button>{viewing?.url ? <a className="btn btn-ghost" href={viewing.url} target="_blank" rel="noreferrer"><ExternalLink size={14} /> 打开地址</a> : null}</>}>
        {viewing ? <div className="stack" style={{ gap: 12 }}>
          <div style={{ height: 180, borderRadius: 14, background: 'linear-gradient(135deg,#eef1ff,#f8f3ff)', display: 'grid', placeItems: 'center', color: 'var(--primary)' }}>{viewing.cover ? <img src={viewing.cover} alt={viewing.title} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 12 }} /> : (() => { const Icon = MATERIAL_TYPES[viewing.type]?.[1] || PackageOpen; return <Icon size={54} strokeWidth={1.4} />; })()}</div>
          <div className="row wrap" style={{ gap: 6 }}><Badge tone={MATERIAL_TYPES[viewing.type]?.[2] || 'gray'}>{MATERIAL_TYPES[viewing.type]?.[0] || viewing.type}</Badge><Badge tone="blue">{catMap[Number(viewing.category_id)] || '未分类'}</Badge><ScopeBadge orgId={viewing.org_id} orgMap={orgMap} /></div>
          <div className="small"><span className="muted">素材地址：</span><span className="mono" style={{ wordBreak: 'break-all' }}>{viewing.url || '—'}</span></div>
          <div className="small"><span className="muted">标签：</span>{parseTags(viewing.tags).join('、') || '—'}</div>
          <div className="small muted">添加于 {fmtTime(viewing.created_at)} · 累计下载 {fmtNum(viewing.downloads || 0)} 次</div>
        </div> : null}
      </Modal>

      <Modal open={catModal} title="素材分类管理" onClose={() => setCatModal(false)} width={460} footer={<Button variant="outline" onClick={() => setCatModal(false)}>关闭</Button>}>
        <div className="stack" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 8 }}><Input value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="输入新分类名称，例如：背景素材" onKeyDown={(e) => { if (e.key === 'Enter') addCat(); }} /><Button icon={FolderPlus} loading={catBusy} onClick={addCat}>添加</Button></div>
          {categories.length === 0 ? <EmptyState icon={Layers} title="还没有素材分类" desc="在上方输入名称添加第一个分类。" /> : categories.map((c) => <div key={c.id} className="row between" style={{ padding: '9px 12px', background: '#f8f9fd', borderRadius: 11 }}><span className="row" style={{ gap: 8 }}><Layers size={15} className="muted" /><b style={{ fontSize: 13.5 }}>{c.name}</b><span className="small muted">排序 {c.sort ?? 0} · {materials.filter((m) => Number(m.category_id) === Number(c.id)).length} 个素材</span></span><Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => removeCat(c)}>删除</Button></div>)}
        </div>
      </Modal>
    </>
  );
}
// 兼容平台“创意素材中心”命名
export function SuperCreativeOrMaterials() { return <SuperMaterials />; }

/* ============================================================
   宣传物料
============================================================ */
export function SuperPromo() {
  const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(async () => { const r = await api('/admin/promo-materials?page_size=200'); return r.data || []; }, []);
  const { orgs, orgMap } = useOrgs();
  const [search, setSearch] = useState(''); const [usage, setUsage] = useState(''); const [org, setOrg] = useState(''); const [status, setStatus] = useState('');
  const [modal, setModal] = useState(null); const [f, setF] = useState({}); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [viewing, setViewing] = useState(null);
  const list = q.data || [];
  const stats = useMemo(() => ({ total: list.length, pub: list.filter((m) => m.status === 'published').length, downloads: list.reduce((s, m) => s + Number(m.downloads || 0), 0), global: list.filter((m) => !m.org_id).length }), [list]);
  const rows = useMemo(() => list.filter((m) => {
    if (usage && m.usage !== usage) return false;
    if (status && m.status !== status) return false;
    if (org === 'global' ? !!m.org_id : org && String(m.org_id) !== org) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${m.title || ''}${m.usage || ''}${m.description || ''}`.toLowerCase().includes(k); }
    return true;
  }), [list, usage, status, org, search]);
  const open = (m) => { setErr(''); if (m) { setModal({ id: m.id }); setF({ title: m.title || '', usage: m.usage || 'poster', org_id: m.org_id ? String(m.org_id) : '', cover: m.cover || '', description: m.description || '', url: m.url || '', sort: m.sort ?? 0, status: m.status || 'published', downloads: m.downloads ?? 0 }); } else { setModal({}); setF({ title: '', usage: 'poster', org_id: '', cover: '', description: '', url: '', sort: list.length + 1, status: 'published', downloads: 0 }); } };
  const save = async () => {
    setErr(''); if (!f.title?.trim()) { setErr('请填写物料标题'); return; }
    setBusy(true);
    const body = { title: f.title.trim(), usage: f.usage || 'poster', org_id: f.org_id ? Number(f.org_id) : null, cover: f.cover?.trim() || '', description: f.description || '', url: f.url?.trim() || '', sort: Number(f.sort) || 0, status: f.status || 'published', downloads: Number(f.downloads) || 0 };
    try { if (modal?.id) await api(`/admin/promo-materials/${modal.id}`, { method: 'PUT', body }); else await api('/admin/promo-materials', { method: 'POST', body }); toast.success(modal?.id ? '宣传物料已保存' : '宣传物料已添加'); setModal(null); await q.reload(true); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const remove = async (m) => { const ok = await confirm({ title: '删除宣传物料', danger: true, okText: '确认删除', message: `确定删除宣传物料「${m.title}」吗？机构端将不再展示该物料。` }); if (!ok) return; try { await api(`/admin/promo-materials/${m.id}`, { method: 'DELETE' }); toast.success('宣传物料已删除'); await q.reload(true); } catch (e) { toast.error(e); } };
  const toggleStatus = async (m) => { try { await api(`/admin/promo-materials/${m.id}`, { method: 'PUT', body: { status: m.status === 'published' ? 'draft' : 'published' } }); toast.success(m.status === 'published' ? '物料已下线' : '物料已发布'); await q.reload(true); } catch (e) { toast.error(e); } };
  return (
    <>
      <PageHeader title="宣传物料" icon={Megaphone} sub="管理平台公共与机构的招生宣传物料（海报、横幅、传单、朋友圈素材、短视频等），机构端可按下载量参考使用。" actions={<div className="row wrap" style={{ gap: 8 }}><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button><Button icon={Plus} onClick={() => open(null)}>新增宣传物料</Button></div>} />
      <div className="grid g4 mb16">
        <StatCard label="物料总数" value={fmtNum(stats.total)} icon={Megaphone} tone="purple" hint={`已发布 ${stats.pub} 个`} />
        <StatCard label="平台公共物料" value={fmtNum(stats.global)} icon={Globe2} tone="blue" hint="全部机构可在宣传物料页查看" />
        <StatCard label="机构专属物料" value={fmtNum(stats.total - stats.global)} icon={Building2} tone="green" hint="仅归属机构可见" />
        <StatCard label="累计下载" value={fmtNum(stats.downloads)} icon={Download} tone="amber" hint="机构端点击下载次数" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索物料标题、用途、说明…" width={230} />
          <Select value={usage} onChange={(e) => setUsage(e.target.value)} placeholder="全部用途" options={Object.entries(PROMO_USAGES).map(([value, label]) => ({ value, label }))} style={{ width: 'auto', minWidth: 110 }} />
          <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部归属" options={[{ value: 'global', label: '平台公共' }, ...orgs.map((o) => ({ value: String(o.id), label: o.name }))]} style={{ width: 'auto', minWidth: 140 }} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }]} style={{ width: 'auto', minWidth: 100 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} / {list.length} 个物料</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载宣传物料…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={list.length === 0 ? '还没有宣传物料' : '没有符合条件的物料'} emptyDesc={list.length === 0 ? '点击右上角“新增宣传物料”，创建用于招生的海报、横幅或朋友圈素材。' : '调整筛选条件后再试。'} columns={[
              { key: 'title', title: '物料', render: (m) => <div className="row" style={{ gap: 10 }}><div style={{ width: 40, height: 40, borderRadius: 12, background: 'linear-gradient(135deg,#fff1e6,#ffe4ec)', color: '#e8508f', display: 'grid', placeItems: 'center', flex: '0 0 auto' }}><Megaphone size={18} /></div><div><b style={{ fontSize: 13.5 }}>{m.title}</b><div className="small muted" style={{ marginTop: 3, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.description || '暂无说明'}</div></div></div> },
              { key: 'usage', title: '用途', render: (m) => <Badge tone="pink">{PROMO_USAGES[m.usage] || m.usage || '其他'}</Badge> },
              { key: 'scope', title: '归属', render: (m) => <ScopeBadge orgId={m.org_id} orgMap={orgMap} /> },
              { key: 'sort', title: '排序', align: 'right', render: (m) => <span className="mono small">{m.sort ?? 0}</span> },
              { key: 'downloads', title: '下载', align: 'right', render: (m) => <span className="mono small">{fmtNum(m.downloads || 0)}</span> },
              { key: 'status', title: '状态', render: (m) => { const [label, tone] = PUBLISH_LABEL[m.status] || [m.status, 'gray']; return <Badge tone={tone} dot>{label}</Badge>; } },
              { key: '__ops', title: '操作', width: 1, render: (m) => <div className="actions"><Button size="sm" variant="ghost" icon={Eye} onClick={() => setViewing(m)}>预览</Button><Button size="sm" variant="ghost" icon={Pencil} onClick={() => open(m)}>编辑</Button><Button size="sm" variant="ghost" onClick={() => toggleStatus(m)}>{m.status === 'published' ? '下线' : '发布'}</Button><Button size="sm" variant="ghost-danger" icon={Trash2} onClick={() => remove(m)}>删除</Button></div> },
            ]} />
          </div>
        )}
      </div>

      <Modal open={!!modal} title={modal?.id ? '编辑宣传物料' : '新增宣传物料'} onClose={() => setModal(null)} width={580}
        footer={<><Button variant="outline" onClick={() => setModal(null)}>取消</Button><Button icon={Save} loading={busy} onClick={save}>{modal?.id ? '保存修改' : '添加物料'}</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          {err ? <div className="login-err">{err}</div> : null}
          <div className="form-grid">
            <Field label="物料标题" required className="span2"><Input value={f.title || ''} onChange={(e) => setF((x) => ({ ...x, title: e.target.value }))} maxLength={80} placeholder="例如：2027 寒假少儿编程招生海报" /></Field>
            <Field label="用途类型"><Select value={f.usage || 'poster'} onChange={(e) => setF((x) => ({ ...x, usage: e.target.value }))} options={Object.entries(PROMO_USAGES).map(([value, label]) => ({ value, label }))} /></Field>
            <Field label="归属" hint="不选则为平台公共物料，全部机构可见"><Select value={f.org_id || ''} onChange={(e) => setF((x) => ({ ...x, org_id: e.target.value }))} options={[{ value: '', label: '平台公共（全部机构可用）' }, ...orgs.map((o) => ({ value: String(o.id), label: o.name }))]} /></Field>
            <Field label="排序（越小越靠前）"><Input type="number" value={f.sort ?? 0} onChange={(e) => setF((x) => ({ ...x, sort: e.target.value }))} /></Field>
            <Field label="状态"><Select value={f.status || 'published'} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))} options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }]} /></Field>
            <Field label="封面地址（选填）" className="span2"><Input value={f.cover || ''} onChange={(e) => setF((x) => ({ ...x, cover: e.target.value }))} placeholder="封面图 URL；本地演示可为空，由前端渲染示意海报" /></Field>
            <Field label="物料地址 / 下载链接（选填）" className="span2"><Input value={f.url || ''} onChange={(e) => setF((x) => ({ ...x, url: e.target.value }))} placeholder="示例地址或站内路径；为空时机构端仅展示预览" /></Field>
            <Field label="物料说明" className="span2"><Textarea rows={3} value={f.description || ''} onChange={(e) => setF((x) => ({ ...x, description: e.target.value }))} placeholder="介绍物料的尺寸、使用场景与注意事项" /></Field>
          </div>
        </div>
      </Modal>

      <Modal open={!!viewing} title={viewing ? `物料预览 · ${viewing.title}` : ''} onClose={() => setViewing(null)} width={520} footer={<><Button variant="outline" onClick={() => setViewing(null)}>关闭</Button>{viewing?.url ? <a className="btn btn-ghost" href={viewing.url} target="_blank" rel="noreferrer"><ExternalLink size={14} /> 打开链接</a> : null}</>}>
        {viewing ? <div className="stack" style={{ gap: 12 }}>
          <div style={{ borderRadius: 16, overflow: 'hidden', background: 'linear-gradient(135deg,#6c5ce7,#a78bfa 55%,#f472b6)', color: '#fff', padding: '26px 22px', minHeight: 160, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
            <div><div style={{ fontSize: 11.5, opacity: 0.85, letterSpacing: 1 }}>{PROMO_USAGES[viewing.usage] || '宣传物料'} · {viewing.org_id ? (orgMap?.[Number(viewing.org_id)]?.name || '机构专属') : '咔咔创客平台'}</div><div style={{ fontSize: 21, fontWeight: 800, marginTop: 8, lineHeight: 1.35 }}>{viewing.title}</div></div>
            <div style={{ fontSize: 12.5, opacity: 0.9, marginTop: 18 }}>{viewing.description || '在机构端宣传物料页可查看完整预览与下载。'}</div>
          </div>
          <div className="row wrap" style={{ gap: 6 }}><Badge tone="pink">{PROMO_USAGES[viewing.usage] || viewing.usage}</Badge><ScopeBadge orgId={viewing.org_id} orgMap={orgMap} /><Badge tone={PUBLISH_LABEL[viewing.status]?.[1] || 'gray'}>{PUBLISH_LABEL[viewing.status]?.[0] || viewing.status}</Badge></div>
          <div className="small muted">累计下载 {fmtNum(viewing.downloads || 0)} 次 · 排序 {viewing.sort ?? 0}</div>
        </div> : null}
      </Modal>
    </>
  );
}

/* ============================================================
   平台管理员
============================================================ */
export function SuperAdmins() {
  const toast = useToast(); const confirm = useConfirm(); const { user: me } = useAuth();
  const q = useAsync(async () => { const r = await api('/admin/users?role=platform_admin&page_size=200'); return r.data || []; }, []);
  const [search, setSearch] = useState(''); const [modal, setModal] = useState(null); const [f, setF] = useState({ name: '', phone: '', password: '', status: 'active' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [pwdUser, setPwdUser] = useState(null); const [newPwd, setNewPwd] = useState(''); const [pwdBusy, setPwdBusy] = useState(false);
  const admins = q.data || [];
  const rows = useMemo(() => admins.filter((a) => { if (!search.trim()) return true; const k = search.trim().toLowerCase(); return `${a.name || ''}${a.phone || ''}`.toLowerCase().includes(k); }), [admins, search]);
  const open = (a) => { setErr(''); if (a) { setModal({ id: a.id, self: Number(a.id) === Number(me?.id) }); setF({ name: a.name || '', phone: a.phone || '', password: '', status: a.status || 'active' }); } else { setModal({}); setF({ name: '', phone: '', password: '', status: 'active' }); } };
  const save = async () => {
    setErr('');
    if (!f.name.trim()) { setErr('请填写管理员姓名'); return; }
    if (!/^1\d{10}$/.test(String(f.phone).trim())) { setErr('请输入 11 位手机号（登录账号）'); return; }
    if (!modal?.id && String(f.password || '').length < 6) { setErr('初始密码至少 6 位'); return; }
    if (modal?.id && f.password && String(f.password).length < 6) { setErr('新密码至少 6 位'); return; }
    setBusy(true);
    try {
      if (modal?.id) { const body = { name: f.name.trim(), phone: f.phone.trim() }; if (!modal.self) body.status = f.status; if (f.password) body.password = String(f.password); await api(`/admin/users/${modal.id}`, { method: 'PUT', body }); toast.success('管理员信息已保存'); }
      else { await api('/admin/users', { method: 'POST', body: { name: f.name.trim(), phone: f.phone.trim(), password: String(f.password), role: 'platform_admin', status: 'active' } }); toast.success('平台管理员已创建，请妥善告知初始密码'); }
      setModal(null); await q.reload(true);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const toggle = async (a) => {
    const disabling = a.status !== 'disabled';
    if (disabling) { const ok = await confirm({ title: '禁用平台管理员', danger: true, okText: '确认禁用', message: `确定禁用平台管理员「${a.name}」（${a.phone}）吗？禁用后该管理员将立即无法登录平台管理端。` }); if (!ok) return; }
    try { await api(`/admin/users/${a.id}`, { method: 'PUT', body: { status: disabling ? 'disabled' : 'active' } }); toast.success(disabling ? `已禁用「${a.name}」` : `已恢复「${a.name}」`); await q.reload(true); } catch (e) { toast.error(e); }
  };
  const openPwd = (a) => { setPwdUser(a); setNewPwd(''); setErr(''); };
  const savePwd = async () => { if (String(newPwd).length < 6) { setErr('新密码至少 6 位'); return; } setPwdBusy(true); try { await api(`/admin/users/${pwdUser.id}`, { method: 'PUT', body: { password: String(newPwd) } }); toast.success(`已重置「${pwdUser.name}」的登录密码`); setPwdUser(null); } catch (e) { setErr(e.message); } finally { setPwdBusy(false); } };
  return (
    <>
      <PageHeader title="平台管理员" icon={UserCog} sub="管理可登录平台管理端的最高权限账号：新增管理员、修改姓名与手机号、启用 / 禁用或重置密码。" actions={<div className="row wrap" style={{ gap: 8 }}><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button><Button icon={Plus} onClick={() => open(null)}>新增平台管理员</Button></div>} />
      <div className="grid g3 mb16">
        <StatCard label="平台管理员总数" value={fmtNum(admins.length)} icon={UserCog} tone="purple" hint="拥有平台管理端全部权限" />
        <StatCard label="正常状态" value={fmtNum(admins.filter((a) => a.status === 'active').length)} icon={ShieldCheck} tone="green" hint="可正常登录平台管理端" />
        <StatCard label="已禁用" value={fmtNum(admins.filter((a) => a.status === 'disabled').length)} icon={CircleSlash2} tone="red" hint="被禁用后将无法登录" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索姓名、手机号…" width={240} /><div className="spacer" /><span className="small muted">共 {rows.length} 位管理员</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载管理员…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText="没有找到平台管理员" columns={[
              { key: 'name', title: '管理员', render: (a) => <div className="row" style={{ gap: 10 }}><div style={{ width: 36, height: 36, borderRadius: 11, background: 'linear-gradient(135deg,#6c5ce7,#9b8afb)', color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 800, flex: '0 0 auto' }}>{(a.name || 'A').slice(0, 1)}</div><div><div className="row" style={{ gap: 6 }}><b style={{ fontSize: 13.5 }}>{a.name}</b>{Number(a.id) === Number(me?.id) ? <Badge tone="blue">当前登录</Badge> : null}</div><div className="mono small muted" style={{ marginTop: 2 }}>{a.phone}</div></div></div> },
              { key: 'role', title: '身份', render: () => <Badge tone="purple"><ShieldCheck size={11} />平台管理员</Badge> },
              { key: 'status', title: '状态', render: (a) => a.status === 'disabled' ? <Badge tone="red" dot>已禁用</Badge> : a.status === 'active' ? <Badge tone="green" dot>正常</Badge> : <Badge tone="gray" dot>{a.status}</Badge> },
              { key: 'created_at', title: '创建时间', render: (a) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(a.created_at)}</span> },
              { key: 'last', title: '最近更新', render: (a) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(a.updated_at || a.created_at)}</span> },
              { key: '__ops', title: '操作', width: 1, render: (a) => <div className="actions"><Button size="sm" variant="ghost" icon={KeyRound} onClick={() => openPwd(a)}>重置密码</Button><Button size="sm" variant="ghost" icon={Pencil} onClick={() => open(a)}>编辑</Button>{Number(a.id) === Number(me?.id) ? <span className="small muted">当前账号不可禁用</span> : a.status === 'disabled' ? <Button size="sm" variant="ghost" icon={CheckCircle2} onClick={() => toggle(a)}>启用</Button> : <Button size="sm" variant="ghost-danger" icon={CircleSlash2} onClick={() => toggle(a)}>禁用</Button>}</div> },
            ]} />
          </div>
        )}
      </div>
      <div className="notice warning mt16"><AlertTriangle size={15} /><span>平台管理员拥有全平台数据的最高权限，请遵循最小授权原则，仅为必要人员开通账号，并定期更换高强度密码。当前登录管理员不能禁用自己或修改自己的管理员角色。</span></div>

      <Modal open={!!modal} title={modal?.id ? `编辑管理员 · ${f.name}` : '新增平台管理员'} onClose={() => setModal(null)} width={500} footer={<><Button variant="outline" onClick={() => setModal(null)}>取消</Button><Button icon={Save} loading={busy} onClick={save}>{modal?.id ? '保存修改' : '创建管理员'}</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          {err ? <div className="login-err">{err}</div> : null}
          <Field label="姓名" required><Input value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} maxLength={30} placeholder="真实姓名或工作称呼" /></Field>
          <Field label="手机号（登录账号）" required><Input value={f.phone} onChange={(e) => setF((x) => ({ ...x, phone: e.target.value.replace(/\D/g, '').slice(0, 11) }))} placeholder="11 位手机号" /></Field>
          <Field label={modal?.id ? '重置密码（选填，留空则不修改）' : '初始密码'} required={!modal?.id} hint="至少 6 位；请通过安全渠道告知管理员本人"><Input type="password" value={f.password} onChange={(e) => setF((x) => ({ ...x, password: e.target.value }))} placeholder={modal?.id ? '不修改请留空' : '至少 6 位'} autoComplete="new-password" /></Field>
          {modal?.id && !modal.self ? <Field label="账号状态"><Select value={f.status} onChange={(e) => setF((x) => ({ ...x, status: e.target.value }))} options={[{ value: 'active', label: '正常（可登录）' }, { value: 'disabled', label: '已禁用（不可登录）' }]} /></Field> : null}
          {!modal?.id ? <div className="notice info" style={{ marginBottom: 0 }}><Info size={15} /><span>新管理员创建后即拥有平台管理端全部菜单权限，其登录身份为「平台管理员」。</span></div> : null}
        </div>
      </Modal>

      <Modal open={!!pwdUser} title={pwdUser ? `重置密码 · ${pwdUser.name}` : ''} onClose={() => setPwdUser(null)} width={440} footer={<><Button variant="outline" onClick={() => setPwdUser(null)}>取消</Button><Button icon={KeyRound} loading={pwdBusy} onClick={savePwd}>确认重置密码</Button></>}>
        <div className="stack" style={{ gap: 12 }}>
          {err ? <div className="login-err">{err}</div> : null}
          <div className="small">为平台管理员 <b>{pwdUser?.name}</b>（<span className="mono">{pwdUser?.phone}</span>）设置一个新的登录密码。</div>
          <Field label="新密码" required hint="至少 6 位"><Input type="password" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} placeholder="输入新密码" autoComplete="new-password" /></Field>
          {Number(pwdUser?.id) === Number(me?.id) ? <div className="notice warning" style={{ marginBottom: 0 }}><AlertTriangle size={15} /><span>你正在修改自己的登录密码，保存后请使用新密码重新登录。</span></div> : null}
        </div>
      </Modal>
    </>
  );
}
