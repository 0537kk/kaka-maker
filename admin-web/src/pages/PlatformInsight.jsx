import {rateScopeLabel,parseRateLimit} from './rate-limit-policy.js';
// 平台管理端 · 区域预警 / 机构区域账号 / 共享 IP / 访问异常（基于现有后台数据派生，原创本地实现）
import React, { useMemo, useState } from 'react';
import {
  MapPin, Activity, AlertTriangle, Globe2, Users, Building2, Network, Share2, ShieldAlert, RefreshCw, Download,
  CheckCircle2, XCircle, Clock, TrendingUp, Layers, Info, Eye, Search, Filter, ArrowUpRight, Radar, ShieldX, Sparkles,
} from 'lucide-react';
import { api, fmtTime, fmtNum, fmtMoney, useOrgs, OrgSelectOptions, roleLabel, MeterBar } from './platformCommon.jsx';
import { useAsync } from './OrgPages.jsx';
import { PageHeader, StatCard, Badge, Button, Select, SearchBox, EmptyState, Loading, DataTable, Tabs } from '../components.jsx';

const REGION_NONE = '未填写区域';
const accountRoleLabel = { platform_admin: '平台管理员', org_admin: '机构管理员', teacher: '教师', student: '学员' };

function csvEscape(v) { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function downloadCsv(filename, header, rows) {
  const text = '\uFEFF' + [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* ============================================================
   区域预警
============================================================ */
export function SuperRegionWatch() {
  const q = useAsync(async () => {
    const [o, u, us, st] = await Promise.all([api('/admin/orgs?page_size=200'), api('/admin/users?page_size=200'), api('/admin/usage-records?page_size=200'), api('/admin/settings')]);
    return { orgs: o.data || [], users: u.data || [], usage: us.data || [], settings: st || {} };
  }, []);
  const [highlight, setHighlight] = useState(false);
  const orgs = q.data?.orgs || []; const users = q.data?.users || []; const usage = q.data?.usage || [];
  const warnRatio = Number(q.data?.settings?.['region.warning_ratio'] ?? 0.8);
  const warnPct = Math.round(warnRatio * 100);
  const regionGroups = useMemo(() => {
    const map = new Map();
    for (const o of orgs) {
      const g = o.region || REGION_NONE;
      if (!map.has(g)) map.set(g, { region: g, orgs: [], seatsTeacher: 0, seatsStudent: 0, teachers: 0, students: 0, admins: 0, activeOrgs: 0, balance: 0, usagePoints: 0, usageCalls: 0 });
      const it = map.get(g); it.orgs.push(o); it.seatsTeacher += Number(o.seats_teacher || 0); it.seatsStudent += Number(o.seats_student || 0); it.balance += Number(o.balance_points || 0); if (o.status === 'active') it.activeOrgs += 1;
    }
    for (const [g, it] of map) {
      const ids = new Set(it.orgs.map((o) => Number(o.id)));
      for (const u of users) { if (!ids.has(Number(u.org_id)) || u.status === 'deleted') continue; if (u.role === 'teacher') it.teachers += 1; else if (u.role === 'student') it.students += 1; else if (u.role === 'org_admin' || u.role === 'platform_admin') it.admins += 1; }
      for (const r of usage) { if (!ids.has(Number(r.org_id))) continue; it.usagePoints += Number(r.points || 0); it.usageCalls += 1; }
      const seats = it.seatsTeacher + it.seatsStudent; it.seats = seats; it.accounts = it.teachers + it.students; it.util = seats > 0 ? it.accounts / seats : 0;
      it.status = it.util >= 1 ? 'full' : it.util >= warnRatio ? 'warn' : 'ok';
    }
    return [...map.values()].sort((a, b) => b.util - a.util || b.accounts - a.accounts);
  }, [orgs, users, usage, warnRatio]);
  const stats = useMemo(() => ({ regions: regionGroups.length, warn: regionGroups.filter((g) => g.status !== 'ok').length, orgs: orgs.length, accounts: regionGroups.reduce((s, g) => s + g.accounts, 0), seats: regionGroups.reduce((s, g) => s + g.seats, 0) }), [regionGroups, orgs]);
  const shown = highlight ? regionGroups.filter((g) => g.status !== 'ok') : regionGroups;
  return (
    <>
      <PageHeader title="区域预警" icon={Radar} sub={`按机构所在区域汇总席位占用与积分消耗；当区域席位使用率达到平台预警阈值（当前 ${warnPct}%）时标记为预警，达到 100% 时标记为已满。`} actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g4 mb16">
        <StatCard label="覆盖区域" value={fmtNum(stats.regions)} icon={MapPin} tone="blue" hint={`来自 ${stats.orgs} 家机构的所在区域`} />
        <StatCard label="预警 / 满载区域" value={fmtNum(stats.warn)} icon={AlertTriangle} tone={stats.warn ? 'amber' : 'green'} hint={`阈值 ${warnPct}% · 达到阈值或席位已满`} />
        <StatCard label="区域账号总数" value={fmtNum(stats.accounts)} icon={Users} tone="purple" hint="教师 + 学员账号（不含已删除）" />
        <StatCard label="区域席位总量" value={fmtNum(stats.seats)} icon={Layers} tone="green" hint="各机构教师席位数与学员席位数之和" />
      </div>
      {q.loading && !q.data ? <Loading text="正在汇总区域数据…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
        <>
          <div className="row wrap between mb12" style={{ gap: 10 }}>
            <div className="row" style={{ gap: 8 }}><button className={`chip ${!highlight ? 'active' : ''}`} onClick={() => setHighlight(false)}>全部区域（{regionGroups.length}）</button><button className={`chip ${highlight ? 'active' : ''}`} onClick={() => setHighlight(true)}><AlertTriangle size={12} style={{ verticalAlign: -2 }} /> 仅看预警（{stats.warn}）</button></div>
            <span className="small muted">预警阈值可在「计费与模型 → 平台运营设置」调整</span>
          </div>
          {shown.length === 0 ? <EmptyState icon={MapPin} title={highlight ? '各区域席位充足' : '还没有机构数据'} desc={highlight ? `当前没有区域席位使用率达到 ${warnPct}% 的预警线。` : '在「机构管理」中新增机构并填写所在区域后，这里会自动按区域汇总。'} /> : (
            <div className="stack" style={{ gap: 14 }}>
              {shown.map((g) => {
                const tone = g.status === 'full' ? '#e04545' : g.status === 'warn' ? '#f59e0b' : '#16a36a';
                const soft = g.status === 'full' ? '#fde8e8' : g.status === 'warn' ? '#fff4e0' : '#e8f8f0';
                const text = g.status === 'full' ? '席位已满' : g.status === 'warn' ? '席位预警' : '运行平稳';
                return (
                  <div key={g.region} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                    <div style={{ padding: '16px 18px', display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', borderBottom: '1px solid var(--border)' }}>
                      <div style={{ width: 46, height: 46, borderRadius: 14, background: soft, color: tone, display: 'grid', placeItems: 'center', flex: '0 0 auto' }}><MapPin size={22} /></div>
                      <div style={{ flex: 1, minWidth: 180 }}>
                        <div className="row wrap" style={{ gap: 8 }}><h3 style={{ fontSize: 16 }}>{g.region}</h3><Badge tone={g.status === 'full' ? 'red' : g.status === 'warn' ? 'amber' : 'green'} dot>{text}</Badge></div>
                        <div className="small muted" style={{ marginTop: 4 }}>{g.orgs.length} 家机构（正常 {g.activeOrgs} 家）· 管理员 {g.admins} 人 · 教师 {g.teachers} 人 · 学员 {g.students} 人</div>
                      </div>
                      <div style={{ minWidth: 240, flex: '1 1 260px' }}>
                        <div className="row between small" style={{ marginBottom: 5 }}><span className="muted">席位使用率（教师 {g.teachers} / {g.seatsTeacher} · 学员 {g.students} / {g.seatsStudent}）</span><b className="mono" style={{ color: tone }}>{Math.round(g.util * 100)}%</b></div>
                        <MeterBar value={g.accounts} max={Math.max(g.seats, g.accounts, 1)} color={tone} height={8} />
                      </div>
                    </div>
                    <div style={{ padding: '12px 18px 14px', display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                      <div className="row wrap" style={{ gap: 6, flex: 1 }}>
                        {g.orgs.map((o) => { const u = g.seats ? (Number(o.seats_teacher || 0) + Number(o.seats_student || 0)) : 0; return <Badge key={o.id} tone={o.status === 'active' ? 'blue' : 'gray'}>{o.name}<span className="muted" style={{ fontWeight: 400 }}> ·  席位 {fmtNum(Number(o.seats_teacher || 0) + Number(o.seats_student || 0))}{u ? '' : ''}</span></Badge>; })}
                      </div>
                      <div className="row wrap" style={{ gap: 16 }}>
                        <div className="small"><span className="muted">机构积分余额</span> <b className="mono" style={{ color: 'var(--primary)' }}>{fmtNum(g.balance)}</b></div>
                        <div className="small"><span className="muted">累计 AI 用量</span> <b className="mono">{fmtNum(g.usagePoints)} 积分</b></div>
                        <div className="small muted">{fmtNum(g.usageCalls)} 次调用</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div className="notice info mt16"><Info size={15} /><span>区域预警用于辅助平台运营：席位使用率达到阈值时提醒及时扩容，避免新学员无法开通。这里的席位与消耗均为各机构实时数据汇总，不涉及位置追踪。</span></div>
        </>
      )}
    </>
  );
}

/* ============================================================
   机构区域账号
============================================================ */
export function SuperOrgRegionAccounts() {
  const q = useAsync(async () => { const [o, u] = await Promise.all([api('/admin/orgs?page_size=200'), api('/admin/users?page_size=200')]); return { orgs: o.data || [], users: u.data || [] }; }, []);
  const [region, setRegion] = useState(''); const [search, setSearch] = useState('');
  const orgs = q.data?.orgs || []; const users = q.data?.users || [];
  const regions = useMemo(() => Array.from(new Set(orgs.map((o) => o.region || REGION_NONE))).sort(), [orgs]);
  const rowsAll = useMemo(() => orgs.map((o) => {
    const us = users.filter((u) => Number(u.org_id) === Number(o.id) && u.status !== 'deleted');
    const c = { org_admin: 0, teacher: 0, student: 0, platform_admin: 0 };
    for (const u of us) c[u.role] = (c[u.role] || 0) + 1;
    const seatsT = Number(o.seats_teacher || 0), seatsS = Number(o.seats_student || 0);
    return { ...o, regionLabel: o.region || REGION_NONE, admins: c.org_admin + c.platform_admin, teachers: c.teacher, students: c.student, totalAccounts: us.length, seatsT, seatsS, seats: seatsT + seatsS, util: seatsT + seatsS > 0 ? (c.teacher + c.student) / (seatsT + seatsS) : 0 };
  }), [orgs, users]);
  const rows = useMemo(() => rowsAll.filter((r) => {
    if (region && r.regionLabel !== region) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${r.name || ''}${r.code || ''}${r.contact || ''}${r.phone || ''}${r.regionLabel}`.toLowerCase().includes(k); }
    return true;
  }), [rowsAll, region, search]);
  const stats = useMemo(() => rowsAll.reduce((m, r) => { m.orgs += 1; m.admins += r.admins; m.teachers += r.teachers; m.students += r.students; return m; }, { orgs: 0, admins: 0, teachers: 0, students: 0 }), [rowsAll]);
  const exportCsv = () => { downloadCsv(`机构区域账号_${new Date().toISOString().slice(0, 10)}.csv`, ['机构名称', '机构编码', '所在区域', '联系人', '联系电话', '机构状态', '管理员数', '教师数', '学员数', '教师席位', '学员席位', '席位使用率'], rows.map((r) => [r.name, r.code, r.regionLabel, r.contact, r.phone, r.status === 'active' ? '正常' : r.status, r.admins, r.teachers, r.students, r.seatsT, r.seatsS, `${Math.round(r.util * 100)}%`])); };
  return (
    <>
      <PageHeader title="机构区域账号" icon={Global2Icon} sub="按机构所在区域查看各机构的账号构成（管理员 / 教师 / 学员）与席位配置，支持筛选与导出 CSV。" actions={<div className="row wrap" style={{ gap: 8 }}><Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button><Button icon={Download} onClick={exportCsv} disabled={!rows.length}>导出 CSV</Button></div>} />
      <div className="grid g4 mb16">
        <StatCard label="机构总数" value={fmtNum(stats.orgs)} icon={Building2} tone="purple" hint={`分布在 ${regions.length} 个区域`} />
        <StatCard label="机构管理员" value={fmtNum(stats.admins)} icon={ShieldCheckIcon} tone="blue" hint="含平台管理员" />
        <StatCard label="教师账号" value={fmtNum(stats.teachers)} icon={Users} tone="green" hint="机构内教师身份用户" />
        <StatCard label="学员账号" value={fmtNum(stats.students)} icon={GraduationIcon} tone="amber" hint="不含已删除账号" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索机构名称、编码、联系人…" width={240} />
          <Select value={region} onChange={(e) => setRegion(e.target.value)} placeholder="全部区域" options={regions.map((r) => ({ value: r, label: r }))} style={{ width: 'auto', minWidth: 140 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 家机构</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在加载机构账号…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={rowsAll.length === 0 ? '还没有机构' : '没有符合条件的机构'} emptyDesc={rowsAll.length === 0 ? '在「机构管理」中新增机构后，这里会自动汇总各机构账号。' : '调整筛选条件后再试。'} columns={[
              { key: 'org', title: '机构', render: (r) => <div><div className="row" style={{ gap: 6 }}><b style={{ fontSize: 13.5 }}>{r.name}</b>{r.status !== 'active' ? <Badge tone="gray">已停用</Badge> : null}</div><div className="row wrap" style={{ gap: 6, marginTop: 4 }}><Badge tone="blue"><MapPin size={11} />{r.regionLabel}</Badge>{r.code ? <span className="mono small muted">{r.code}</span> : null}</div></div> },
              { key: 'contact', title: '联系人', render: (r) => <div><div className="small">{r.contact || '—'}</div><div className="small muted">{r.phone || ''}</div></div> },
              { key: 'admins', title: '管理员', align: 'right', render: (r) => <span className="mono">{fmtNum(r.admins)}</span> },
              { key: 'teachers', title: '教师 / 席位', align: 'right', render: (r) => <span className="mono"><b>{r.teachers}</b><span className="muted"> / {r.seatsT}</span></span> },
              { key: 'students', title: '学员 / 席位', align: 'right', render: (r) => <span className="mono"><b>{r.students}</b><span className="muted"> / {r.seatsS}</span></span> },
              { key: 'util', title: '席位使用率', render: (r) => { const pct = Math.min(100, Math.round(r.util * 100)); const color = r.util >= 1 ? '#e04545' : r.util >= 0.8 ? '#f59e0b' : '#16a36a'; return <div style={{ minWidth: 110 }}><div className="row between small" style={{ marginBottom: 3 }}><span className="muted mono">{pct}%</span></div><MeterBar value={pct} max={100} color={color} height={6} /></div>; } },
              { key: 'plan', title: '套餐', render: (r) => <Badge tone="purple">{planLabel(r.plan)}</Badge> },
              { key: 'balance', title: '积分余额', align: 'right', render: (r) => <b className="mono" style={{ color: 'var(--primary)' }}>{fmtNum(r.balance_points || 0)}</b> },
            ]} />
          </div>
        )}
      </div>
    </>
  );
}
function planLabel(p) { return ({ standard: '标准版', flagship: '旗舰版', basic: '基础版', trial: '试用版', enterprise: '企业版' }[p] || p || '标准版'); }
function Global2Icon(props) { return <Globe2 {...props} />; }
function ShieldCheckIcon(props) { return <ShieldAlert {...props} />; }
function GraduationIcon(props) { return <Users {...props} />; }

/* ============================================================
   共享 IP 监测
============================================================ */
export function SuperSharedIp() {
  const q = useAsync(async () => {
    const [l, e, u] = await Promise.all([api('/admin/login-logs?page_size=200'), api('/admin/access-events?page_size=200'), api('/admin/users?page_size=200')]);
    return { logs: l.data || [], events: e.data || [], users: u.data || [] };
  }, []);
  const { orgMap } = useOrgs();
  const [onlyShared, setOnlyShared] = useState(true); const [search, setSearch] = useState(''); const [kind, setKind] = useState('');
  const logs = q.data?.logs || []; const events = q.data?.events || []; const users = q.data?.users || [];
  const userMap = useMemo(() => Object.fromEntries(users.map((u) => [Number(u.id), u])), [users]);
  const ipGroups = useMemo(() => {
    const map = new Map();
    const add = (ip, rec) => {
      if (!ip || !String(ip).trim() || ip === '127.0.0.1' || ip === '::1') return; // 本机回环不视为共享出口
      const key = String(ip).trim();
      if (!map.has(key)) map.set(key, { ip: key, records: [], users: new Map(), orgs: new Set(), roles: new Set(), success: 0, fail: 0, lastAt: '' });
      const g = map.get(key); g.records.push(rec); if (rec._result === 'success') g.success += 1; else if (rec._result === 'fail') g.fail += 1;
      if (rec.user_id) { const u = userMap[Number(rec.user_id)]; g.users.set(Number(rec.user_id), u?.name || rec.phone || `用户 #${rec.user_id}`); if (u?.role) g.roles.add(u.role); }
      else if (rec.phone) g.users.set(`phone:${rec.phone}`, rec.phone);
      if (rec.org_id) g.orgs.add(Number(rec.org_id)); if (rec.created_at && rec.created_at > g.lastAt) g.lastAt = rec.created_at;
    };
    for (const l of logs) add(l.ip, { ...l, _source: 'login', _result: l.result === 'success' || l.result === 'ok' ? 'success' : 'fail' });
    for (const e of events) add(e.ip, { ...e, _source: 'access', _result: e.kind || 'access' });
    for (const g of map.values()) { g.shared = g.users.size > 1 || g.orgs.size > 1; g.userCount = g.users.size; g.orgCount = g.orgs.size; }
    return [...map.values()].sort((a, b) => Number(b.shared) - Number(a.shared) || b.userCount - a.userCount || b.records.length - a.records.length);
  }, [logs, events, userMap]);
  const stats = useMemo(() => ({ ips: ipGroups.length, shared: ipGroups.filter((g) => g.shared).length, users: new Set(ipGroups.flatMap((g) => [...g.users.keys()])).size, orgs: new Set(ipGroups.flatMap((g) => [...g.orgs])).size }), [ipGroups]);
  const rows = useMemo(() => ipGroups.filter((g) => {
    if (onlyShared && !g.shared) return false;
    if (kind === 'fail' && g.fail === 0) return false; if (kind === 'cross_org' && g.orgCount < 2) return false; if (kind === 'multi_user' && g.userCount < 2) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${g.ip} ${[...g.users.values()].join(' ')}`.toLowerCase().includes(k); }
    return true;
  }), [ipGroups, onlyShared, kind, search]);
  return (
    <>
      <PageHeader title="共享 IP" icon={Share2} sub="从登录日志与访问事件中聚合出口 IP：同一 IP 关联多个账号或多个机构时标记为共享 IP，便于识别机构内共用网络、代理出口或异常登录。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g4 mb16">
        <StatCard label="来源 IP 数" value={fmtNum(stats.ips)} icon={Network} tone="purple" hint="已排除本机回环地址" />
        <StatCard label="共享 IP" value={fmtNum(stats.shared)} icon={Share2} tone="amber" hint="关联多个账号或多个机构的出口 IP" />
        <StatCard label="涉及账号" value={fmtNum(stats.users)} icon={Users} tone="blue" hint="产生过登录或访问记录的去重账号" />
        <StatCard label="涉及机构" value={fmtNum(stats.orgs)} icon={Building2} tone="green" hint="共享 IP 记录覆盖的机构数量" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索 IP、账号名称…" width={220} />
          <Select value={kind} onChange={(e) => setKind(e.target.value)} placeholder="全部共享类型" options={[{ value: 'multi_user', label: '多账号共用' }, { value: 'cross_org', label: '跨机构共用' }, { value: 'fail', label: '存在登录失败' }]} style={{ width: 'auto', minWidth: 140 }} />
          <button className={`chip ${onlyShared ? 'active' : ''}`} onClick={() => setOnlyShared((v) => !v)}><Share2 size={12} style={{ verticalAlign: -2 }} /> 仅看共享 IP</button>
          <div className="spacer" /><span className="small muted">共 {rows.length} 个 IP</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在聚合 IP 记录…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={ipGroups.length === 0 ? '还没有可分析的登录记录' : onlyShared ? '暂未发现共享 IP' : '没有符合条件的 IP'} emptyDesc={ipGroups.length === 0 ? '用户登录平台后系统会记录来源 IP（本地开发/演示时若使用 127.0.0.1 回环地址，属于本机访问，不纳入共享 IP 分析）。' : onlyShared ? '目前每个来源 IP 都只关联一个账号与一个机构，可关闭“仅看共享 IP”查看全部记录。' : '调整筛选条件后再试。'} columns={[
              { key: 'ip', title: '出口 IP', render: (g) => <div><b className="mono" style={{ fontSize: 13.5 }}>{g.ip}</b><div className="small muted" style={{ marginTop: 3 }}>登录成功 {g.success} · 失败 {g.fail} · 访问事件 {g.records.filter((r) => r._source === 'access').length}</div></div> },
              { key: 'users', title: '关联账号', render: (g) => <div className="row wrap" style={{ gap: 4, maxWidth: 260 }}>{[...g.users.values()].slice(0, 5).map((n, i) => <Badge key={i} tone="blue">{n}</Badge>)}{g.users.size > 5 ? <span className="small muted">等 {g.users.size} 个</span> : null}</div> },
              { key: 'orgs', title: '关联机构', render: (g) => <div className="row wrap" style={{ gap: 4, maxWidth: 220 }}>{[...g.orgs].slice(0, 3).map((id) => <Badge key={id} tone="gray">{orgMap?.[id]?.name || `机构 #${id}`}</Badge>)}{g.orgs.size === 0 ? <span className="small muted">—</span> : null}{g.orgs.size > 3 ? <span className="small muted">等 {g.orgs.size} 个</span> : null}</div> },
              { key: 'roles', title: '账号身份', render: (g) => <div className="row wrap" style={{ gap: 4 }}>{[...g.roles].map((r) => <Badge key={r} tone={r === 'student' ? 'green' : r === 'teacher' ? 'purple' : 'amber'}>{accountRoleLabel[r] || roleLabel(r)}</Badge>)}{g.roles.size === 0 ? <span className="small muted">—</span> : null}</div> },
              { key: 'shared', title: '判定', render: (g) => g.orgCount >= 2 ? <Badge tone="red" dot>跨机构共用</Badge> : g.userCount >= 2 ? <Badge tone="amber" dot>多账号共用</Badge> : <Badge tone="green" dot>单一账号</Badge> },
              { key: 'lastAt', title: '最近出现', render: (g) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{g.lastAt ? fmtTime(g.lastAt) : '—'}</span> },
            ]} />
          </div>
        )}
      </div>
      <div className="notice info mt16"><Info size={15} /><span>说明：同一机构的多名学员在校园网 / 家庭宽带 NAT 后共享同一公网 IP 属于正常现象；跨机构共用或伴随大量失败登录的 IP 建议重点核查。本地演示默认不记录外部真实 IP。</span></div>
    </>
  );
}

/* ============================================================
   访问异常
============================================================ */
export function SuperAccessAnomalies() {
  const q = useAsync(async () => {
    const [e, l, u, o, us] = await Promise.all([api('/admin/access-events?page_size=200'), api('/admin/login-logs?page_size=200'), api('/admin/users?page_size=200'), api('/admin/orgs?page_size=200'), api('/admin/usage-records?page_size=200')]);
    return { events: e.data || [], logs: l.data || [], users: u.data || [], orgs: o.data || [], usage: us.data || [] };
  }, []);
  const orgMap = useMemo(() => Object.fromEntries((q.data?.orgs || []).map((o) => [Number(o.id), o])), [q.data]);
  const userMap = useMemo(() => Object.fromEntries((q.data?.users || []).map((u) => [Number(u.id), u])), [q.data]);
  const [tab, setTab] = useState('anomalies'); const [level, setLevel] = useState(''); const [search, setSearch] = useState('');
  const events = q.data?.events || []; const logs = q.data?.logs || []; const usage = q.data?.usage || [];
  const anomalies = useMemo(() => {
    const list = [];
    // 1) 登录失败聚集：同一手机号或同一 IP 失败 >= 3 次
    const failLogs = logs.filter((l) => !(l.result === 'success' || l.result === 'ok'));
    const byPhone = new Map(); const byIp = new Map();
    for (const l of failLogs) { if (l.phone) { if (!byPhone.has(l.phone)) byPhone.set(l.phone, []); byPhone.get(l.phone).push(l); } if (l.ip) { if (!byIp.has(l.ip)) byIp.set(l.ip, []); byIp.get(l.ip).push(l); } }
    for (const [phone, arr] of byPhone) if (arr.length >= 3) list.push({ id: `lf-p-${phone}`, type: '登录失败聚集', level: arr.length >= 5 ? 'high' : 'medium', subject: phone, org: arr[0].org_id, summary: `账号 ${phone} 连续登录失败 ${arr.length} 次，最近原因：${arr[0].reason || '密码错误'}`, time: arr[0].created_at, advice: '建议联系账号持有人核实；如确认异常，可在「风控禁用」中临时禁用该账号。' });
    for (const [ip, arr] of byIp) { if (ip === '127.0.0.1' || ip === '::1') continue; if (arr.length >= 3) { const phones = new Set(arr.map((l) => l.phone).filter(Boolean)); list.push({ id: `lf-ip-${ip}`, type: '同 IP 多次登录失败', level: phones.size >= 3 ? 'high' : 'medium', subject: `${ip}（${phones.size} 个账号）`, org: arr[0].org_id, summary: `来源 IP ${ip} 在登录中失败 ${arr.length} 次，涉及账号：${[...phones].slice(0, 4).join('、')}${phones.size > 4 ? ' 等' : ''}`, time: arr[0].created_at, advice: '可能存在撞库或暴力尝试，建议核查来源并在网关层限制该 IP 的登录频率。' }); } }
    // 2) 访问事件中的限流 / 拒绝类事件
    for (const e of events) {
      const k=String(e.kind||'');const txt=`${k}${e.detail||''}`;
      if(k==='rate_limit'){
        const match=/^scope=(course_access|ai_request|works_publish); max_per_minute=(\d{1,5})$/.exec(String(e.detail||''));
        let detail='范围或阈值待核对';if(match){try{detail=rateScopeLabel(match[1])+' · 当时有效上限 '+parseRateLimit(match[2])+' 次/分钟';}catch{}}
        list.push({id:`ev-${e.id}`,type:'机构限流触发代表记录',level:'medium',subject:'机构范围聚合（不归因个人）',org:e.org_id,summary:detail+'；同机构同范围每60秒最多记录1条，不代表实际拒绝次数。',time:e.created_at,advice:'核对该机构当时的有效规则与教学安排，不据此判定某个学员或老师的异常行为。'});
      }else if(/rate|limit|限流|限频|block|deny|denied|forbidden|拒绝|拦截|异常/i.test(txt))list.push({id:`ev-${e.id}`,type:'其它访问拦截线索',level:/block|deny|forbidden|拒绝/i.test(txt)?'high':'medium',subject:userMap[Number(e.user_id)]?.name||`用户 #${e.user_id||'—'}`,org:e.org_id,summary:`${e.detail||`触发 ${k} 事件`}${e.ip?` · IP ${e.ip}`:''}${e.course_id?` · 课程 #${e.course_id}`:''}`,time:e.created_at,advice:'核对原始事件记录及实际业务原因。'});
    }
    // 3) 同一用户单小时 AI 调用 >= 20 次
    const buckets = new Map();
    for (const r of usage) { const hour = String(r.created_at || '').slice(0, 13); const key = `${r.user_id}|${hour}`; if (!buckets.has(key)) buckets.set(key, []); buckets.get(key).push(r); }
    for (const arr of buckets.values()) if (arr.length >= 20) { const r = arr[0]; const u = userMap[Number(r.user_id)]; const pts = arr.reduce((s, x) => s + Number(x.points || 0), 0); list.push({ id: `ai-${r.user_id}-${String(r.created_at).slice(0, 13)}`, type: 'AI 高频调用', level: 'medium', subject: u?.name || `用户 #${r.user_id}`, org: r.org_id, summary: `用户在 ${String(r.created_at).slice(0, 16)} 所在小时内发起 ${arr.length} 次 AI 调用，消耗 ${fmtNum(pts)} 积分`, time: r.created_at, advice: '核实为课堂集中使用还是脚本调用；如有异常可为该机构配置更低的限流阈值。' });
    }
    return list.sort((a, b) => (b.level === 'high' ? 1 : 0) - (a.level === 'high' ? 1 : 0));
  }, [logs, events, usage, userMap]);
  const stats = useMemo(() => ({ total: anomalies.length, high: anomalies.filter((a) => a.level === 'high').length, fails: logs.filter((l) => !(l.result === 'success' || l.result === 'ok')).length, events: events.length }), [anomalies, logs, events]);
  const rowsA = useMemo(() => anomalies.filter((a) => { if (level && a.level !== level) return false; if (search.trim()) { const k = search.trim().toLowerCase(); return `${a.type}${a.subject}${a.summary}`.toLowerCase().includes(k); } return true; }), [anomalies, level, search]);
  const rowsE = useMemo(() => events.filter((e) => { if (search.trim()) { const k = search.trim().toLowerCase(); return `${e.kind || ''}${e.detail || ''}${e.ip || ''}${e.region || ''}`.toLowerCase().includes(k); } return true; }), [events, search]);
  const kindTone = (k) => /rate|限流|限频/i.test(k) ? 'amber' : /block|deny|forbidden|拒绝/i.test(k) ? 'red' : /login|登录/i.test(k) ? 'blue' : 'gray';
  return (
    <>
      <PageHeader title="访问异常" icon={ShieldAlert} sub="从已加载记录提取登录失败聚集、真实机构限流代表事件与 AI 高频调用等线索。机构限流聚合不代表个人异常或逐次请求统计。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g4 mb16">
        <StatCard label="异常线索总数" value={fmtNum(stats.total)} icon={ShieldAlert} tone={stats.total ? 'amber' : 'green'} hint="登录失败聚集 / 限流拦截 / AI 高频调用" />
        <StatCard label="高风险线索" value={fmtNum(stats.high)} icon={AlertTriangle} tone="red" hint="失败 ≥5 次、同 IP 多账号或明确拦截" />
        <StatCard label="登录失败记录" value={fmtNum(stats.fails)} icon={XCircle} tone="purple" hint="最近 200 条登录日志中的失败尝试" />
        <StatCard label="访问事件记录" value={fmtNum(stats.events)} icon={Activity} tone="blue" hint="课程访问 / 限流 / 内容拦截等事件" />
      </div>
      <div className="card pad-0">
        <div style={{ padding: '8px 14px 0' }}><Tabs value={tab} onChange={setTab} tabs={[{ key: 'anomalies', label: '异常线索', icon: AlertTriangle, count: anomalies.length }, { key: 'events', label: '全部访问事件', icon: Activity, count: events.length }]} /></div>
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '10px 16px' }}>
          <SearchBox value={search} onChange={(v) => setSearch(v)} placeholder={tab === 'anomalies' ? '搜索类型、主体、说明…' : '搜索事件类型、详情、IP、区域…'} width={240} />
          {tab === 'anomalies' ? <Select value={level} onChange={(e) => setLevel(e.target.value)} placeholder="全部等级" options={[{ value: 'high', label: '高风险' }, { value: 'medium', label: '中风险' }]} style={{ width: 'auto', minWidth: 110 }} /> : null}
          <div className="spacer" /><span className="small muted">{tab === 'anomalies' ? `共 ${rowsA.length} 条线索` : `共 ${rowsE.length} 条事件`}</span>
        </div>
        {q.loading && !q.data ? <Loading text="正在分析访问数据…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : tab === 'anomalies' ? (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rowsA} emptyText={anomalies.length === 0 ? '暂未发现访问异常' : '没有符合条件的线索'} emptyDesc={anomalies.length === 0 ? '当前已加载记录没有符合聚合规则的线索；不代表未发生其它异常。' : '调整筛选条件后再试。'} columns={[
              { key: 'level', title: '风险等级', render: (a) => <Badge tone={a.level === 'high' ? 'red' : 'amber'} dot>{a.level === 'high' ? '高风险' : '中风险'}</Badge> },
              { key: 'type', title: '异常类型', render: (a) => <div><b style={{ fontSize: 13.5 }}>{a.type}</b><div className="small muted" style={{ marginTop: 3 }}>{a.subject}</div></div> },
              { key: 'summary', title: '线索详情', render: (a) => <span className="small" style={{ display: 'inline-block', maxWidth: 360, lineHeight: 1.6 }}>{a.summary}</span> },
              { key: 'org', title: '所属机构', render: (a) => <span className="small">{a.org ? (orgMap[Number(a.org)]?.name || `机构 #${a.org}`) : '—'}</span> },
              { key: 'time', title: '最近发生时间', render: (a) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(a.time)}</span> },
              { key: 'advice', title: '处置建议', render: (a) => <span className="small muted" style={{ display: 'inline-block', maxWidth: 240, lineHeight: 1.55 }}>{a.advice}</span> },
            ]} />
          </div>
        ) : (
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rowsE} emptyText="还没有访问事件记录" emptyDesc="仅展示实际保存的访问事件。机构限流每机构每范围60秒最多一条代表记录，不是逐次拦截次数。" columns={[
              { key: 'created_at', title: '时间', render: (e) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(e.created_at)}</span> },
              { key: 'kind', title: '事件类型', render: (e) => <Badge tone={kindTone(e.kind || '')}>{e.kind || '访问'}</Badge> },
              { key: 'user', title: '用户', render: (e) => { if(e.kind==='rate_limit')return <span className="small muted">机构聚合（不归因个人）</span>;const u = userMap[Number(e.user_id)]; return <div><div className="small">{u?.name || (e.user_id ? `用户 #${e.user_id}` : '匿名')}</div><div className="small muted">{u ? roleLabel(u.role) : ''}</div></div>; } },
              { key: 'org', title: '机构', render: (e) => <span className="small">{e.org_id ? (orgMap[Number(e.org_id)]?.name || `机构 #${e.org_id}`) : '—'}</span> },
              { key: 'course', title: '课程', render: (e) => <span className="small">{e.course_id ? `课程 #${e.course_id}` : '—'}</span> },
              { key: 'detail', title: '详情', render: (e) => <span className="small" style={{ display: 'inline-block', maxWidth: 300, lineHeight: 1.55 }}>{e.detail || '—'}</span> },
              { key: 'ip', title: '来源 IP / 区域', render: (e) => <div><span className="mono small">{e.ip || '—'}</span>{e.region ? <div className="small muted">{e.region}</div> : null}</div> },
            ]} />
          </div>
        )}
      </div>
      <div className="notice info mt16"><Info size={15} /><span>本页线索为规则型派生结果（阈值：同账号 / 同 IP 登录失败 ≥3 次、单用户单小时 AI 调用 ≥20 次），仅用于运营排查参考，不代表对任何账号的最终认定。</span></div>
    </>
  );
}
