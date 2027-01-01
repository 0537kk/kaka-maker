import {brand, isDefaultBrand} from './brand.js';
// 咔咔创客 · 通用组件（原创）
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  X, Plus, Pencil, Trash2, Search, Check, AlertCircle, Info, CheckCircle2, Loader2, LogOut, Menu, Inbox as InboxIcon, RefreshCw,
} from 'lucide-react';
import { api, ROLE_LABEL } from './api.js';

export function BrandLogo() {
  return isDefaultBrand
    ? <span className="brand-logo brand-mascot" aria-hidden="true" />
    : <span className="brand-logo brand-initial" aria-hidden="true">{brand.mark}<i /></span>;
}

export function BrandIdentity() {
  return (
    <>
      <BrandLogo />
      <div>
        <div className="brand-name">{brand.product_name}</div>
        <div className="brand-sub">{brand.name_en} CLOUD</div>
      </div>
    </>
  );
}

/* ---------------- Toast ---------------- */
const ToastCtx = createContext(null);
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((type, text) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, type, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), type === 'error' ? 4600 : 2800);
  }, []);
  const toast = useMemo(() => ({ success: (t) => push('success', t), error: (t) => push('error', typeof t === 'string' ? t : t?.message || '操作失败'), info: (t) => push('info', t) }), [push]);
  return (
    <ToastCtx.Provider value={toast}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            {t.type === 'success' ? <CheckCircle2 size={16} /> : t.type === 'error' ? <AlertCircle size={16} /> : <Info size={16} />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export function useToast() { return useContext(ToastCtx); }

/* ---------------- Confirm ---------------- */
const ConfirmCtx = createContext(null);
export function ConfirmProvider({ children }) {
  const [state, setState] = useState(null);
  const resolver = useRef(null);
  const confirm = useCallback((opts) => new Promise((resolve) => {
    resolver.current = resolve;
    setState({ okText: '确认', cancelText: '取消', danger: false, ...opts });
  }), []);
  const close = (val) => { setState(null); resolver.current?.(val); resolver.current = null; };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Modal open={!!state} title={state?.title || '请确认'} onClose={() => close(false)} width={420}
        footer={<>
          <Button variant="outline" onClick={() => close(false)}>{state?.cancelText}</Button>
          <Button variant={state?.danger ? 'danger' : 'primary'} onClick={() => close(true)}>{state?.okText}</Button>
        </>}>
        <div style={{ color: 'var(--ink-2)', lineHeight: 1.8, whiteSpace: 'pre-wrap' }}>{state?.message}</div>
      </Modal>
    </ConfirmCtx.Provider>
  );
}
export function useConfirm() { return useContext(ConfirmCtx); }

/* ---------------- 基础控件 ---------------- */
export function Button({ variant = 'primary', size, icon: Icon, loading, children, className = '', ...rest }) {
  return (
    <button className={`btn ${variant !== 'primary' ? variant : ''} ${size || ''} ${className}`} {...rest} disabled={rest.disabled || loading}>
      {loading ? <Loader2 size={14} className="spin-ico" style={{ animation: 'spin .8s linear infinite' }} /> : Icon ? <Icon size={size === 'sm' ? 13 : 15} /> : null}
      {children}
    </button>
  );
}
export function Badge({ tone = 'gray', dot, children, style }) {
  return <span className={`badge ${tone} ${dot ? 'dot' : ''}`} style={style}>{children}</span>;
}
export function Field({ label, required, hint, className = '', children }) {
  return (
    <div className={`field ${className}`}>
      {label ? <label>{label}{required ? <span className="req">*</span> : null}</label> : null}
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}
export const Input = React.forwardRef(({ className = '', ...p }, ref) => <input ref={ref} className={`input ${className}`} {...p} />);
export function Textarea({ className = '', ...p }) { return <textarea className={`textarea ${className}`} {...p} />; }
export function Select({ options = [], placeholder, className = '', children, ...p }) {
  return (
    <select className={`select ${className}`} {...p}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map((o) => Array.isArray(o)
        ? <option key={String(o[0])} value={o[0]}>{o[1]}</option>
        : <option key={String(o.value)} value={o.value}>{o.label}</option>)}
      {children}
    </select>
  );
}
export function Switch({ checked, onChange, disabled }) {
  return <button type="button" disabled={disabled} className={`switch ${checked ? 'on' : ''}`} onClick={() => onChange?.(!checked)} aria-pressed={!!checked} />;
}
export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs">
      {tabs.map((t) => (
        <button key={t.key} type="button" className={`tab ${value === t.key ? 'active' : ''}`} onClick={() => onChange(t.key)}>
          {t.icon ? <t.icon size={14} /> : null}{t.label}
          {t.count !== undefined && t.count !== null ? <span className="cnt">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}
export function SearchBox({ value, onChange, placeholder = '搜索…', width = 240 }) {
  return (
    <div className="searchbox">
      <Search size={15} />
      <input className="input" style={{ width }} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </div>
  );
}
export function PageHeader({ title, sub, icon: Icon, actions }) {
  return (
    <div className="page-head">
      <div>
        <h1>{Icon ? <span className="ph-ico"><Icon size={19} /></span> : null}{title}</h1>
        {sub ? <div className="sub">{sub}</div> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}
export function StatCard({ label, value, icon: Icon, tone = 'purple', hint, onClick }) {
  return (
    <div className="card stat" onClick={onClick} style={onClick ? { cursor: 'pointer' } : undefined}>
      {Icon ? <div className={`stat-ico ${tone}`}><Icon size={20} /></div> : null}
      <div style={{ minWidth: 0 }}>
        <div className="stat-label">{label}</div>
        <div className="stat-value">{value}</div>
        {hint ? <div className="stat-hint">{hint}</div> : null}
      </div>
    </div>
  );
}
export function EmptyState({ icon: Icon = InboxIcon, title = '暂无数据', desc, action }) {
  return (
    <div className="empty">
      <div className="empty-ico"><Icon size={24} /></div>
      <h4>{title}</h4>
      {desc ? <div className="small" style={{ maxWidth: 420 }}>{desc}</div> : null}
      {action || null}
    </div>
  );
}
export function Loading({ text = '加载中…' }) {
  return <div className="loading"><span className="spinner" />{text}</div>;
}
export function Avatar({ name = '?', size = '', tone = '' , src }) {
  if (src) return <span className={`avatar ${size} ${tone}`} style={{ backgroundImage: `url(${src})`, backgroundSize: 'cover' }} />;
  const ch = String(name).trim().slice(0, 1) || '?';
  return <span className={`avatar ${size} ${tone}`}>{ch}</span>;
}

/* ---------------- Modal ---------------- */
export function Modal({ open, title, onClose, children, footer, width = 520, className = '' }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`modal ${className}`} style={{ width }} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/* ---------------- DataTable ---------------- */
export function DataTable({ columns = [], rows = [], loading, rowKey = 'id', onRowClick, emptyText = '暂无数据', emptyDesc, emptyAction }) {
  if (loading && !rows.length) return <Loading />;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>{columns.map((c) => <th key={c.key} style={{ width: c.width, textAlign: c.align }}>{c.title}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr className="empty-row"><td colSpan={Math.max(1, columns.length)}>
              <EmptyState title={emptyText} desc={emptyDesc} action={emptyAction} />
            </td></tr>
          ) : rows.map((r, i) => (
            <tr key={typeof rowKey === 'function' ? rowKey(r) : r[rowKey] ?? i} className={onRowClick ? 'clickable' : ''}
              onClick={onRowClick ? (e) => { if (e.target.closest('button,a,input,select,label')) return; onRowClick(r); } : undefined}>
              {columns.map((c) => (
                <td key={c.key} style={{ textAlign: c.align }} className={c.align === 'right' ? 'td-num' : ''}>{c.render ? c.render(r) : (r[c.key] ?? '—')}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------- 状态徽标 ---------------- */
const TONE = {
  active: 'green', published: 'green', paid: 'blue', activated: 'green', approved: 'green', success: 'green', live: 'green',
  pending: 'amber', draft: 'gray', closed: 'gray', archived: 'gray', ended: 'gray', void: 'gray', disabled: 'red', deleted: 'red',
  taken_down: 'red', rejected: 'red', failed: 'red', official: 'purple', school: 'blue', plaza: 'pink',
};
export function statusTone(s) { return TONE[s] || 'gray'; }
export function StatusBadge({ status, label }) {
  if (!status) return <span className="muted">—</span>;
  return <Badge tone={statusTone(status)} dot>{label || status}</Badge>;
}

/* ---------------- 配置驱动的 CRUD 页面 ---------------- */
export function CrudPage({
  title, sub, icon, endpoint, fields = [], columns, itemLabel = '记录', idKey = 'id', readOnly = false,
  canCreate = true, canEdit = true, canDelete = true, createText, toPayload, fromItem, rowActions, extraActions,
  searchKeys, defaultValues = {}, onSaved, deleteText, beforeSave, modalWidth = 560, filterFields = [],
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null); // { editing }
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [filters, setFilters] = useState({});
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api(endpoint);
      setRows(Array.isArray(res?.data) ? res.data : []);
    } catch (e) { toast.error(e); } finally { setLoading(false); }
  }, [endpoint, toast]);
  useEffect(() => { load(); }, [load]);

  const makeForm = (row) => {
    const base = { ...defaultValues };
    for (const f of fields) if (!(f.key in base)) base[f.key] = f.type === 'switch' ? false : f.type === 'checkboxgroup' ? [] : f.type === 'number' ? '' : '';
    if (row) {
      const mapped = fromItem ? fromItem(row) : row;
      for (const f of fields) {
        let v = mapped[f.key];
        if (f.type === 'switch') v = !!v;
        else if (f.type === 'checkboxgroup') v = Array.isArray(v) ? v : (v ? String(v).split(',').filter(Boolean) : []);
        else if (v === null || v === undefined) v = '';
        else if (typeof v === 'object') v = JSON.stringify(v);
        else v = String(v);
        base[f.key] = v;
      }
    }
    return base;
  };
  const openCreate = () => { setErr(''); setForm(makeForm(null)); setModal({ editing: null }); };
  const openEdit = (row) => { setErr(''); setForm(makeForm(row)); setModal({ editing: row }); };

  const buildPayload = () => {
    if (toPayload) return toPayload(form, modal?.editing);
    const out = {};
    for (const f of fields) {
      if (modal?.editing && f.createOnly) continue;
      let v = form[f.key];
      if (f.type === 'number') v = v === '' || v === null ? null : Number(v);
      if (f.type === 'switch') v = v ? 1 : 0;
      out[f.key] = v;
    }
    return out;
  };
  const save = async () => {
    setErr('');
    for (const f of fields) {
      if (modal?.editing && f.createOnly) continue;
      if (f.required && !(f.type === 'checkboxgroup' ? form[f.key]?.length : String(form[f.key] ?? '').trim())) {
        setErr(`请填写「${f.label}」`); return;
      }
    }
    try {
      const payload = buildPayload();
      if (beforeSave) await beforeSave(payload, modal?.editing);
      setSaving(true);
      if (modal?.editing) await api(`${endpoint}/${modal.editing[idKey]}`, { method: 'PUT', body: payload });
      else await api(endpoint, { method: 'POST', body: payload });
      toast.success(modal?.editing ? '已保存修改' : '已创建');
      setModal(null); await load(); onSaved?.();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const remove = async (row) => {
    const ok = await confirm({
      title: `删除${itemLabel}`, danger: true, okText: '删除',
      message: deleteText ? deleteText(row) : `确定删除「${row.name || row.title || row[idKey]}」吗？此操作可能不可恢复。`,
    });
    if (!ok) return;
    try { await api(`${endpoint}/${row[idKey]}`, { method: 'DELETE' }); toast.success('已删除'); await load(); onSaved?.(); }
    catch (e) { toast.error(e); }
  };

  let view = rows;
  if (filterFields.length) {
    view = view.filter((r) => filterFields.every((f) => !filters[f.key] || String(r[f.key] ?? '') === String(filters[f.key])));
  }
  if (q.trim()) {
    const k = q.trim().toLowerCase();
    const keys = searchKeys || fields.map((f) => f.key);
    view = view.filter((r) => keys.some((key) => String(r[key] ?? '').toLowerCase().includes(k)) || JSON.stringify(r).toLowerCase().includes(k));
  }
  const cols = columns || fields.filter((f) => !f.hiddenInTable && f.type !== 'password').map((f) => ({
    key: f.key, title: f.label, width: f.width,
    render: f.type === 'switch'
      ? (r) => <Badge tone={r[f.key] ? 'green' : 'gray'}>{r[f.key] ? (f.onLabel || '是') : (f.offLabel || '否')}</Badge>
      : f.type === 'select' ? (r) => <StatusBadge status={r[f.key]} label={f.options?.find((o) => String(o.value) === String(r[f.key]))?.label || r[f.key]} />
      : f.type === 'checkboxgroup' ? (r) => { const arr = Array.isArray(r[f.key]) ? r[f.key] : []; return <span className="small muted">{arr.length ? arr.map((x) => f.options?.find((o) => String(o.value) === String(x))?.label || x).join('、') : '—'}</span>; }
      : f.type === 'number' ? (r) => <span className="mono">{Number(r[f.key] ?? 0).toLocaleString('zh-CN')}</span>
      : undefined,
  }));
  const hasOps = !readOnly && (canEdit || canDelete || rowActions) || rowActions;

  return (
    <>
      <PageHeader title={title} sub={sub} icon={icon} actions={!readOnly ? (
        <>
          {extraActions ? extraActions(load) : null}
          {canCreate ? <Button icon={Plus} onClick={openCreate}>{createText || `新建${itemLabel}`}</Button> : null}
        </>
      ) : extraActions ? extraActions(load) : null} />
      <div className="card pad-0">
        <div style={{ padding: '14px 16px 0', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <SearchBox value={q} onChange={setQ} placeholder={`搜索${itemLabel}…`} />
          {filterFields.map((f) => (
            <Select key={f.key} value={filters[f.key] || ''} placeholder={f.placeholder || `全部${f.label}`}
              options={f.options} onChange={(e) => setFilters((s) => ({ ...s, [f.key]: e.target.value }))} style={{ width: 'auto', minWidth: 130 }} />
          ))}
          <div className="spacer" />
          <button type="button" className="icon-btn" onClick={load} title="刷新"><RefreshCw size={15} /></button>
        </div>
        <DataTable columns={hasOps ? [...cols, {
          key: '__ops', title: '操作', width: 1,
          render: (r) => (
            <div className="actions">
              {rowActions ? rowActions(r, load) : null}
              {!readOnly && canEdit ? <Button variant="ghost" size="sm" icon={Pencil} onClick={() => openEdit(r)}>编辑</Button> : null}
              {!readOnly && canDelete ? <Button variant="ghost-danger" size="sm" icon={Trash2} onClick={() => remove(r)}>删除</Button> : null}
            </div>
          ),
        }] : cols} rows={view} loading={loading} />
      </div>

      <Modal open={!!modal} title={modal?.editing ? `编辑${itemLabel}` : `新建${itemLabel}`} onClose={() => setModal(null)} width={modalWidth}
        footer={<><Button variant="outline" onClick={() => setModal(null)}>取消</Button><Button onClick={save} loading={saving}>{modal?.editing ? '保存' : '创建'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="form-grid">
          {fields.filter(f => !modal?.editing || !f.createOnly).map((f) => {
            const val = form[f.key];
            const set = (v) => setForm((s) => ({ ...s, [f.key]: v }));
            return (
              <Field key={f.key} label={f.label} required={f.required} hint={f.hint} className={f.span === 2 || f.type === 'textarea' || f.type === 'checkboxgroup' ? 'span2' : ''}>
                {f.renderInput ? f.renderInput(val,set,form) : f.type === 'textarea' ? <Textarea rows={f.rows || 3} value={val ?? ''} onChange={(e) => set(e.target.value)} placeholder={f.placeholder} />
                  : f.type === 'select' ? <Select value={val ?? ''} options={f.options} placeholder={f.placeholder} onChange={(e) => set(e.target.value)} />
                  : f.type === 'switch' ? <div className="row"><Switch checked={!!val} onChange={set} /><span className="small muted">{val ? (f.onLabel || '开启') : (f.offLabel || '关闭')}</span></div>
                  : f.type === 'checkboxgroup' ? (
                    <div className="check-group">
                      {f.options.map((o) => {
                        const arr = Array.isArray(val) ? val : [];
                        const checked = arr.includes(o.value);
                        return (
                          <label key={String(o.value)} className="check-item">
                            <input type="checkbox" checked={checked} onChange={() => set(checked ? arr.filter((x) => x !== o.value) : [...arr, o.value])} />
                            <span>{o.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  )
                  : <Input type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'} value={val ?? ''} onChange={(e) => set(e.target.value)} placeholder={f.placeholder} />}
              </Field>
            );
          })}
        </div>
      </Modal>
    </>
  );
}

/* ---------------- 应用外壳 ---------------- */
export function AppShell({ nav, children, onAccountSecurity }) {
  const { user, logout } = useAuthSafe();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [loc.pathname]);
  let best = null;
  for (const g of nav) for (const it of g.items) {
    if (loc.pathname === it.to || (it.matchPrefix && loc.pathname.startsWith(it.to)) ) {
      if (!best || it.to.length > best.to.length) best = it;
    }
  }
  return (
    <div className="shell">
      {open ? <div className="sidebar-mask" onClick={() => setOpen(false)} /> : null}
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand"><BrandIdentity /></div>
        <div className="brand-tag"><span style={{ width: 6, height: 6, borderRadius: '50%', background: '#8be28b' }} />云端控制台 · 本地演示版</div>
        <nav className="nav">
          {nav.map((g, gi) => (
            <div key={gi}>
              {g.title ? <div className="nav-title">{g.title}</div> : null}
              {g.items.map((it) => (
                <NavLink key={it.to} to={it.to} end={it.end} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                  {it.icon ? <it.icon size={16} /> : null}{it.label}
                  {it.badge ? <span className="nav-badge">{it.badge}</span> : null}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-user">
          <Avatar name={user?.name} tone="c1" />
          <div className="side-user-info">
            <div className="side-user-name">{user?.name || '用户'}</div>
            <div className="side-user-role">{ROLE_LABEL[user?.role] || user?.role}{user?.org_name ? ` · ${user.org_name}` : ''}</div>
          </div>
          <button type="button" className="side-logout" title="退出登录" onClick={logout}><LogOut size={16} /></button>
        </div>
      </aside>
      <div className="main-wrap">
        <header className="topbar">
          <div className="row">
            <button type="button" className="icon-btn menu-btn" onClick={() => setOpen(true)} aria-label="打开菜单"><Menu size={20} /></button>
            <div className="topbar-title">{best?.label || brand.product_name}<span className="muted" style={{ fontWeight: 400 }}> / {user?.role === 'platform_admin' ? '平台管理端' : '机构工作台'}</span></div>
          </div>
          <div className="topbar-right">
            {onAccountSecurity&&<Button variant="outline" size="sm" onClick={onAccountSecurity}>账号安全</Button>}
            <span className="env-pill">离线演示环境</span>
            <span>{new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })}</span>
          </div>
        </header>
        <div className="page">{children}</div>
      </div>
    </div>
  );
}

// 延迟读取 AuthContext，避免与 api.js / App.jsx 循环依赖
let authRef = null;
export function bindAuth(hook) { authRef = hook; }
function useAuthSafe() { return authRef ? authRef() : {}; }
