import {SERVICE_DATE_HINT,SEAT_HINT,changedServiceWindow,changedSeatCapacity,capacityLabel,seatUsage,serviceWindowView,institutionOperationError,isSeatConflict} from './institution-entitlements.js';
import {brand,brandText} from '../brand.js';
import { canAccessRoute } from '../permissions.js';
// 平台管理端 · 总览 / 机构 / 用户 / 平台管理员（原创）
import React, { useEffect,useMemo,useRef,useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  LayoutDashboard, Building2, Users, GraduationCap, BookOpen, FolderKanban, Sparkles, Trophy, Activity, Wallet,
  ArrowRight, ArrowUpRight, CircleDollarSign, TrendingUp, ShieldCheck, Clock, CheckCircle2, XCircle, LogIn, Layers, Info,
  RefreshCw, Smartphone, Receipt, UserCog, Star, Zap, BarChart3, AlertTriangle, UserPlus, Pencil, KeyRound, Plus,
  Search, ChevronLeft, Save, UserRound, Phone, MapPin, LockKeyhole, Power, X, Check, Ban, RotateCcw, Coins,
  CalendarDays, BadgeCheck, Crown, Server, Gauge, Eye, UserX, Network, Presentation, Inbox, Megaphone, Store,
  Database, Settings2, ListChecks, ArrowLeft, UserCheck, UserMinus,
} from 'lucide-react';
import { useAuth, ROLE_LABEL, fmtTime, fmtDate, fmtNum, fmtMoney, STATUS_LABEL, parseJsonField } from '../api.js';
import { PageHeader, StatCard, Badge, Button, Modal, Field, Input, Textarea, Select, Switch, SearchBox, EmptyState, Loading, Avatar, StatusBadge, CrudPage, DataTable, useToast, useConfirm } from '../components.jsx';
import { useAsync } from './OrgPages.jsx';
import { useOrgs, OrgName, OrgSelectOptions, MeterBar, roleLabel, USER_STATUS_LABEL, api } from './platformCommon.jsx';

/* ============================================================
   平台概览
============================================================ */
export function SuperDashboard() {
  const { user } = useAuth();
  const ov = useAsync(() => api('/admin/overview'), []);
  const { orgMap } = useOrgs();
  const d = ov.data;
  if (ov.loading && !d) return <><PageHeader title="平台概览" icon={LayoutDashboard} /><Loading text="正在汇总平台数据…" /></>;
  if (ov.error && !d) return <><PageHeader title="平台概览" icon={LayoutDashboard} /><EmptyState icon={AlertTriangle} title="加载平台概览失败" desc={ov.error.message} action={<Button onClick={() => ov.reload().catch(() => {})}>重试</Button>} /></>;
  if (!d) return null;
  const u = d.users || {}; const p = d.points || {};
  const roleRows = [{ key: 'platform_admin', label: '平台管理员', color: '#6c5ce7' }, { key: 'org_admin', label: '机构管理员', color: '#2f7cf6' }, { key: 'teacher', label: '老师', color: '#16a36a' }, { key: 'student', label: '学员', color: '#ff8a4c' }];
  const quick = [
    { to: '/admin/orgs', label: '机构管理', desc: '入驻机构、席位与运营服务期限', icon: Building2, color: '#6c5ce7', bg: '#f0edff' },
    { to: '/admin/plaza', label: '课程广场审核', desc: `${d.plaza_pending || 0} 门课程待审核`, icon: Sparkles, color: '#e8508f', bg: '#fff0f6' },
    { to: '/admin/hackathon', label: '黑客松审核', desc: `${d.hackathon_pending || 0} 件作品待评审`, icon: Trophy, color: '#d97706', bg: '#fff7e8' },
    { to: '/admin/works', label: '作品库', desc: `${d.works || 0} 件已发布作品`, icon: FolderKanban, color: '#2f7cf6', bg: '#edf5ff' },
    { to: '/admin/usage-records', label: '积分用量', desc: '按机构与模型查看消耗', icon: Activity, color: '#16a36a', bg: '#eafaf3' },
    { to: '/admin/risk-disabled-users', label: '风控禁用', desc: '查看与恢复被禁用账号', icon: UserX, color: '#ef4444', bg: '#fff1f1' },
  ];
  return (
    <>
      <PageHeader title="平台概览" icon={LayoutDashboard} sub="欢迎回来，这里汇总了平台上的机构、账号、课程、作品与积分使用情况。"
        actions={<Button variant="outline" icon={RefreshCw} onClick={() => ov.reload().catch(() => {})}>刷新数据</Button>} />
      <div style={{ background: 'linear-gradient(120deg,#1d1a52 0%,#3a2a8c 55%,#6d4bd8 100%)', borderRadius: 22, padding: '24px 26px', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 20, flexWrap: 'wrap', marginBottom: 16, position: 'relative', overflow: 'hidden' }}>
        <div style={{ position: 'absolute', right: -60, top: -70, width: 230, height: 230, borderRadius: '50%', background: 'rgba(255,255,255,.08)' }} />
        <div style={{ position: 'absolute', right: 120, bottom: -90, width: 190, height: 190, borderRadius: '50%', background: 'rgba(255,255,255,.06)' }} />
        <div style={{ position: 'relative', zIndex: 1 }}>
          <div style={{ fontSize: 12, letterSpacing: 1.3, opacity: .75, marginBottom: 6 }}>{brand.name_en} · PLATFORM CONSOLE</div>
          <h2 style={{ margin: 0, fontSize: 24, fontWeight: 800, color: '#fff' }}>{user?.name || '平台管理员'}，下午好 👋</h2>
          <p style={{ margin: '8px 0 0', opacity: .85, fontSize: 13.5, maxWidth: 560, lineHeight: 1.7 }}>平台目前有 {fmtNum(d.orgs?.active)} 家活跃机构、{fmtNum(u.total)} 个账号，已发布 {fmtNum(d.platform_admin !== undefined ? undefined : d.courses)} 门课程课程资源。积云池余额 {fmtNum(p.balance_total)} 积分，累计已消耗 {fmtNum(p.usage_points)} 积分。</p>
        </div>
        <div style={{ display: 'flex', gap: 10, position: 'relative', zIndex: 1, flexWrap: 'wrap' }}>
          {canAccessRoute(user,'/admin/orgs')?<Link to="/admin/orgs" className="btn" style={{ background: '#fff', color: '#3a2a8c', border: 0 }}><Building2 size={15} />机构管理</Link>:null}
          {canAccessRoute(user,'/admin/users')?<Link to="/admin/users" className="btn" style={{ background: 'rgba(255,255,255,.16)', color: '#fff', border: '1px solid rgba(255,255,255,.25)' }}><Users size={15} />用户管理</Link>:null}
          {canAccessRoute(user,'/admin/billing')?<Link to="/admin/billing" className="btn" style={{ background: 'rgba(255,255,255,.16)', color: '#fff', border: '1px solid rgba(255,255,255,.25)' }}><CircleDollarSign size={15} />计费与模型</Link>:null}
        </div>
      </div>

      <div className="grid g4 mb16">
        <StatCard label="入驻机构" value={fmtNum(d.orgs?.total)} icon={Building2} tone="purple" hint={`其中 ${fmtNum(d.orgs?.active)} 家活跃`} />
        <StatCard label="平台账号总数" value={fmtNum(u.total)} icon={Users} tone="blue" hint={`机构管理员 ${fmtNum(u.org_admin)} · 老师 ${fmtNum(u.teacher)} · 学员 ${fmtNum(u.student)}`} />
        <StatCard label="累计 AI 调用" value={fmtNum(p.calls)} icon={Activity} tone="green" hint={`共消耗 ${fmtNum(p.usage_points)} 积分`} />
        <StatCard label="机构积分池余额" value={fmtNum(p.balance_total)} icon={Coins} tone="orange" hint="所有机构当前余额合计" />
      </div>

      <div className="grid g4 mb16">
        <StatCard label="已发布作品" value={fmtNum(d.works)} icon={FolderKanban} tone="purple" hint="学员主动发布到作品社区" />
        <StatCard label="课程总数" value={fmtNum(d.courses)} icon={BookOpen} tone="blue" hint={`待审广场申请 ${fmtNum(d.plaza_pending)} 门`} />
        <StatCard label="班级总数" value={fmtNum(d.classes)} icon={GraduationCap} tone="green" hint={`待审黑客松作品 ${fmtNum(d.hackathon_pending)} 件`} />
        <StatCard label="今日成功登录" value={fmtNum(d.logins_today)} icon={LogIn} tone="amber" hint={`累计线上充值 ${fmtMoney(p.recharge_total)}`} />
      </div>

      <div className="split-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head"><h3><Zap size={16} color="var(--primary)" />快捷入口</h3><span className="small muted">常用管理动作</span></div>
          <div className="grid g2" style={{ gap: 12 }}>
            {quick.filter(it=>canAccessRoute(user,it.to)).map((it) => (
              <Link key={it.to} to={it.to} style={{ textDecoration: 'none', color: 'inherit', display: 'flex', gap: 12, alignItems: 'center', padding: '13px 14px', border: '1px solid var(--line)', borderRadius: 14, background: '#fff' }}>
                <div style={{ width: 38, height: 38, borderRadius: 12, background: it.bg, color: it.color, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' }}><it.icon size={18} /></div>
                <div style={{ minWidth: 0, flex: 1 }}><div style={{ fontWeight: 700, fontSize: 13.5 }}>{it.label}</div><div className="small muted ellipsis">{it.desc}</div></div>
                <ArrowUpRight size={15} color="#9aa1b8" />
              </Link>
            ))}
          </div>

          <div className="divider" />
          <div className="row between" style={{ marginBottom: 10 }}><h3 style={{ fontSize: 14 }}><BarChart3 size={15} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> 账号角色分布</h3><span className="small muted">共 {fmtNum(u.total)} 个有效账号</span></div>
          <div className="stack" style={{ gap: 11 }}>
            {roleRows.map((r) => { const n = Number(u[r.key] || 0); return (
              <div key={r.key} className="row" style={{ gap: 10 }}>
                <span className="small" style={{ width: 78, color: 'var(--ink-2)' }}>{r.label}</span>
                <div style={{ flex: 1 }}><MeterBar value={n} max={Math.max(1, Number(u.total || 0))} color={r.color} height={9} /></div>
                <span className="small mono" style={{ width: 54, textAlign: 'right', fontWeight: 700 }}>{fmtNum(n)}</span>
              </div>
            ); })}
          </div>
        </div>

        <div className="card pad-0">
          <div className="row between" style={{ padding: '16px 16px 10px' }}><h3 style={{ fontSize: 15 }}><Clock size={16} style={{ verticalAlign: -2, color: 'var(--blue)' }} /> 最近登录记录</h3>{canAccessRoute(user,'/admin/login-logs')?<Link to="/admin/login-logs" className="small" style={{ color: 'var(--primary)', textDecoration: 'none', fontWeight: 600 }}>查看全部 →</Link>:null}</div>
          {(d.recent_logins || []).length === 0 ? <EmptyState icon={LogIn} title="暂无登录记录" desc="有账号登录后，最近记录会显示在这里。" /> : (
            <div style={{ padding: '0 16px 14px' }} className="stack">
              {(d.recent_logins || []).map((l, i) => (
                <div key={l.id ?? i} className="row between" style={{ gap: 10, padding: '9px 0', borderBottom: '1px solid var(--line)' }}>
                  <div className="row" style={{ gap: 10, minWidth: 0 }}>
                    <div style={{ width: 32, height: 32, borderRadius: 10, background: l.result === 'success' ? '#eafaf3' : '#fff1f1', color: l.result === 'success' ? '#16a36a' : '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: '0 0 auto' }}>{l.result === 'success' ? <CheckCircle2 size={16} /> : <XCircle size={16} />}</div>
                    <div style={{ minWidth: 0 }}><div className="row" style={{ gap: 6 }}><b className="small mono">{l.phone || '—'}</b><Badge tone="gray">{roleLabel(l.role)}</Badge></div><div className="small muted ellipsis" style={{ marginTop: 2 }}>{l.org_id ? (orgMap?.[Number(l.org_id)]?.name || `机构 #${l.org_id}`) : '平台直属'}{l.reason ? ` · ${l.reason}` : ''}{l.ip ? ` · ${l.ip}` : ''}</div></div>
                  </div>
                  <div className="small muted" style={{ flex: '0 0 auto', textAlign: 'right' }}>{fmtTime(l.created_at)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/* ============================================================
   机构管理
============================================================ */
export function SuperOrgs() {
  const planLabel = { flagship: '旗舰版', standard: '标准版', trial: '试用版' };
  const planTone = { flagship: 'amber', standard: 'blue', trial: 'gray' };
  const statusLabel = { active: '合作中', suspended: '已暂停', closed: '已终止' };
  const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
  const fields = [
    { key: 'name', label: '机构名称', required: true, placeholder: brandText('例如：咔咔创客演示机构') },
    { key: 'code', label: '机构编码', placeholder: '例如：KAKA-DEMO', hint: '平台内唯一，可用于对账与识别' },
    { key: 'contact', label: '联系人' },
    { key: 'phone', label: '联系电话' },
    { key: 'region', label: '所在区域', placeholder: '例如：浙江·杭州' },
    { key: 'plan', label: '合作套餐', type: 'select', options: [{ value: 'standard', label: '标准版' }, { value: 'flagship', label: '旗舰版' }, { value: 'trial', label: '试用版' }] },
    { key: 'status', label: '合作状态', type: 'select', options: [{ value: 'active', label: '合作中' }, { value: 'suspended', label: '已暂停' }, { value: 'closed', label: '已终止' }] },
    { key: 'seats_teacher', label: '教师席位数', type: 'number', hint:SEAT_HINT },
    { key: 'seats_student', label: '学员席位数', type: 'number', hint:SEAT_HINT },
    { key: 'balance_points', label: '初始积分余额', type: 'number', createOnly: true, hint:'仅创建时发放，记录积分流水。档案编辑不能调整余额。' },
    { key: 'contract_start', label: '运营服务开始日期（不表示签署）', placeholder: 'YYYY-MM-DD',hint:SERVICE_DATE_HINT },
    { key: 'contract_end', label: '运营服务结束日期（不表示签署）', placeholder: 'YYYY-MM-DD',hint:SERVICE_DATE_HINT },
    { key: 'address', label: '详细地址', span: 2 },
    { key: 'notes', label: '备注', type: 'textarea', rows: 2 },
    { key: 'admin_name', label: '机构管理员姓名', placeholder: '仅新建时生效，可留空' },
    { key: 'admin_phone', label: '机构管理员手机号', placeholder: '仅新建时生效，如 13900000000' },
    { key: 'admin_password', label: '管理员初始密码', placeholder: '创建管理员时必须填写，正式环境至少10位' },
  ];
  const toPayload = (form, editing) => {
    const out = {
      name: String(form.name || '').trim(), code: form.code || '', contact: form.contact || '', phone: form.phone || '', region: form.region || '',
      address: form.address || '', status: form.status || 'active', plan: form.plan || 'standard', notes: form.notes || '',
      ...changedServiceWindow(form,editing),...changedSeatCapacity(form,editing),
    };
    if (!editing) { out.balance_points = num(form.balance_points) ?? 0; out.admin_name = form.admin_name || ''; out.admin_phone = String(form.admin_phone || '').trim(); out.admin_password = form.admin_password || ''; }
    return out;
  };
  return (
    <CrudPage
      title="机构管理" sub="维护平台上的合作机构及其套餐、席位、服务期限。积分余额由台账管理，档案编辑不会改写。新建机构时可同时开通首个机构管理员账号。席位 0 表示无席位；运营日期按北京时间（含结束日）。进入机构详情核对实时用量、续期或恢复服务。" icon={Building2}
      endpoint="/admin/orgs" itemLabel="机构" fields={fields} toPayload={toPayload}
      defaultValues={{ plan: 'standard', status: 'active', seats_teacher: 5, seats_student: 100, balance_points: 0 }}
      filterFields={[{ key: 'status', label: '状态', options: [{ value: 'active', label: '合作中' }, { value: 'suspended', label: '已暂停' }, { value: 'closed', label: '已终止' }] }, { key: 'plan', label: '套餐', options: [{ value: 'standard', label: '标准版' }, { value: 'flagship', label: '旗舰版' }, { value: 'trial', label: '试用版' }] }]}
      searchKeys={['name', 'code', 'contact', 'phone', 'region']} modalWidth={620}
      deleteText={(r) => `确定删除机构「${r.name}」吗？该机构下的账号与课程将无法继续在机构端使用，请先确认已做好数据备份。`}
      columns={[
        { key: 'name', title: '机构', render: (r) => <div><b>{r.name}</b><div className="small muted mono">{r.code || '未设置编码'}</div></div> },
        { key: 'contact', title: '联系人 / 电话', render: (r) => <div><div>{r.contact || '—'}</div><div className="small muted">{r.phone || '—'}</div></div> },
        { key: 'region', title: '区域', render: (r) => r.region || <span className="muted">—</span> },
        { key: 'plan', title: '套餐', render: (r) => <Badge tone={planTone[r.plan] || 'gray'}>{planLabel[r.plan] || r.plan || '—'}</Badge> },
        { key: 'seats', title: '席位（教师 / 学员）', render: (r) => <span className="small">教师 {capacityLabel(r.seats_teacher)}<span className="muted"> / </span>学员 {capacityLabel(r.seats_student)}<br/><span className="muted">实际用量见详情</span></span> },
        { key: 'balance_points', title: '积分余额', align: 'right', render: (r) => <b className="mono">{fmtNum(r.balance_points)}</b> },
        { key: 'status', title: '合作状态', render: (r) => <Badge tone={r.status === 'active' ? 'green' : r.status === 'suspended' ? 'amber' : 'gray'} dot>{statusLabel[r.status] || r.status}</Badge> },
        { key: 'contract', title: '运营服务期限（不表示签署）', render: (r) => <span className="small muted">{serviceWindowView(r).period}</span> },
      ]}
      rowActions={(r) => <Link to={`/admin/orgs/${r.id}`} className="btn ghost sm" style={{ textDecoration: 'none' }}><Eye size={13} />详情</Link>}
    />
  );
}

export function SuperOrgDetail() {
  const { id } = useParams(); const nav = useNavigate(); const toast = useToast();
  const s = useAsync(() => api(`/admin/orgs/${id}/summary`), [id]);
  const admins = useAsync(() => api(`/admin/users?role=org_admin&org_id=${id}&page_size=100`), [id]);
  const [open, setOpen] = useState(false); const [form, setForm] = useState({ name: '', phone: '', password: '' }); const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const [serviceOpen,setServiceOpen]=useState(false),[serviceForm,setServiceForm]=useState({}),[serviceError,setServiceError]=useState(''),[serviceSaving,setServiceSaving]=useState(false),[serviceTarget,setServiceTarget]=useState(null);

  const d = s.data; const org = d?.org; const stats = d?.stats || {}; const ledger = d?.ledger || [];
  const entitlements=d?.entitlements,teacherSeat=seatUsage(entitlements,'teacher'),studentSeat=seatUsage(entitlements,'student');
  const service=serviceWindowView(entitlements||org||{});
  const currentServiceRoute=useRef(String(id));currentServiceRoute.current=String(id);
  useEffect(()=>{setServiceOpen(false);setServiceTarget(null);setServiceError('');setServiceSaving(false);},[id]);
  const openService=()=>{
    if(!org||String(org.id)!==String(id))return;setServiceError('');setServiceTarget({...org});
    setServiceForm({status:org.status,contract_start:org.contract_start??'',contract_end:org.contract_end??'',seats_teacher:String(org.seats_teacher??''),seats_student:String(org.seats_student??'')});setServiceOpen(true);
  };
  const saveService=async()=>{
    if(serviceSaving||!org||!serviceTarget)return;setServiceError('');
    if(String(serviceTarget.id)!==String(id)||String(org.id)!==String(id)){setServiceError('机构已切换，请关闭并重新打开当前机构的运营设置。');return;}
    const targetId=String(serviceTarget.id);
    try{
      if(!['active','suspended','closed'].includes(serviceForm.status))throw Error('请选择合作状态。');
      const payload={...changedServiceWindow(serviceForm,serviceTarget),...changedSeatCapacity(serviceForm,serviceTarget),...(serviceForm.status!==serviceTarget.status?{status:serviceForm.status}:{})};
      if(!Object.keys(payload).length){setServiceOpen(false);return;}
      setServiceSaving(true);await api(`/admin/orgs/${serviceTarget.id}`,{method:'PUT',body:payload});
      if(currentServiceRoute.current!==targetId)return;toast.success('运营服务期限与席位已保存');setServiceOpen(false);await s.reload(true).catch(()=>{});
    }catch(e){if(currentServiceRoute.current===targetId){setServiceError(institutionOperationError(e));if(isSeatConflict(e))s.reload(true).catch(()=>{});}}
    finally{if(currentServiceRoute.current===targetId)setServiceSaving(false);}
  };

  const openModal = () => { setForm({ name: '', phone: '', password: '' }); setErr(''); setOpen(true); };
  const saveAdmin = async () => {
    setErr('');
    if (!/^1\d{10}$/.test(form.phone.trim())) { setErr('请输入 11 位手机号'); return; }
    if (String(form.password||'').length < 6) { setErr('请设置至少 6 位的初始密码；正式环境至少 10 位且不能使用演示口令'); return; }
    setSaving(true);
    try {
      await api(`/admin/orgs/${id}/admins`, { method: 'POST', body: { name: form.name.trim(), phone: form.phone.trim(), password: form.password } });
      toast.success('机构管理员已添加'); setOpen(false); await admins.reload(true); await s.reload(true);
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  if (s.loading && !d) return <><PageHeader title="机构详情" icon={Building2} /><Loading text="正在读取机构信息…" /></>;
  if (s.error && !d) return <><PageHeader title="机构详情" icon={Building2} actions={<Button variant="outline" icon={ArrowLeft} onClick={() => nav('/admin/orgs')}>返回机构列表</Button>} /><EmptyState icon={AlertTriangle} title="无法读取机构详情" desc={s.error.message} action={<Button onClick={() => s.reload().catch(() => {})}>重试</Button>} /></>;
  if (!org) return null;
  const planLabel = { flagship: '旗舰版', standard: '标准版', trial: '试用版' };
  const kindLabel = { initial_grant: '初始发放', package_grant: '套餐发放', admin_recharge: '管理员充值', recharge: '在线充值', recharge_refund: '充值退款', ai_usage: 'AI 用量扣减', hackathon_reward: '黑客松奖励', adjust: '余额调整', refund: '退款', recharge_bonus: '充值赠送', student_activate: '学员开通', booster: '加油包', manual_adjust: '人工调整', deduct: '扣减', grant: '发放' };
  const info = [
    ['机构编码', org.code || '—'], ['合作套餐', planLabel[org.plan] || org.plan || '—'], ['联系人', org.contact || '—'], ['联系电话', org.phone || '—'],
    ['所在区域', org.region || '—'], ['详细地址', org.address || '—'], ['运营服务期限（不表示签署）', service.period], ['创建时间', fmtTime(org.created_at)],
  ];
  const adminRows = admins.data || [];
  return (
    <>
      <PageHeader title={org.name} sub={org.notes || '机构档案、账号规模、积分台账与管理员账号。'} icon={Building2}
        actions={<><Button variant="outline" icon={ArrowLeft} onClick={() => nav('/admin/orgs')}>返回列表</Button><Button variant="outline" icon={RefreshCw} onClick={() => { s.reload(true).catch(() => {}); admins.reload(true).catch(() => {}); }}>刷新</Button><Button variant="outline" icon={CalendarDays} onClick={openService}>编辑服务期限与席位</Button><Button icon={UserPlus} onClick={openModal}>添加机构管理员</Button></>} />
      <div className="card mb16" style={{ padding: 20 }}>
        <div className="row wrap between" style={{ gap: 10, marginBottom: 14 }}>
          <div className="row wrap" style={{ gap: 8 }}><Badge tone={org.status === 'active' ? 'green' : org.status === 'suspended' ? 'amber' : 'gray'} dot>{org.status === 'active' ? '合作中' : org.status === 'suspended' ? '已暂停' : org.status === 'closed' ? '已终止' : org.status}</Badge><Badge tone="purple"><Coins size={12} />余额 {fmtNum(org.balance_points)} 积分</Badge><Badge tone={service.tone} dot>{service.label}</Badge><Badge tone="blue">教师席位 {capacityLabel(org.seats_teacher)}</Badge><Badge tone="orange">学员席位 {capacityLabel(org.seats_student)}</Badge></div>
          <span className="small muted">机构 ID #{org.id}</span>
        </div>
        <div className="grid g4" style={{ gap: 14 }}>
          {info.map(([k, v]) => <div key={k}><div className="small muted">{k}</div><div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 3, wordBreak: 'break-word' }}>{v}</div></div>)}
        </div>
      </div>

      <div className="grid g3 mb16">
        <StatCard label="已启用教师（占用席位）" value={teacherSeat.known?fmtNum(teacherSeat.value):'—'} icon={GraduationCap} tone={teacherSeat.over?'amber':'blue'} hint={teacherSeat.hint} />
        <StatCard label="已启用学员（占用席位）" value={studentSeat.known?fmtNum(studentSeat.value):'—'} icon={Users} tone={studentSeat.over?'amber':'purple'} hint={studentSeat.hint} />
        <StatCard label="班级数量" value={fmtNum(stats.classes)} icon={Presentation} tone="green" hint="机构内已创建的班级" />
        <StatCard label="校本课程" value={fmtNum(stats.school_courses)} icon={BookOpen} tone="orange" hint="机构自建课程数" />
        <StatCard label="已发布作品" value={fmtNum(stats.published_works)} icon={FolderKanban} tone="pink" hint="学员发布到社区的作品" />
        <StatCard label="累计用量积分" value={fmtNum(stats.usage_points)} icon={Activity} tone="amber" hint="AI 调用消耗合计" />
      </div>

      <div className="split-2 mb16" style={{ alignItems: 'start' }}>
        <div className="card pad-0">
          <div className="row between" style={{ padding: '16px 16px 8px' }}><h3 style={{ fontSize: 15 }}><Coins size={16} style={{ verticalAlign: -2, color: 'var(--orange)' }} /> 最近积分台账</h3><span className="small muted">最近 {ledger.length} 条</span></div>
          <div style={{ padding: '0 12px 12px' }}>
            <table className="table">
              <thead><tr><th>时间</th><th>类型</th><th style={{ textAlign: 'right' }}>积分变动</th><th style={{ textAlign: 'right' }}>变动后余额</th><th>备注</th></tr></thead>
              <tbody>
                {ledger.length === 0 ? <tr><td colSpan={5}><EmptyState icon={Coins} title="暂无积分台账" desc="机构还没有积分发放或消耗记录。" /></td></tr> : ledger.map((l) => (
                  <tr key={l.id}>
                    <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(l.created_at)}</td>
                    <td><Badge tone="gray">{kindLabel[l.kind] || l.kind || '调整'}</Badge></td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }} className="mono"><span style={{ color: Number(l.points) < 0 ? 'var(--red, #ef4444)' : '#16a36a' }}>{Number(l.points) > 0 ? '+' : ''}{fmtNum(l.points)}</span></td>
                    <td style={{ textAlign: 'right' }} className="mono">{fmtNum(l.balance_after)}</td>
                    <td className="small" style={{ maxWidth: 220, lineHeight: 1.5 }}>{l.note || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card pad-0">
          <div className="row between" style={{ padding: '16px 16px 8px' }}><h3 style={{ fontSize: 15 }}><ShieldCheck size={16} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> 机构管理员</h3><span className="small muted">{adminRows.length} 人</span></div>
          <div style={{ padding: '0 16px 14px' }}>
            {admins.loading && !admins.data ? <Loading text="正在加载管理员…" /> : adminRows.length === 0 ? <EmptyState icon={UserPlus} title="还没有机构管理员" desc="点击右上角「添加机构管理员」为该机构开通登录账号。" /> : (
              <div className="stack" style={{ gap: 10 }}>
                {adminRows.map((a) => (
                  <div key={a.id} className="row between" style={{ gap: 10, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 14 }}>
                    <div className="row" style={{ gap: 10, minWidth: 0 }}>
                      <Avatar name={a.name} tone="c1" />
                      <div style={{ minWidth: 0 }}><div className="row wrap" style={{ gap: 6 }}><b className="small">{a.name}</b><StatusBadge status={a.status} label={USER_STATUS_LABEL[a.status] || a.status} /></div><div className="small muted mono">{a.phone}</div></div>
                    </div>
                    <div className="small muted" style={{ textAlign: 'right', flex: '0 0 auto' }}>最近登录<br />{a.last_login_at ? fmtTime(a.last_login_at) : '从未登录'}</div>
                  </div>
                ))}
              </div>
            )}
            <div className="notice info mt16"><ShieldCheck size={15} /><span>新开通的管理员使用手机号 + 初始密码在管理后台登录；如需修改密码，请前往「平台用户」编辑该账号并填写新密码。</span></div>
          </div>
        </div>
      </div>

      <Modal open={serviceOpen} title="编辑运营服务期限与席位" onClose={()=>{if(!serviceSaving)setServiceOpen(false);}} width={560}
        footer={<><Button variant="outline" disabled={serviceSaving} onClick={()=>setServiceOpen(false)}>取消</Button><Button loading={serviceSaving} onClick={saveService}>保存运营设置</Button></>}>
        <div className="notice info mb12"><Info size={15}/><span>这里只维护机构运营服务，不表示合同签署。日期按北京时间，开始与结束日均包含当天；调整日期不会自动将已暂停机构恢复合作中，须明确选择合作状态。</span></div>
        {serviceError&&<div className="login-err" role="alert">{serviceError}</div>}
        <div className="form-grid">
          <Field label="合作状态" required className="span2"><Select aria-label="合作状态" value={serviceForm.status||''} onChange={e=>setServiceForm(f=>({...f,status:e.target.value}))} options={[{value:'active',label:'合作中'},{value:'suspended',label:'已暂停'},{value:'closed',label:'已终止'}]}/></Field>
          <Field label="运营服务开始日期" hint={SERVICE_DATE_HINT}><Input aria-label="运营服务开始日期" placeholder="YYYY-MM-DD" value={serviceForm.contract_start??''} onChange={e=>setServiceForm(f=>({...f,contract_start:e.target.value}))}/></Field>
          <Field label="运营服务结束日期" hint={SERVICE_DATE_HINT}><Input aria-label="运营服务结束日期" placeholder="YYYY-MM-DD" value={serviceForm.contract_end??''} onChange={e=>setServiceForm(f=>({...f,contract_end:e.target.value}))}/></Field>
          <Field label="教师席位数" hint={teacherSeat.hint}><Input aria-label="教师席位数" inputMode="numeric" value={serviceForm.seats_teacher??''} onChange={e=>setServiceForm(f=>({...f,seats_teacher:e.target.value}))}/></Field>
          <Field label="学员席位数" hint={studentSeat.hint}><Input aria-label="学员席位数" inputMode="numeric" value={serviceForm.seats_student??''} onChange={e=>setServiceForm(f=>({...f,seats_student:e.target.value}))}/></Field>
        </div>
        <p className="small muted mt12">{SEAT_HINT} 历史已超额用量不自动停用账号。</p>
      </Modal>

      <Modal open={open} title="添加机构管理员" onClose={() => setOpen(false)} width={460}
        footer={<><Button variant="outline" onClick={() => setOpen(false)}>取消</Button><Button onClick={saveAdmin} loading={saving}>创建账号</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="stack" style={{ gap: 12 }}>
          <Field label="管理员姓名"><Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="留空则默认使用机构名 + 管理员" /></Field>
          <Field label="手机号" required hint="11 位手机号，将作为登录账号"><Input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="例如 13900000000" maxLength={11} /></Field>
          <Field label="初始密码" hint="正式环境至少 10 位且不能使用演示口令"><Input value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} placeholder="请输入初始密码" /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ============================================================
   平台用户（全角色账号管理）
============================================================ */
const ROLE_TONE = { platform_admin: 'purple', org_admin: 'blue', teacher: 'green', student: 'orange' };

export function SuperUsers() {
  const { user: me } = useAuth(); const toast = useToast(); const confirm = useConfirm();
  const usersQ = useAsync(() => api('/admin/users?page_size=200'), []);
  const { orgs, orgMap, reload: reloadOrgs } = useOrgs();
  const [q, setQ] = useState(''); const [role, setRole] = useState(''); const [org, setOrg] = useState(''); const [status, setStatus] = useState('');
  const [modal, setModal] = useState(null); // {mode:'create'|'edit'|'reset', user}
  const [form, setForm] = useState({ name: '', phone: '', role: 'student', org_id: '', password: '', status: 'active' });
  const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const all = usersQ.data || [];
  const rows = useMemo(() => all.filter((u) => {
    if (role && u.role !== role) return false;
    if (org === 'none' && u.org_id) return false;
    if (org && org !== 'none' && String(u.org_id) !== String(org)) return false;
    if (status && (u.status || 'active') !== status) return false;
    if (q.trim()) { const k = q.trim().toLowerCase(); return `${u.name || ''}${u.phone || ''}${u.id}`.toLowerCase().includes(k); }
    return true;
  }), [all, role, org, status, q]);
  const counts = useMemo(() => all.reduce((m, u) => { m.total += 1; m[u.role] = (m[u.role] || 0) + 1; if (u.status === 'disabled') m.disabled += 1; if (u.status === 'active') m.active += 1; return m; }, { total: 0, active: 0, disabled: 0 }), [all]);
  const refresh = async () => { try { await usersQ.reload(true); await reloadOrgs(true); } catch { /* toast handled below */ } };
  const openCreate = () => { setErr(''); setForm({ name: '', phone: '', role: 'student', org_id: orgs.find((o) => o.status === 'active')?.id ? String(orgs.find((o) => o.status === 'active').id) : '', password: '', status: 'active' }); setModal({ mode: 'create' }); };
  const openEdit = (u) => { setErr(''); setForm({ name: u.name || '', phone: u.phone || '', role: u.role, org_id: u.org_id ? String(u.org_id) : '', password: '', status: u.status || 'active' }); setModal({ mode: 'edit', user: u }); };
  const openReset = (u) => { setErr(''); setForm((f) => ({ ...f, password: '' })); setModal({ mode: 'reset', user: u }); };
  const closeModal = () => { setModal(null); setErr(''); };

  const save = async () => {
    setErr('');
    const name = form.name.trim(); const phone = form.phone.trim();
    if (modal.mode === 'reset') {
      if (!form.password || form.password.length < 6) { setErr('新密码至少 6 位'); return; }
      setSaving(true);
      try { await api(`/admin/users/${modal.user.id}`, { method: 'PUT', body: { password: form.password } }); toast.success(`已重置「${modal.user.name}」的登录密码`); closeModal(); } catch (e) { setErr(institutionOperationError(e)); } finally { setSaving(false); }
      return;
    }
    if (!name) { setErr('请填写姓名'); return; }
    if (!/^1\d{10}$/.test(phone)) { setErr('请输入 11 位手机号'); return; }
    if (form.role !== 'platform_admin' && !form.org_id) { setErr('非平台管理员必须选择所属机构'); return; }
    if (modal.mode === 'create' && String(form.password||'').length < 6) { setErr('初始密码至少 6 位'); return; }
    if (modal.mode === 'edit' && form.password && form.password.length < 6) { setErr('新密码至少 6 位'); return; }
    const payload = { name, phone, role: form.role, org_id: form.role === 'platform_admin' ? null : Number(form.org_id), status: modal.mode === 'edit' ? form.status : 'active' };
    if (form.role === 'platform_admin') payload.status = modal.mode === 'edit' ? form.status : 'active';
    if (form.password) payload.password = form.password;
    setSaving(true);
    try {
      if (modal.mode === 'create') { await api('/admin/users', { method: 'POST', body: payload }); toast.success('账号已创建'); }
      else { await api(`/admin/users/${modal.user.id}`, { method: 'PUT', body: payload }); toast.success('账号已更新'); }
      closeModal(); await refresh();
    } catch (e) { setErr(institutionOperationError(e)); } finally { setSaving(false); }
  };

  const toggleStatus = async (u) => {
    if (Number(u.id) === Number(me?.id)) { toast.info('不能禁用或降级当前登录的管理员账号'); return; }
    if ((u.status || 'active') === 'active') {
      const ok = await confirm({ title: '禁用账号', danger: true, okText: '确认禁用', message: `禁用后「${u.name}」（${u.phone}）将无法登录，已签发的登录令牌会立即失效。确定继续吗？` });
      if (!ok) return;
    }
    if(u.status==='deleted'){
      const ok=await confirm({title:'恢复账号',okText:'确认恢复',message:`恢复「${u.name}」将重新启用该账号；教师或学员需有可用所属机构席位，由服务端实时核验。确定恢复吗？`});if(!ok)return;
    }
    try { await api(`/admin/users/${u.id}`, { method: 'PUT', body: { status: u.status === 'active' ? 'disabled' : 'active' } }); toast.success(u.status === 'active' ? '账号已禁用' : '账号已恢复启用'); await refresh(); } catch(e){toast.error(institutionOperationError(e));if(isSeatConflict(e))refresh().catch(()=>{});}
  };

  return (
    <>
      <PageHeader title="平台用户" icon={Users} sub="统一管理平台管理员、机构管理员、老师与学员账号：新建、修改资料与角色、调整所属机构、重置密码，或禁用 / 恢复账号。"
        actions={<><Button variant="outline" icon={RefreshCw} onClick={() => usersQ.reload().catch(() => {})}>刷新</Button><Button icon={UserPlus} onClick={openCreate}>新建账号</Button></>} />
      <div className="grid g4 mb16">
        <StatCard label="账号总数" value={fmtNum(counts.total)} icon={Users} tone="purple" hint="含所有角色，不含已注销" />
        <StatCard label="正常使用" value={fmtNum(counts.active)} icon={UserCheck} tone="green" hint={`已禁用 ${fmtNum(counts.disabled)} 个`} />
        <StatCard label="机构与平台管理员" value={fmtNum((counts.platform_admin || 0) + (counts.org_admin || 0))} icon={ShieldCheck} tone="blue" hint={`平台 ${counts.platform_admin || 0} · 机构 ${counts.org_admin || 0}`} />
        <StatCard label="老师与学员" value={fmtNum((counts.teacher || 0) + (counts.student || 0))} icon={GraduationCap} tone="orange" hint={`老师 ${counts.teacher || 0} · 学员 ${counts.student || 0}`} />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={q} onChange={setQ} placeholder="搜索姓名、手机号或 ID…" width={220} />
          <Select value={role} onChange={(e) => setRole(e.target.value)} placeholder="全部角色" options={[{ value: 'platform_admin', label: '平台管理员' }, { value: 'org_admin', label: '机构管理员' }, { value: 'teacher', label: '老师' }, { value: 'student', label: '学员' }]} style={{ width: 'auto', minWidth: 130 }} />
          <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部机构" options={[{ value: 'none', label: '平台直属（无机构）' }, ...OrgSelectOptions(orgs)]} style={{ width: 'auto', minWidth: 160 }} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={[{ value: 'active', label: '正常' }, { value: 'disabled', label: '已禁用' }, { value: 'deleted', label: '已注销' }]} style={{ width: 'auto', minWidth: 110 }} />
          <div className="spacer" />
          <span className="small muted">筛选结果 {rows.length} / {all.length} 个账号</span>
        </div>
        <DataTable loading={usersQ.loading} columns={[
          { key: 'user', title: '用户', render: (u) => <div className="row" style={{ gap: 9 }}><Avatar name={u.name} tone={u.role === 'platform_admin' ? 'c1' : u.role === 'teacher' ? 'c2' : u.role === 'student' ? 'c4' : 'c3'} size="sm" /><div><div className="row" style={{ gap: 6 }}><b style={{ fontSize: 13.5 }}>{u.name}</b>{Number(u.id) === Number(me?.id) ? <Badge tone="purple">我</Badge> : null}</div><div className="small muted mono">ID #{u.id}</div></div></div> },
          { key: 'phone', title: '手机号', render: (u) => <span className="mono">{u.phone}</span> },
          { key: 'role', title: '角色', render: (u) => <Badge tone={ROLE_TONE[u.role] || 'gray'}>{roleLabel(u.role)}</Badge> },
          { key: 'org', title: '所属机构', render: (u) => u.role === 'platform_admin' ? <Badge tone="purple">平台直属</Badge> : <span>{orgMap?.[Number(u.org_id)]?.name || (u.org_id ? `机构 #${u.org_id}` : '—')}</span> },
          { key: 'status', title: '状态', render: (u) => <StatusBadge status={u.status || 'active'} label={USER_STATUS_LABEL[u.status] || u.status || '正常'} /> },
          { key: 'valid_until', title: '套餐有效期', render: (u) => <span className="small muted">{u.valid_until || u.package_expire_at ? fmtDate(u.valid_until || u.package_expire_at) : '—'}</span> },
          { key: 'last_login_at', title: '最近登录', render: (u) => <span className="small muted">{u.last_login_at ? fmtTime(u.last_login_at) : '从未登录'}</span> },
          { key: '__ops', title: '操作', width: 1, render: (u) => (
            <div className="actions">
              <Button variant="ghost" size="sm" icon={Pencil} onClick={() => openEdit(u)}>编辑</Button>
              <Button variant="ghost" size="sm" icon={KeyRound} onClick={() => openReset(u)}>重置密码</Button>
              <Button variant={u.status === 'active' ? 'ghost-danger' : 'ghost'} size="sm" icon={u.status === 'active' ? Ban : RotateCcw} disabled={Number(u.id) === Number(me?.id)} onClick={() => toggleStatus(u)}>{u.status === 'active' ? '禁用' : u.status==='deleted'?'恢复':'启用'}</Button>
            </div>
          ) },
        ]} rows={rows} emptyText={all.length === 0 ? '还没有账号' : '没有符合条件的账号'} emptyDesc={all.length === 0 ? '点击右上角「新建账号」创建第一个用户。' : '调整关键词或筛选条件后再试。'} />
      </div>

      <Modal open={!!modal} title={modal?.mode === 'create' ? '新建账号' : modal?.mode === 'edit' ? `编辑账号 · ${modal?.user?.name || ''}` : `重置密码 · ${modal?.user?.name || ''}`} onClose={closeModal} width={500}
        footer={<><Button variant="outline" onClick={closeModal}>取消</Button><Button onClick={save} loading={saving}>{modal?.mode === 'create' ? '创建账号' : modal?.mode === 'edit' ? '保存修改' : '确认重置'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        {modal?.mode === 'reset' ? (
          <div className="stack" style={{ gap: 12 }}>
            <div className="notice info"><KeyRound size={15} /><span>将为「{modal.user?.name}」（{modal.user?.phone}）设置新的登录密码，原有登录令牌不会被自动注销，但旧密码将立即失效。</span></div>
            <Field label="新密码" required hint="至少 6 位，建议包含字母与数字"><Input value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} placeholder="输入新密码" /></Field>
          </div>
        ) : (
          <div className="form-grid">
            <Field label="姓名" required><Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="真实姓名或昵称" /></Field>
            <Field label="手机号（登录账号）" required><Input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="11 位手机号" maxLength={11} /></Field>
            <Field label="角色" required><Select value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value, org_id: e.target.value === 'platform_admin' ? '' : f.org_id }))} options={[{ value: 'platform_admin', label: '平台管理员' }, { value: 'org_admin', label: '机构管理员' }, { value: 'teacher', label: '老师' }, { value: 'student', label: '学员' }]} /></Field>
            <Field label="状态">{modal?.mode === 'edit' ? (modal.user?.status==='deleted'?<Input value="已注销（请使用列表「恢复」单独确认）" disabled/>:<Select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))} options={[{ value: 'active', label: '正常' }, { value: 'disabled', label: '已禁用' }]} />) : <Input value="正常（创建后可随时禁用）" disabled />}</Field>
            {form.role !== 'platform_admin' ? (
              <Field label="所属机构" required className="span2"><Select value={form.org_id} onChange={(e) => setForm((f) => ({ ...f, org_id: e.target.value }))} placeholder="请选择所属机构" options={OrgSelectOptions(orgs)} /></Field>
            ) : <div className="notice purple span2" style={{ gridColumn: 'span 2' }}><ShieldCheck size={15} /><span>平台管理员不隶属任何机构，登录后进入平台管理端并拥有全部平台权限，请谨慎授予。</span></div>}
            <Field label={modal?.mode === 'create' ? '初始密码' : '新密码（留空则不修改）'} className="span2" hint={modal?.mode === 'create' ? '请设置初始密码；正式环境至少 10 位且不能使用演示口令' : '只在需要修改密码时填写，至少 6 位'}>
              <Input value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} placeholder={modal?.mode === 'create' ? '请输入初始密码' : '留空保持不变'} autoComplete="new-password" />
            </Field>
          </div>
        )}
      </Modal>
    </>
  );
}

/* ============================================================
   平台管理员
============================================================ */
export function SuperAdmins() {
  const { user: me } = useAuth(); const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(() => api('/admin/users?role=platform_admin&page_size=200'), []);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({ name: '', phone: '', password: '' });
  const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const rows = q.data || [];
  const close = () => { setModal(null); setErr(''); };
  const openCreate = () => { setErr(''); setForm({ name: '', phone: '', password: '' }); setModal({ mode: 'create' }); };
  const openEdit = (u) => { setErr(''); setForm({ name: u.name || '', phone: u.phone || '', password: '' }); setModal({ mode: 'edit', user: u }); };
  const openReset = (u) => { setErr(''); setForm({ name: u.name || '', phone: u.phone || '', password: '' }); setModal({ mode: 'reset', user: u }); };
  const save = async () => {
    setErr('');
    if (modal.mode === 'reset') {
      if (!form.password || form.password.length < 6) { setErr('新密码至少 6 位'); return; }
      setSaving(true);
      try { await api(`/admin/users/${modal.user.id}`, { method: 'PUT', body: { password: form.password } }); toast.success('密码已重置'); close(); } catch (e) { setErr(e.message); } finally { setSaving(false); }
      return;
    }
    if (!form.name.trim()) { setErr('请填写姓名'); return; }
    if (!/^1\d{10}$/.test(form.phone.trim())) { setErr('请输入 11 位手机号'); return; }
    if ((modal.mode === 'create' || form.password) && String(form.password||'').length < 6) { setErr('请设置至少 6 位的密码；正式环境至少 10 位且不能使用演示口令'); return; }
    setSaving(true);
    try {
      if (modal.mode === 'create') await api('/admin/users', { method: 'POST', body: { name: form.name.trim(), phone: form.phone.trim(), role: 'platform_admin', org_id: null, status: 'active', password: form.password } });
      else { const body = { name: form.name.trim(), phone: form.phone.trim() }; if (form.password) body.password = form.password; await api(`/admin/users/${modal.user.id}`, { method: 'PUT', body }); }
      toast.success(modal.mode === 'create' ? '平台管理员已创建' : '资料已更新'); close(); await q.reload(true);
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const toggle = async (u) => {
    if (Number(u.id) === Number(me?.id)) return;
    if (u.status === 'active') { const ok = await confirm({ title: '禁用平台管理员', danger: true, okText: '确认禁用', message: `禁用后「${u.name}」将立即无法登录平台管理端，确定继续吗？` }); if (!ok) return; }
    try { await api(`/admin/users/${u.id}`, { method: 'PUT', body: { status: u.status === 'active' ? 'disabled' : 'active' } }); toast.success(u.status === 'active' ? '已禁用' : '已恢复启用'); await q.reload(true); } catch (e) { toast.error(e); }
  };
  const activeN = rows.filter((u) => u.status === 'active').length; const disabledN = rows.filter((u) => u.status === 'disabled').length;
  return (
    <>
      <PageHeader title="平台管理员" icon={ShieldCheck} sub="平台管理端只对平台管理员开放，可管理全部机构、课程、作品、内容与计费设置。请仅将权限授予可信赖的同事，并妥善保管登录密码。" actions={<Button icon={UserPlus} onClick={openCreate}>新增管理员</Button>} />
      <div className="grid g3 mb16">
        <StatCard label="平台管理员" value={fmtNum(rows.length)} icon={ShieldCheck} tone="purple" hint="拥有平台全部权限" />
        <StatCard label="正常可用" value={fmtNum(activeN)} icon={UserCheck} tone="green" hint={`已禁用 ${fmtNum(disabledN)} 人`} />
        <StatCard label="当前登录账号" value={me?.name || '—'} icon={Crown} tone="amber" hint={me?.phone || ''} />
      </div>
      <div className="card pad-0">
        <DataTable loading={q.loading} columns={[
          { key: 'name', title: '管理员', render: (u) => <div className="row" style={{ gap: 9 }}><Avatar name={u.name} tone="c1" size="sm" /><div><div className="row" style={{ gap: 6 }}><b>{u.name}</b>{Number(u.id) === Number(me?.id) ? <Badge tone="purple">当前账号</Badge> : null}</div><div className="small muted">ID #{u.id}</div></div></div> },
          { key: 'phone', title: '手机号', render: (u) => <span className="mono">{u.phone}</span> },
          { key: 'status', title: '状态', render: (u) => <StatusBadge status={u.status} label={USER_STATUS_LABEL[u.status] || u.status} /> },
          { key: 'last_login_at', title: '最近登录', render: (u) => <span className="small muted">{u.last_login_at ? fmtTime(u.last_login_at) : '从未登录'}</span> },
          { key: 'created_at', title: '创建时间', render: (u) => <span className="small muted">{fmtTime(u.created_at)}</span> },
          { key: '__ops', title: '操作', width: 1, render: (u) => (
            <div className="actions">
              <Button variant="ghost" size="sm" icon={Pencil} onClick={() => openEdit(u)}>编辑</Button>
              <Button variant="ghost" size="sm" icon={KeyRound} onClick={() => openReset(u)}>重置密码</Button>
              <Button variant={u.status === 'active' ? 'ghost-danger' : 'ghost'} size="sm" icon={u.status === 'active' ? Ban : RotateCcw} disabled={Number(u.id) === Number(me?.id)} onClick={() => toggle(u)}>{u.status === 'active' ? '禁用' : '启用'}</Button>
            </div>
          ) },
        ]} rows={rows} emptyText="还没有平台管理员" />
      </div>
      <Modal open={!!modal} title={modal?.mode === 'create' ? '新增平台管理员' : modal?.mode === 'edit' ? `编辑管理员 · ${modal?.user?.name || ''}` : `重置密码 · ${modal?.user?.name || ''}`} onClose={close} width={460}
        footer={<><Button variant="outline" onClick={close}>取消</Button><Button onClick={save} loading={saving}>{modal?.mode === 'create' ? '创建管理员' : modal?.mode === 'edit' ? '保存修改' : '确认重置'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        {modal?.mode === 'reset' ? (
          <div className="stack" style={{ gap: 12 }}>
            <div className="notice info"><KeyRound size={15} /><span>为「{modal.user?.name}」（{modal.user?.phone}）设置新的登录密码。</span></div>
            <Field label="新密码" required hint="至少 6 位"><Input value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} autoComplete="new-password" /></Field>
          </div>
        ) : (
          <div className="stack" style={{ gap: 12 }}>
            <Field label="姓名" required><Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} /></Field>
            <Field label="手机号（登录账号）" required><Input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} maxLength={11} placeholder="11 位手机号" /></Field>
            <Field label={modal?.mode === 'create' ? '初始密码' : '新密码（留空则不修改）'} hint="至少 6 位"><Input value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} placeholder={modal?.mode === 'create' ? '请输入初始密码' : '留空保持原密码'} autoComplete="new-password" /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}
