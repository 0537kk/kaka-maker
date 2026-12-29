import {seatUsage,serviceWindowView,institutionOperationError,isSeatConflict} from './institution-entitlements.js';
import {ACCOUNT_SEAT_EXPIRY_HINT,accountExpiryDraft,accountExpiryPayload} from './account-expiry.js';
import {AccountExpiryField,AccountExpiryBadge} from './AccountExpiryField.jsx';
import {PACKAGE_DATE_HINT,PACKAGE_GRANT_HINT,PACKAGE_RENEW_HINT,PACKAGE_BOOSTER_HINT,activePackage,normalizePackageModelOptions,initialModelPolicy,modelPolicyPayload,packageAccountPatch,stableOrderAttempt,validateOrderForm} from './package-entitlements.js';
import {PackageModelPolicy,PackageModelPolicyBadge,PackageDateBadge,PackageAccountFields,RenewalPreview,OrderReceiptCell} from './PackageEntitlementFields.jsx';
import {brand,brandText} from '../brand.js';
import {OrgGuardianNotices} from './GuardianNoticePage.jsx';
import { canAccessRoute, can } from '../permissions.js';
import {PaymentStatus,OrderStatus,RechargeOrderModal} from './RechargeShared.jsx';
import {InvoiceRequestAction} from './InvoicePages.jsx';
import RefundPanel,{RefundRequestAction} from './RefundPanel.jsx';
import {parsePaymentStatus,amountFen,pointsEstimate,parseRechargeOrder,listRechargeOrders,channelLabel,canMockSimulate,verifiedCredit,requestForAttempt,requestPayload,loadAttempt,saveAttempt,clearAttempt,noOrderCreated,paymentError} from './recharge-policy.js';
// 机构工作台页面（原创）
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  LayoutDashboard, Users, BookOpen, FolderKanban, Wallet, Trophy, Inbox as InboxIcon, Megaphone, BellRing, GraduationCap,
  Plus, Pencil, Trash2, Shuffle, Archive, RotateCcw, Download, Send, CheckCircle2, Circle, Clock, CalendarDays, Sparkles,
  ChevronLeft, ChevronRight, CreditCard, QrCode, Receipt, PackageOpen, UserPlus, UserMinus, RefreshCw, ClipboardCheck,
  AlertTriangle, Info, ArrowRight, PlayCircle, Star, Crown, Rocket, Heart, ExternalLink, Settings2, Search, Save, X,
} from 'lucide-react';
import {
  api, downloadFile, useAuth, fmtTime, fmtDate, fmtNum, fmtMoney, parseJsonField, STATUS_LABEL, SOURCE_LABEL, ROLE_LABEL,
} from '../api.js';
import {
  PageHeader, StatCard, Badge, Button, Modal, Field, Input, Select, Textarea, Switch, Tabs, SearchBox, DataTable,
  EmptyState, Loading, Avatar, CrudPage, StatusBadge, statusTone, useToast, useConfirm,
} from '../components.jsx';

/* ---------------- 通用 Hook ---------------- */
export function useAsync(loader, deps = []) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(async (silent = false) => {
    if (!silent) setState((s) => ({ ...s, loading: true }));
    try {
      const res = await loader();
      setState({ data: res?.data !== undefined ? res.data : res, loading: false, error: null, raw: res });
      return res;
    } catch (e) { setState((s) => ({ ...s, loading: false, error: e })); throw e; }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load().catch(() => {}); }, [load]);
  return { ...state, reload: load, setData: (d) => setState((s) => ({ ...s, data: d })) };
}

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const MODE_LABEL = { live: '直播课', online: '在线课' };
const KIND_LABEL = { package: '套餐开通', booster: '加油包', combo: '套餐 + 加油包', draft: '草稿', web: '创意网页', game: '小游戏', python: 'Python', cpp: 'C++', arduino: 'Arduino', microbit: 'micro:bit', image: 'AI 绘画', video: 'AI 视频', audio: 'AI 音乐', doc: '文档' };
const USAGE_LABEL = { poster: '海报', banner: '横幅', flyer: '传单', social: '朋友圈素材', video: '短视频', other: '其他' };

/* ============================================================
   机构首页
============================================================ */
export function OrgHome() {
  const nav = useNavigate();
  const { user } = useAuth();
  const toast = useToast();
  const home = useAsync(() => api('/org/home'), []);
  const meetings = useAsync(() => can(user,'meeting.manage') ? api('/org/meetings?state=live') : Promise.resolve({data:[]}), [user]);
  const usage = useAsync(() => can(user,'billing.manage') ? api('/org/usage/overview') : Promise.resolve({data:null}), [user]);
  if (home.loading && !home.data) return <Loading text="正在加载机构工作台…" />;
  if (home.error && !home.data) return <EmptyState icon={AlertTriangle} title="加载失败" desc={home.error.message} action={<Button onClick={() => home.reload().catch(() => {})}>重试</Button>} />;
  const d = home.data || {}; const org = d.org || {}; const c = d.counts || {};
  const teacherSeat=seatUsage(d.entitlements,'teacher'),studentSeat=seatUsage(d.entitlements,'student'),service=serviceWindowView(d.entitlements||{});
  const live = meetings.data || [];
  const ledger = usage.data?.ledger || [];
  const hour = new Date().getHours();
  const greet = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const quick = [
    { label: '班级管理', desc: `${c.classes || 0} 个进行中的班级`, icon: Users, to: '/org/classes', tone: 'purple' },
    { label: '课程中心', desc: '官方课 · 本校课 · 广场课', icon: BookOpen, to: '/org/courses', tone: 'blue' },
    { label: '学员开通', desc: '统一开通或逐单激活', icon: ClipboardCheck, to: '/org/student-orders', tone: 'green' },
    { label: '积分充值', desc: '在线充值 · 演示支付', icon: Wallet, to: '/org/recharge', tone: 'orange' },
    { label: '作品社区', desc: '看看孩子们发布了什么', icon: FolderKanban, to: '/org/works', tone: 'pink' },
    { label: '作品数据', desc: '按类型与班级看发布情况', icon: Sparkles, to: '/org/works/data', tone: 'purple' },
    { label: '黑客松', desc: '赛季设置与作品审核', icon: Trophy, to: '/org/hackathon', tone: 'amber' },
    { label: '账号管理', desc: '老师与学员账号', icon: UserPlus, to: '/org/accounts', tone: 'blue' },
  ];
  return (
    <>
      <div className="hero-card mb16">
        <div>
          <h2>{greet}，{user?.name} 👋</h2>
          <p>欢迎回到「{org.name || '我的机构'}」。今天也一起把孩子们的奇思妙想，变成真正能运行的小作品吧。</p>
          <div className="row mt12">
            {canAccessRoute(user,'/org/classes')?<Button variant="soft" onClick={()=>nav('/org/classes')} icon={Rocket}>去管理班级</Button>:null}
            {canAccessRoute(user,'/org/courses')?<Button variant="outline" onClick={()=>nav('/org/courses')} icon={BookOpen}>浏览课程中心</Button>:null}
          </div>
        </div>
        <div className="hero-metrics">
          <div className="hm"><b>{fmtNum(org.balance_points)}</b><span>机构积分余额</span></div>
          <div className="hm"><b>{fmtNum(c.published_works)}</b><span>已发布作品</span></div>
          <div className="hm"><b>{fmtNum(d.inbox_unread)}</b><span>未读提醒</span></div>
        </div>
      </div>

      <div className="grid g4 mb16">
        <StatCard label="已启用教师（占用席位）" value={teacherSeat.known?fmtNum(teacherSeat.value):'—'} icon={GraduationCap} tone={teacherSeat.over?'amber':'blue'} hint={teacherSeat.hint} onClick={canAccessRoute(user,'/org/accounts')?()=>nav('/org/accounts'):undefined} />
        <StatCard label="已启用学员（占用席位）" value={studentSeat.known?fmtNum(studentSeat.value):'—'} icon={Users} tone={studentSeat.over?'amber':'purple'} hint={studentSeat.hint} onClick={canAccessRoute(user,'/org/accounts')?()=>nav('/org/accounts'):undefined} />
        <StatCard label="进行中的班级" value={fmtNum(c.classes)} icon={BookOpen} tone="green" hint="活跃班级" onClick={canAccessRoute(user,'/org/classes')?()=>nav('/org/classes'):undefined} />
        <StatCard label="本校课包" value={fmtNum(c.courses)} icon={FolderKanban} tone="orange" hint="含草稿与已发布" onClick={canAccessRoute(user,'/org/courses')?()=>nav('/org/courses'):undefined} />
      </div>

      <div className="card mb16">
        <div className="card-head"><h3><Sparkles size={16} color="var(--primary)" />快捷入口</h3></div>
        <div className="quick-grid">
          {quick.filter(q=>canAccessRoute(user,q.to)).map((q) => (
            <div key={q.label} className="quick-item" onClick={() => nav(q.to)}>
              <div className={`qi-ico stat-ico ${q.tone}`} style={{ width: 38, height: 38 }}><q.icon size={18} /></div>
              <div><b>{q.label}</b><span>{q.desc}</span></div>
            </div>
          ))}
        </div>
      </div>

      <div className="split-2">
        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h3><PlayCircle size={16} color="var(--primary)" />正在进行的课堂</h3>
              <span className="more" onClick={() => meetings.reload().catch(() => {})}><RefreshCw size={12} />刷新</span>
            </div>
            {meetings.loading ? <Loading text="检查课堂…" /> : live.length === 0 ? (
              <EmptyState icon={PlayCircle} title="现在没有进行中的直播课堂" desc="老师在桌面端发起课堂后，这里会实时显示课堂标题、班级与加入人数。" />
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                {live.map((m) => (
                  <div key={m.id} className="row between" style={{ border: '1px solid var(--line)', borderRadius: 14, padding: '12px 14px' }}>
                    <div className="row">
                      <Avatar name={m.opened_by_name || '师'} tone="c2" />
                      <div>
                        <b>{m.title}</b>
                        <div className="small muted">{m.class_name} · {m.lesson_title} · 带领人 {m.opened_by_name}</div>
                      </div>
                    </div>
                    <div className="row">
                      <Badge tone="green" dot>进行中</Badge>
                      <span className="tag-chip"><Users size={12} /> {m.attendees} 人已加入</span>
                      <span className="tag-chip mono">课堂码 {m.join_code}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="notice info mt12"><Info size={15} /><span>课堂开课、提示词板、AI 对话次数上限与学员交接由老师在桌面端操作；管理后台只读展示进行中的课堂。</span></div>
          </div>

          <div className="card">
            <div className="card-head"><h3><Receipt size={16} color="var(--primary)" />最近积分流水</h3>{canAccessRoute(user,'/org/recharge')?<span className="more" onClick={()=>nav('/org/recharge')}>查看充值 <ChevronRight size={13} /></span>:null}</div>
            {usage.loading ? <Loading /> : ledger.length === 0 ? <EmptyState icon={Receipt} title="暂无积分流水" /> : (
              <DataTable
                rowKey="id"
                columns={[
                  { key: 'created_at', title: '时间', render: (r) => <span className="small muted">{fmtTime(r.created_at)}</span> },
                  { key: 'kind', title: '类型', render: (r) => <Badge tone={r.points >= 0 ? 'green' : 'amber'}>{({ initial_grant: '开户赠送', recharge: '在线充值', package_grant: '套餐发放', booster_grant: '加油包', ai_usage: 'AI 消耗', hackathon_reward: '黑客松奖励', manual_adjust: '手动调整' }[r.kind]) || r.kind}</Badge> },
                  { key: 'note', title: '说明', render: (r) => <span className="ellipsis" style={{ display: 'inline-block', maxWidth: 220 }}>{r.note || '—'}</span> },
                  { key: 'points', title: '积分变动', align: 'right', render: (r) => <b className={r.points >= 0 ? 'mono' : 'mono'} style={{ color: r.points >= 0 ? 'var(--green)' : 'var(--orange)' }}>{r.points > 0 ? '+' : ''}{fmtNum(r.points)}</b> },
                ]}
                rows={ledger.slice(0, 8)}
              />
            )}
          </div>
        </div>

        <div className="stack">
          <div className="balance-card">
            <div className="bl">机构积分账户 · {org.plan === 'flagship' ? '旗舰版' : '标准版'}</div>
            <div className="bv">{fmtNum(org.balance_points)}<small>积分</small></div>
            <div className="bl">机构编码 {org.code} · 服务到期 {org.contract_end || '长期'}</div>
            <div className="row mt16">
              {canAccessRoute(user,'/org/recharge')?<Button variant="soft" onClick={()=>nav('/org/recharge')} icon={Wallet}>立即充值</Button>:null}
              {canAccessRoute(user,'/org/billing-packages')?<Button variant="outline" style={{ background: 'rgba(255,255,255,.1)', borderColor: 'rgba(255,255,255,.2)', color: '#fff' }} onClick={()=>nav('/org/billing-packages')} icon={PackageOpen}>管理积分套餐</Button>:null}
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h3><Heart size={16} color="var(--pink)" />本周小提醒</h3></div>
            <div className="stack" style={{ gap: 10 }}>
              <div className="row"><span className="tag-chip">作品</span><span className="small">已发布 <b>{c.published_works}</b> 件作品，去作品社区给他们点个赞吧。</span></div>
              <div className="row"><span className="tag-chip">积分</span><span className="small">累计消耗 <b>{fmtNum(d.usage?.points)}</b> 积分，共 <b>{fmtNum(d.usage?.calls)}</b> 次 AI 调用。</span></div>
              <div className="row"><span className="tag-chip">消息</span><span className="small">有 <b>{d.inbox_unread}</b> 条{brand.persona}提醒待查看。</span></div>
            </div>
            <div className="divider" />
            {canAccessRoute(user,'/org/inbox')?<Button variant="outline" className="block" onClick={()=>nav('/org/inbox')} icon={InboxIcon}>打开{brand.persona}提醒</Button>:null}
          </div>
          <div className="card">
            <div className="card-head"><h3><Clock size={16} color="var(--blue)" />机构信息</h3></div>
            <div className="kv-grid">
              <div className="kv"><label>机构名称</label><div>{org.name}</div></div>
              <div className="kv"><label>所属地区</label><div>{org.region || '未设置'}</div></div>
              <div className="kv"><label>运营服务期限</label><div><Badge tone={service.tone}>{service.label}</Badge><p className="small muted">{service.period}</p></div></div>
              <div className="kv"><label>机构状态</label><div><StatusBadge status={org.status} label={STATUS_LABEL[org.status] || org.status} /></div></div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/* ============================================================
   账号管理
============================================================ */
import AccountBatchDialog from './AccountBatchDialog.jsx';

export function OrgAccounts() {
  const [batchOpen,setBatchOpen]=useState(false);
  const toast = useToast(); const confirm = useConfirm();
  const [tab, setTab] = useState('student');
  const [q, setQ] = useState('');
  const [pkgFilter, setPkgFilter] = useState('');
  const [modal, setModal] = useState(null); // {mode:'add'|'edit', row}
  const [form, setForm] = useState({});
  const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const [act, setAct] = useState(null); const [actForm, setActForm] = useState({ package_id: '', months: 1, amount: '', note: '' });
  const [actErr, setActErr] = useState('');
  const actRequest=useRef(null),actLock=useRef(false),accountLock=useRef(false);
  const packages = useAsync(() => api('/org/billing-packages'), []);
  const home = useAsync(() => api('/org/home'), []);
  const list = useAsync(async () => {
    if (tab === 'trash') { const r = await api('/org/accounts?include_deleted=1&page_size=500'); return { data: (r.data || []).filter((u) => u.status === 'deleted') }; }
    return api(`/org/accounts?role=${tab}&page_size=300`);
  }, [tab]);
  const pkgList = packages.data || [];
  const pkgName = (id) => pkgList.find((p) => Number(p.id) === Number(id))?.name || (id ? `套餐 #${id}` : '未开通');
  const rows = (list.data || []).filter((u) => {
    if (pkgFilter && String(u.package_id || '') !== pkgFilter) return false;
    if (q.trim()) { const k = q.trim().toLowerCase(); return String(u.name).toLowerCase().includes(k) || String(u.phone).includes(k); }
    return true;
  });
  const counts = { student: home.data?.counts?.students, teacher: home.data?.counts?.teachers };
  const entitlements=home.data?.entitlements,teacherSeat=seatUsage(entitlements,'teacher'),studentSeat=seatUsage(entitlements,'student');
  const refreshSeat=()=>home.reload(true).catch(()=>{});
  const seatFailure=e=>{if(isSeatConflict(e))void refreshSeat();return institutionOperationError(e);};

  const openAdd = () => {
    setErr('');
    setForm({ name: '', phone: '', role: tab === 'teacher' ? 'teacher' : 'student', password: '', package_id: '',package_expire_at:'', status: 'active',expiry:accountExpiryDraft(undefined,{creating:true}) });
    setModal({ mode: 'add' });
  };
  const openEdit = (row) => {
    setErr('');
    setForm({ name: row.name, phone: row.phone, role: row.role, password: '', status: row.status, package_id: row.package_id??'',package_expire_at:row.package_expire_at??'',expiry:accountExpiryDraft(row.account_expires_at) });
    setModal({ mode: 'edit', row });
  };
  const save = async () => {
    setErr('');
    if (!form.name.trim()) { setErr('请填写姓名'); return; }
    if (!/^1\d{10}$/.test(String(form.phone))) { setErr('请输入 11 位手机号'); return; }
    if (modal?.mode === 'add' && String(form.password||'').length < 6) { setErr('请设置至少 6 位的初始密码；正式环境须至少 10 位且不能使用演示口令'); return; }
    if (modal?.mode === 'edit' && form.password && form.password.length < 6) { setErr('新密码至少 6 位'); return; }
    if(accountLock.current||saving||!modal)return;
    const payload = { name: form.name.trim(), phone: form.phone, role: form.role,status: form.status };
    let packagePatch;try{packagePatch=packageAccountPatch(form,modal.mode==='edit'?modal.row:null);Object.assign(payload,accountExpiryPayload(form.expiry),packagePatch);}catch(e){setErr(e.message);return;}
    if (form.password) payload.password = form.password;
    accountLock.current=true;
    if(Object.keys(packagePatch).length&&(modal.mode==='edit'||packagePatch.package_id!==null||packagePatch.package_expire_at!==null)){
      const ok=await confirm({title:'直接校正套餐档案',okText:'确认校正',message:'此操作仅直接调整套餐关联或到期日，可能改变该账号的付费 AI 权益；不会发放积分、创建订单、改变独立账号有效期或登录状态。正常购买请使用开通 / 续期。确定继续吗？'});if(!ok){accountLock.current=false;return;}
    }
    setSaving(true);
    try {
      if (modal.mode === 'add') await api('/org/accounts', { method: 'POST', body: { ...payload, status: 'active' } });
      else {
        delete payload.role;
        await api(`/org/accounts/${modal.row.id}`, { method: 'PUT', body: payload });
      }
      toast.success(modal.mode === 'add' ? '账号已创建' : '账号信息已保存');
      setModal(null); await list.reload(); void refreshSeat();
    } catch (e) { setErr(seatFailure(e)); } finally { setSaving(false);accountLock.current=false; }
  };
  const toggleStatus = async (row) => {
    const next = row.status === 'active' ? 'disabled' : 'active';
    if (next === 'disabled') {
      const ok = await confirm({ title: '停用账号', danger: true, okText: '停用', message: `停用「${row.name}」后，该账号将立即无法登录（已登录的会话也会失效）。确定继续吗？` });
      if (!ok) return;
    }
    try { await api(`/org/accounts/${row.id}`, { method: 'PUT', body: { status: next } }); toast.success(next === 'disabled' ? '账号已停用' : '账号已启用'); await list.reload(); void refreshSeat(); }
    catch (e) { toast.error(seatFailure(e)); }
  };
  const softDelete = async (row) => {
    const ok = await confirm({ title: '删除账号', danger: true, okText: '移入回收站', message: `将「${row.name}」移入回收站后，该账号将无法登录，可稍后在回收站恢复。` });
    if (!ok) return;
    try { await api(`/org/accounts/${row.id}`, { method: 'DELETE' }); toast.success('已移入回收站'); await list.reload(); void refreshSeat(); }
    catch (e) { toast.error(seatFailure(e)); }
  };
  const restore = async (row) => {
    try { await api(`/org/accounts/${row.id}/restore`, { method: 'POST' }); toast.success('账号已恢复'); await list.reload(); void refreshSeat(); } catch (e) { toast.error(seatFailure(e)); }
  };
  const openAct = (row) => {
    setActErr(''); const active=pkgList.filter(activePackage),first = active.find((p) => Number(p.id) === Number(row.package_id)) || active[0];
    setAct({ row });
    setActForm({ package_id: first ? String(first.id) : '', months: 1,kind:'package', amount: first ? String(first.monthly_price) : '0', note: row.package_id ? '套餐续期' : '新开通套餐' });
  };
  const actPkg = pkgList.find((p) => activePackage(p)&&String(p.id) === String(actForm.package_id));
  const setActMonths = (m) => { const n=Number(m);setActForm(s=>({...s,months:m,amount:actPkg&&Number.isInteger(n)&&n>=1&&n<=36?String(Number(actPkg.monthly_price)*n):s.amount})); };
  const submitAct = async () => {
    if(!act||actLock.current||saving)return;
    setActErr('');
    if(!actPkg){setActErr('请选择已上架的积分套餐');return;}
    let body,next;try{body={package_id:Number(actForm.package_id),...validateOrderForm(actForm.months,actForm.amount),kind:actForm.kind||'package',note:actForm.note};next=stableOrderAttempt(actRequest.current,{account_id:act.row.id,...body});}catch(e){setActErr(e.message);return;}
    actLock.current=true;
    if(actRequest.current&&actRequest.current.fingerprint!==next.fingerprint){
      const ok=await confirm({title:'核对上一笔订单',okText:'确认新订单',message:'上一笔订单结果尚未核对。请先查看订单记录；如确实需要不同内容的新订单，再确认提交。'});if(!ok){actLock.current=false;return;}
    }
    actRequest.current=next;setSaving(true);
    try {
      const r=await api(`/org/accounts/${act.row.id}/activate`,{method:'POST',body:{...body,request_id:next.request_id}});
      actRequest.current=null;
      const points=r.data?.order?.granted_points??r.data?.granted_points;
      toast.success(points!==null&&Number.isSafeInteger(points)?`订单已生效，机构共享积分增加 ${fmtNum(points)}${r.data?.idempotent?'（原订单回执）':''}`:'订单已生效，请查看实际订单回执。');
      setAct(null);await list.reload().catch(()=>{});void refreshSeat();
    }catch(e){setActErr(seatFailure(e));}finally{setSaving(false);actLock.current=false;}
  };
  const cols = [
    { key: 'name', title: '账号', render: (r) => <div className="row"><Avatar name={r.name} tone={`c${(Number(r.id) % 5) + 1}`} /><div><b>{r.name}</b><div className="small muted mono">{r.phone}</div></div></div> },
    ...(tab === 'trash' ? [] : [{ key: 'role', title: '角色', render: (r) => <Badge tone={r.role === 'teacher' ? 'blue' : 'purple'}>{ROLE_LABEL[r.role] || r.role}</Badge> }]),
    ...(tab === 'trash' ? [{ key: 'deleted_at', title: '删除时间', render: (r) => <span className="small muted">{fmtTime(r.deleted_at)}</span> }] : [
      { key: 'status', title: '状态', render: (r) => <Badge tone={r.status === 'active' ? 'green' : 'red'} dot>{r.status === 'active' ? '正常' : '已停用'}</Badge> },
      {key:'account_expires_at',title:'账号有效期',render:r=><AccountExpiryBadge value={r.account_expires_at}/>},
      {key:'package',title:'当前套餐',render:r=><div><div>{r.package_id?<b>{pkgName(r.package_id)}</b>:<span className="muted">未关联专属套餐</span>}</div><PackageDateBadge account={r} pkg={pkgList.find(p=>Number(p.id)===Number(r.package_id))}/></div>},
      { key: 'last_login_at', title: '最近登录', render: (r) => <span className="small muted">{r.last_login_at ? fmtTime(r.last_login_at) : '从未登录'}</span> },
    ]),
    {
      key: '__ops', title: '操作', render: (r) => tab === 'trash'
        ? <div className="actions"><Button variant="soft" size="sm" icon={RotateCcw} onClick={() => restore(r)}>恢复账号</Button></div>
        : <div className="actions">
            <Button variant="ghost" size="sm" icon={Pencil} onClick={() => openEdit(r)}>编辑</Button>
            <Button variant="soft" size="sm" icon={Crown} onClick={() => openAct(r)}>{r.package_id ? '续期' : '开通'}</Button>
            <Button variant="ghost" size="sm" onClick={() => toggleStatus(r)}>{r.status === 'active' ? '停用' : '启用'}</Button>
            <Button variant="ghost-danger" size="sm" icon={Trash2} onClick={() => softDelete(r)}>删除</Button>
          </div>,
    },
  ];
  return (
    <>
      <PageHeader title="账号管理" icon={Users} sub={`管理本机构老师与学员。正常启用的账号占用席位，停用会立即释放席位并失去登录态；恢复、启用或新增须由服务器实时核验。${ACCOUNT_SEAT_EXPIRY_HINT}`}
        actions={<><Button variant="outline" onClick={()=>setBatchOpen(true)}>批量账号管理</Button><Button icon={Plus} onClick={openAdd}>新增{pkgList.length || tab === 'teacher' ? '' : ''}账号</Button></>} />
      {batchOpen&&<AccountBatchDialog scope="org" accounts={rows} onCancel={()=>setBatchOpen(false)} onCompleted={()=>{void list.reload(true);void home.reload(true);}}/>}
      <div className="grid g4 mb16">
        <StatCard label="已启用教师（占用席位）" value={teacherSeat.known?fmtNum(teacherSeat.value):'—'} icon={GraduationCap} tone={teacherSeat.over?'amber':'blue'} hint={teacherSeat.hint} />
        <StatCard label="已启用学员（占用席位）" value={studentSeat.known?fmtNum(studentSeat.value):'—'} icon={Users} tone={studentSeat.over?'amber':'purple'} hint={studentSeat.hint} />
        <StatCard label="积分套餐" value={fmtNum(pkgList.length)} icon={PackageOpen} tone="green" hint="用于学员开通与续期" />
        <StatCard label="机构积分余额" value={fmtNum(home.data?.org?.balance_points)} icon={Wallet} tone="orange" hint="套餐及加油包发入共享余额" />
      </div>
      {(teacherSeat.over||studentSeat.over||teacherSeat.zero||studentSeat.zero)&&<div className="notice warn mb12" role="status"><AlertTriangle size={15}/><span>存在零席位、旧超额或待修复容量。既有账号不会自动停用；新增、恢复和启用由服务端实时检查。请联系平台核对席位。</span></div>}
      <div className="card pad-0">
        <div style={{ padding: '14px 16px 12px' }} className="row wrap between">
          <Tabs value={tab} onChange={(k) => { setTab(k); setPkgFilter(''); }} tabs={[{ key: 'student', label: '学员', count: counts.student }, { key: 'teacher', label: '老师', count: counts.teacher }, { key: 'trash', label: '回收站' }]} />
          <div className="row wrap">
            <SearchBox value={q} onChange={setQ} placeholder="搜索姓名或手机号…" />
            {tab !== 'trash' ? <Select value={pkgFilter} onChange={(e) => setPkgFilter(e.target.value)} placeholder="全部套餐" options={pkgList.map((p) => ({ value: String(p.id), label: p.name }))} style={{ width: 'auto', minWidth: 140 }} /> : null}
            <button type="button" className="icon-btn" title="刷新" onClick={() => {list.reload().catch(()=>{});void refreshSeat();}}><RefreshCw size={15} /></button>
          </div>
        </div>
        <DataTable columns={cols} rows={rows} loading={list.loading} emptyText="还没有账号" emptyDesc={tab === 'trash' ? '回收站是空的，删除的账号会出现在这里。' : '点击右上角「新增账号」为老师或学员开通账号。'} />
      </div>

      <Modal open={!!modal} title={modal?.mode === 'add' ? '新增账号' : `编辑账号 · ${modal?.row?.name || ''}`} onClose={() => setModal(null)} width={560}
        footer={<><Button variant="outline" onClick={() => setModal(null)}>取消</Button><Button loading={saving} onClick={save}>{modal?.mode === 'add' ? '创建账号' : '保存修改'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="form-grid">
          <Field label="姓名" required><Input value={form.name || ''} onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))} placeholder="如：小满" /></Field>
          <Field label="手机号" required><Input value={form.phone || ''} onChange={(e) => setForm((s) => ({ ...s, phone: e.target.value.replace(/\D/g, '').slice(0, 11) }))} placeholder="11 位手机号（登录账号）" /></Field>
          <Field label="角色" required><Select value={form.role || ''} disabled={modal?.mode === 'edit'} onChange={(e) => setForm((s) => ({ ...s, role: e.target.value }))} options={[{ value: 'student', label: '学员' }, { value: 'teacher', label: '老师' }]} /></Field>
          <Field label={modal?.mode === 'add' ? '初始密码' : '重置密码'} hint={modal?.mode === 'add' ? '请设置初始密码；正式环境至少 10 位且不能使用演示口令' : '留空表示不修改密码'}>
            <Input type="text" value={form.password || ''} onChange={(e) => setForm((s) => ({ ...s, password: e.target.value }))} placeholder={modal?.mode === 'add' ? '请输入初始密码' : '不修改请留空'} /></Field>
          <PackageAccountFields form={form} setForm={setForm} packages={pkgList}/>
          <AccountExpiryField className="span2" draft={form.expiry} onChange={expiry=>setForm(f=>({...f,expiry}))}/>
          {modal?.mode === 'edit' ? <Field label="账号状态"><Select value={form.status || 'active'} onChange={(e) => setForm((s) => ({ ...s, status: e.target.value }))} options={[{ value: 'active', label: '正常' }, { value: 'disabled', label: '停用' }]} /></Field> : null}
        </div>
        {modal?.mode === 'edit'?<div className="notice info mt12"><Info size={15}/><span>正常购买请使用列表「开通 / 续期」。{PACKAGE_RENEW_HINT} 到期不改变登录状态。</span></div>:null}
      </Modal>

      <Modal open={!!act} title={`开通 / 续期 · ${act?.row?.name || ''}`} onClose={() => setAct(null)} width={520}
        footer={<><Button variant="outline" onClick={() => setAct(null)}>取消</Button><Button loading={saving} onClick={submitAct} icon={Crown}>确认开通</Button></>}>
        {actErr ? <div className="login-err">{actErr}</div> : null}
        {act?.row ? (
          <div className="form-grid">
            <Field label="账号" className="span2"><div className="row"><Avatar name={act.row.name} tone="c3" /><div><b>{act.row.name}</b><div className="small muted">{ROLE_LABEL[act.row.role]} · {act.row.phone}</div></div></div></Field>
            <Field label="积分套餐" required className="span2">
              <Select value={actForm.package_id} placeholder="请选择套餐" options={pkgList.filter(activePackage).map((p) => ({ value: String(p.id), label: `${p.name} · ${fmtNum(p.monthly_points)} 积分 / 月 · ${fmtMoney(p.monthly_price)} / 月` }))}
                onChange={(e) => { const p = pkgList.find((x) => String(x.id) === e.target.value); setActForm((s) => ({ ...s, package_id: e.target.value, amount: p ? String(Number(p.monthly_price) * Number(s.months || 1)) : s.amount })); }} />
            </Field>
            <Field label="订单类型"><Select aria-label="订单类型" value={actForm.kind||'package'} options={[{value:'package',label:'套餐开通 / 续期'},{value:'booster',label:'加油包（仅共享积分）'}]} onChange={e=>setActForm(s=>({...s,kind:e.target.value}))}/></Field>
            <Field label="开通月数 / 积分倍数" required hint="1–36 整数；套餐续期按月，加油包只作积分倍数">
              <Input type="number" min={1} max={36} value={actForm.months} onChange={(e) => setActMonths(e.target.value)} />
            </Field>
            <Field label="订单金额（元）" hint="可按实际情况调整"><Input type="number" min={0} step="0.01" value={actForm.amount} onChange={(e) => setActForm((s) => ({ ...s, amount: e.target.value }))} /></Field>
            <Field label="备注" className="span2"><Input value={actForm.note} onChange={(e) => setActForm((s) => ({ ...s, note: e.target.value }))} placeholder="如：暑期班续费" /></Field>
          </div>
        ) : null}
        {actPkg ? (
          <div className="notice purple mt12"><Sparkles size={15}/><div className="stack" style={{gap:5}}><span>{PACKAGE_GRANT_HINT}</span><span>{actForm.kind==='booster'?PACKAGE_BOOSTER_HINT:PACKAGE_RENEW_HINT}</span><RenewalPreview account={act?.row} months={actForm.months} kind={actForm.kind}/></div></div>
        ) : null}
      </Modal>
    </>
  );
}

/* ============================================================
   班级管理
============================================================ */
export function OrgClasses() {
  const nav = useNavigate(); const toast = useToast(); const confirm = useConfirm();
  const [tab, setTab] = useState('active');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false); const [form, setForm] = useState({}); const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const classes = useAsync(() => api(`/org/classes?status=${tab}`), [tab]);
  const teachers = useAsync(() => api('/org/accounts?role=teacher&page_size=200'), []);
  const packages = useAsync(() => api('/org/billing-packages'), []);
  const rows = (classes.data || []).filter((c) => !q.trim() || c.name.includes(q.trim()) || String(c.teacher_name || '').includes(q.trim()));
  const openCreate = () => { setErr(''); setForm({ name: '', teacher_id: '', mode: 'live', package_id: '', note: '' }); setOpen(true); };
  const create = async () => {
    setErr('');
    if (!form.name.trim()) { setErr('请填写班级名称'); return; }
    setSaving(true);
    try {
      const res = await api('/org/classes', { method: 'POST', body: { name: form.name.trim(), teacher_id: form.teacher_id ? Number(form.teacher_id) : undefined, mode: form.mode, package_id: form.package_id ? Number(form.package_id) : null, note: form.note, schedule: [], schedule_mode: 'custom' } });
      toast.success('班级已创建，去添加学员和课表吧'); setOpen(false); nav(`/org/classes/${(res.data)?.id}`);
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const toggleArchive = async (c, e) => {
    e?.stopPropagation();
    if (c.status === 'active') {
      const ok = await confirm({ title: '归档班级', okText: '归档班级', message: `归档「${c.name}」后，该班级将不能开课，也不会出现在默认列表中，可随时恢复。` });
      if (!ok) return;
      try { await api(`/org/classes/${c.id}/archive`, { method: 'POST' }); toast.success('班级已归档'); await classes.reload(); } catch (ex) { toast.error(ex); }
    } else {
      try { await api(`/org/classes/${c.id}/restore`, { method: 'POST' }); toast.success('班级已恢复为进行中'); await classes.reload(); } catch (ex) { toast.error(ex); }
    }
  };
  const remove = async (c, e) => {
    e?.stopPropagation();
    const ok = await confirm({ title: '删除班级', danger: true, okText: '确认删除', message: `确定删除「${c.name}」吗？班级的成员关系会被一并移除，该操作不可恢复。` });
    if (!ok) return;
    try { await api(`/org/classes/${c.id}`, { method: 'DELETE' }); toast.success('班级已删除'); await classes.reload(); } catch (ex) { toast.error(ex); }
  };
  return (
    <>
      <PageHeader title="班级管理" icon={Users} sub="一个班级对应一位班主任和一份课表。进入班级后可以添加学员、安排课表、随机点名，并查看学员的套餐状态。"
        actions={<Button icon={Plus} onClick={openCreate}>新建班级</Button>} />
      <div className="card pad-0">
        <div style={{ padding: '14px 16px 0' }} className="row wrap between">
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'active', label: '进行中' }, { key: 'archived', label: '已归档' }, { key: 'all', label: '全部' }]} />
          <div className="row wrap"><SearchBox value={q} onChange={setQ} placeholder="搜索班级或班主任…" /><button type="button" className="icon-btn" title="刷新" onClick={() => classes.reload().catch(() => {})}><RefreshCw size={15} /></button></div>
        </div>
        <DataTable
          loading={classes.loading} rows={rows} onRowClick={(c) => nav(`/org/classes/${c.id}`)}
          emptyText={tab === 'archived' ? '没有已归档的班级' : '还没有班级'}
          emptyDesc="新建班级后，就可以把学员加进来、排课并开始上课。"
          emptyAction={<Button icon={Plus} onClick={openCreate}>新建班级</Button>}
          columns={[
            { key: 'name', title: '班级', render: (c) => <div className="row"><div className="stat-ico purple" style={{ width: 36, height: 36, borderRadius: 11 }}><Users size={17} /></div><div><b>{c.name}</b><div className="small muted">{c.note || `创建于 ${fmtDate(c.created_at)}`}</div></div></div> },
            { key: 'teacher', title: '班主任', render: (c) => <div className="row"><Avatar name={c.teacher_name || '师'} size="sm" tone="c2" />{c.teacher_name || '—'}</div> },
            { key: 'mode', title: '上课方式', render: (c) => <Badge tone={c.mode === 'live' ? 'purple' : 'blue'}>{MODE_LABEL[c.mode] || c.mode}</Badge> },
            { key: 'students', title: '学员', render: (c) => <span><b>{c.student_count}</b> 人</span> },
            { key: 'package', title: '关联套餐', render: (c) => <span className="small">{c.package_name || <span className="muted">未关联</span>}</span> },
            { key: 'schedule', title: '每周课表', render: (c) => { const s = parseJsonField(c.schedule_json, []); return s.length ? <div className="row wrap" style={{ gap: 4 }}>{s.slice(0, 3).map((x, i) => <span key={i} className="tag-chip">{WEEKDAYS[x.weekday] || x.day || '—'} {x.time || ''}{x.title ? ` · ${x.title}` : ''}</span>)}{s.length > 3 ? <span className="small muted">+{s.length - 3}</span> : null}</div> : <span className="muted small">暂未排课</span>; } },
            { key: 'status', title: '状态', render: (c) => <Badge tone={c.status === 'active' ? 'green' : 'gray'} dot>{c.status === 'active' ? '进行中' : '已归档'}</Badge> },
            { key: 'ops', title: '操作', render: (c) => <div className="actions"><Button variant="soft" size="sm" onClick={() => nav(`/org/classes/${c.id}`)}>进入班级</Button><Button variant="ghost" size="sm" icon={c.status === 'active' ? Archive : RotateCcw} onClick={(e) => toggleArchive(c, e)}>{c.status === 'active' ? '归档' : '恢复'}</Button><Button variant="ghost-danger" size="sm" icon={Trash2} onClick={(e) => remove(c, e)}>删除</Button></div> },
          ]}
        />
      </div>
      <Modal open={open} title="新建班级" onClose={() => setOpen(false)} width={560}
        footer={<><Button variant="outline" onClick={() => setOpen(false)}>取消</Button><Button loading={saving} onClick={create}>创建并进入班级</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="form-grid">
          <Field label="班级名称" required className="span2"><Input value={form.name || ''} onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))} placeholder="如：创客启蒙 C 班" autoFocus /></Field>
          <Field label="班主任" hint="不选则默认由你（管理员）担任">
            <Select value={form.teacher_id || ''} placeholder="由我担任班主任" options={(teachers.data || []).map((t) => ({ value: String(t.id), label: `${t.name}（${t.phone}）` }))} onChange={(e) => setForm((s) => ({ ...s, teacher_id: e.target.value }))} />
          </Field>
          <Field label="上课方式"><Select value={form.mode || 'live'} onChange={(e) => setForm((s) => ({ ...s, mode: e.target.value }))} options={[{ value: 'live', label: '直播课' }, { value: 'online', label: '在线课' }]} /></Field>
          <Field label="关联积分套餐" hint="班级档案标签，不等同于学员已购买套餐">
            <Select value={form.package_id ?? ''} placeholder="不关联" options={(packages.data || []).map((p) => ({ value: String(p.id), label: `${p.name} · ${p.monthly_points} 积分/月` }))} onChange={(e) => setForm((s) => ({ ...s, package_id: e.target.value }))} />
          </Field>
          <Field label="班级备注"><Input value={form.note || ''} onChange={(e) => setForm((s) => ({ ...s, note: e.target.value }))} placeholder="如：每周三晚直播，面向零基础" /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ============================================================
   班级详情
============================================================ */
export function OrgClassDetail() {
  const { id } = useParams(); const nav = useNavigate(); const toast = useToast(); const confirm = useConfirm();
  const cls = useAsync(() => api(`/org/classes/${id}`), [id]);
  const teachers = useAsync(() => api('/org/accounts?role=teacher&page_size=200'), []);
  const packages = useAsync(() => api('/org/billing-packages'), []);
  const students = useAsync(() => api('/org/accounts?role=student&page_size=400'), []);
  const [editOpen, setEditOpen] = useState(false); const [form, setForm] = useState({}); const [sched, setSched] = useState([]); const [err, setErr] = useState(''); const [saving, setSaving] = useState(false);
  const [addOpen, setAddOpen] = useState(false); const [picked, setPicked] = useState([]); const [phone, setPhone] = useState(''); const [pickOpen, setPickOpen] = useState(false); const [pickedStudent, setPickedStudent] = useState(null); const [pickLoading, setPickLoading] = useState(false);
  const c = cls.data;
  if (cls.loading && !c) return <Loading text="正在加载班级…" />;
  if (!c) return <EmptyState icon={AlertTriangle} title="班级不存在" desc={cls.error?.message || '该班级可能已被删除'} action={<Button onClick={() => nav('/org/classes')}>返回班级列表</Button>} />;
  const members = c.members || [];
  const memberIds = new Set(members.map((m) => Number(m.id)));
  const candidates = (students.data || []).filter((s) => !memberIds.has(Number(s.id)));
  const pkgName = (pid) => (packages.data || []).find((p) => Number(p.id) === Number(pid))?.name || '—';
  const openEdit = () => {
    setErr('');
    setForm({ name: c.name, teacher_id: c.teacher_id ? String(c.teacher_id) : '', mode: c.mode || 'live', package_id: c.package_id ? String(c.package_id) : '', note: c.note || '', status: c.status });
    setSched(parseJsonField(c.schedule_json, []).map((x) => ({ weekday: x.weekday ?? 0, time: x.time || '18:30', title: x.title || '' })));
    setEditOpen(true);
  };
  const saveEdit = async () => {
    if (!form.name.trim()) { setErr('班级名称不能为空'); return; }
    setSaving(true); setErr('');
    try {
      await api(`/org/classes/${id}`, { method: 'PUT', body: { name: form.name.trim(), teacher_id: form.teacher_id ? Number(form.teacher_id) : undefined, mode: form.mode, package_id: form.package_id ? Number(form.package_id) : null, note: form.note, schedule: sched.filter((s) => s.time).map((s) => ({ weekday: Number(s.weekday) || 0, time: s.time, title: s.title || '' })) } });
      toast.success('班级信息已保存'); setEditOpen(false); await cls.reload();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const addMembers = async () => {
    if (!picked.length && !phone.trim()) { toast.info('请选择学员或输入手机号'); return; }
    try {
      const r = await api(`/org/classes/${id}/members`, { method: 'POST', body: { user_ids: picked.map(Number), phone: phone.trim() || undefined } });
      toast.success(`已添加 ${r.added} 名学员`); setAddOpen(false); setPicked([]); setPhone(''); await cls.reload();
    } catch (e) { toast.error(e); }
  };
  const removeMember = async (m) => {
    const ok = await confirm({ title: '移出班级', danger: true, okText: '移出', message: `确定把「${m.name}」移出「${c.name}」吗？学员账号本身不会被删除。` });
    if (!ok) return;
    try { await api(`/org/classes/${id}/members/${m.id}`, { method: 'DELETE' }); toast.success('已移出班级'); await cls.reload(); } catch (e) { toast.error(e); }
  };
  const randomPick = async () => {
    setPickOpen(true); setPickLoading(true); setPickedStudent(null);
    try { const r = await api(`/org/classes/${id}/random-pick`); setPickedStudent(r.data); } catch (e) { toast.error(e); setPickOpen(false); }
    finally { setPickLoading(false); }
  };
  const archive = async () => {
    if (c.status === 'active') {
      const ok = await confirm({ title: '归档班级', okText: '归档', message: '归档后班级不能开课，可在「已归档」中恢复。' });
      if (!ok) return;
      try { await api(`/org/classes/${id}/archive`, { method: 'POST' }); toast.success('已归档'); await cls.reload(); } catch (e) { toast.error(e); }
    } else { try { await api(`/org/classes/${id}/restore`, { method: 'POST' }); toast.success('已恢复'); await cls.reload(); } catch (e) { toast.error(e); } }
  };
  const removeClass = async () => {
    const ok = await confirm({ title: '删除班级', danger: true, okText: '删除班级', message: `删除「${c.name}」后将无法恢复，确定继续吗？` });
    if (!ok) return;
    try { await api(`/org/classes/${id}`, { method: 'DELETE' }); toast.success('班级已删除'); nav('/org/classes'); } catch (e) { toast.error(e); }
  };
  return (
    <>
      <div className="row mb12"><Button variant="ghost" size="sm" icon={ChevronLeft} onClick={() => nav('/org/classes')}>返回班级列表</Button></div>
      <PageHeader title={c.name} icon={Users} sub={`${c.teacher_name || '—'} 担任班主任 · ${MODE_LABEL[c.mode] || c.mode} · 创建于 ${fmtDate(c.created_at)}`}
        actions={<>
          <Button variant="outline" icon={Pencil} onClick={openEdit}>编辑班级与课表</Button>
          <Button variant="outline" icon={Shuffle} onClick={randomPick}>随机点名</Button>
          <Button variant="outline" icon={c.status === 'active' ? Archive : RotateCcw} onClick={archive}>{c.status === 'active' ? '归档' : '恢复'}</Button>
          <Button variant="ghost-danger" icon={Trash2} onClick={removeClass}>删除</Button>
        </>} />
      <div className="grid g4 mb16">
        <StatCard label="班级状态" value={c.status === 'active' ? '进行中' : '已归档'} icon={Circle} tone={c.status === 'active' ? 'green' : 'purple'} hint={c.archived_at ? `归档于 ${fmtDate(c.archived_at)}` : '可以正常开课'} />
        <StatCard label="班级学员" value={`${members.length} 人`} icon={Users} tone="blue" hint="可随时添加或移出" />
        <StatCard label="班主任" value={c.teacher_name || '—'} icon={GraduationCap} tone="orange" hint="由机构管理员分配" />
        <StatCard label="关联积分套餐" value={c.package_name || '未关联'} icon={PackageOpen} tone="purple" hint="班级管理标签，不自动赋予个人付费权益" />
      </div>
      <div className="split-2 mb16">
        <div className="card">
          <div className="card-head"><h3><CalendarDays size={16} color="var(--primary)" />每周课表</h3><span className="more" onClick={openEdit}><Pencil size={12} />调整课表</span></div>
          {sched.length || parseJsonField(c.schedule_json, []).length ? (
            <div className="schedule-grid">
              {parseJsonField(c.schedule_json, []).sort((a, b) => (a.weekday || 0) - (b.weekday || 0)).map((s, i) => (
                <div key={i} className="sched-chip"><CalendarDays size={14} color="var(--primary)" /><b>{WEEKDAYS[s.weekday] || '—'}</b><span>{s.time}</span>{s.title ? <span className="muted">· {s.title}</span> : null}</div>
              ))}
            </div>
          ) : <EmptyState icon={CalendarDays} title="暂未安排课表" desc="点击「编辑班级与课表」添加每周上课时间。" />}
          <div className="divider" />
          <div className="small muted">班级备注：{c.note || '—'}</div>
        </div>
        <div className="card">
          <div className="card-head"><h3><Info size={16} color="var(--blue)" />上课提示</h3></div>
          <div className="stack small" style={{ gap: 8, color: 'var(--ink-2)' }}>
            <div>· 老师在桌面端选择本班并选课时即可发起课堂，学员用课堂码加入。</div>
            <div>· 课堂中每位学员的 AI 对话次数上限由开课老师设置，用完后可在桌面端请老师调整。</div>
            <div>· 学员发布的作品会出现在「作品社区」，机构管理员可在「作品数据」查看统计。</div>
          </div>
        </div>
      </div>
      <div className="card pad-0">
        <div className="row between" style={{ padding: '14px 16px' }}>
          <div><h3 style={{ fontSize: 15 }}>班级学员 <span className="muted" style={{ fontWeight: 400 }}>· {members.length} 人</span></h3><div className="small muted" style={{ marginTop: 2 }}>添加学员后，他们会出现在桌面端的本班名单中</div></div>
          <Button icon={UserPlus} onClick={() => { setPicked([]); setPhone(''); setAddOpen(true); }}>添加学员</Button>
        </div>
        <DataTable rowKey="id" rows={members} emptyText="班级里还没有学员" emptyDesc="点击「添加学员」从本机构学员中选择，或输入手机号快速添加。" emptyAction={<Button icon={UserPlus} onClick={() => setAddOpen(true)}>添加学员</Button>}
          columns={[
            { key: 'name', title: '学员', render: (m) => <div className="row"><Avatar name={m.name} size="sm" tone={`c${(Number(m.id) % 5) + 1}`} /><div><b>{m.name}</b><div className="small muted mono">{m.phone}</div></div></div> },
            { key: 'package', title: '积分套餐', render: (m) => m.package_id ? <span>{pkgName(m.package_id)}</span> : <span className="muted small">未开通</span> },
            {key:'package_expire_at',title:'套餐到期日',render:m=><PackageDateBadge account={m} pkg={(packages.data||[]).find(p=>Number(p.id)===Number(m.package_id))}/>},
            { key: 'joined_at', title: '加入时间', render: (m) => <span className="small muted">{fmtTime(m.joined_at)}</span> },
            { key: 'ops', title: '操作', render: (m) => <Button variant="ghost-danger" size="sm" icon={UserMinus} onClick={() => removeMember(m)}>移出班级</Button> },
          ]} />
      </div>

      <Modal open={editOpen} title="编辑班级与课表" onClose={() => setEditOpen(false)} width={680}
        footer={<><Button variant="outline" onClick={() => setEditOpen(false)}>取消</Button><Button loading={saving} onClick={saveEdit}>保存修改</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="form-grid">
          <Field label="班级名称" required className="span2"><Input value={form.name || ''} onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))} /></Field>
          <Field label="班主任"><Select value={form.teacher_id || ''} options={(teachers.data || []).map((t) => ({ value: String(t.id), label: `${t.name}（${t.phone}）` }))} placeholder="未指定" onChange={(e) => setForm((s) => ({ ...s, teacher_id: e.target.value }))} /></Field>
          <Field label="上课方式"><Select value={form.mode || 'live'} options={[{ value: 'live', label: '直播课' }, { value: 'online', label: '在线课' }]} onChange={(e) => setForm((s) => ({ ...s, mode: e.target.value }))} /></Field>
          <Field label="关联积分套餐"><Select value={form.package_id ?? ''} placeholder="不关联" options={(packages.data || []).map((p) => ({ value: String(p.id), label: p.name }))} onChange={(e) => setForm((s) => ({ ...s, package_id: e.target.value }))} /></Field>
          <Field label="班级备注"><Input value={form.note || ''} onChange={(e) => setForm((s) => ({ ...s, note: e.target.value }))} /></Field>
          <div className="span2">
            <div className="row between mb8"><span className="field-label">每周课表</span><Button variant="soft" size="sm" icon={Plus} onClick={() => setSched((s) => [...s, { weekday: 2, time: '18:30', title: '' }])}>添加一节</Button></div>
            {sched.length === 0 ? <div className="small muted" style={{ padding: '10px 0' }}>还没有排课，点击右上角添加。</div> : (
              <div className="stack" style={{ gap: 8 }}>
                {sched.map((s, i) => (
                  <div key={i} className="row" style={{ gap: 8 }}>
                    <Select value={String(s.weekday)} options={WEEKDAYS.map((w, wi) => ({ value: String(wi), label: w }))} onChange={(e) => setSched((arr) => arr.map((x, xi) => xi === i ? { ...x, weekday: Number(e.target.value) } : x))} style={{ width: 100 }} />
                    <Input type="time" value={s.time} onChange={(e) => setSched((arr) => arr.map((x, xi) => xi === i ? { ...x, time: e.target.value } : x))} style={{ width: 120 }} />
                    <Input value={s.title || ''} placeholder="课节标题（可选，如：点亮第一盏灯）" onChange={(e) => setSched((arr) => arr.map((x, xi) => xi === i ? { ...x, title: e.target.value } : x))} />
                    <button type="button" className="icon-btn" onClick={() => setSched((arr) => arr.filter((_, xi) => xi !== i))} title="移除"><X size={16} /></button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Modal>

      <Modal open={addOpen} title="添加学员" onClose={() => setAddOpen(false)} width={520}
        footer={<><Button variant="outline" onClick={() => setAddOpen(false)}>取消</Button><Button icon={UserPlus} onClick={addMembers}>加入班级</Button></>}>
        <Field label="从本机构学员中选择" hint="可多选，已在班级里的学员不会重复出现">
          {candidates.length === 0 ? <div className="small muted" style={{ padding: 10 }}>没有可添加的学员了（若刚新增了学员，请刷新页面）。</div> : (
            <div className="check-group" style={{ maxHeight: 220 }}>
              {candidates.map((s) => (
                <label key={s.id} className="check-item">
                  <input type="checkbox" checked={picked.includes(s.id)} onChange={() => setPicked((arr) => arr.includes(s.id) ? arr.filter((x) => x !== s.id) : [...arr, s.id])} />
                  <Avatar name={s.name} size="sm" tone={`c${(Number(s.id) % 5) + 1}`} /><span>{s.name}</span><span className="small muted mono">{s.phone}</span>
                  {s.package_id ? <Badge tone="purple" style={{ marginLeft: 'auto' }}>{pkgName(s.package_id)}</Badge> : <Badge style={{ marginLeft: 'auto' }}>未开通</Badge>}
                </label>
              ))}
            </div>
          )}
        </Field>
        <Field label="或输入学员手机号快速添加" hint="按手机号精确匹配本机构在职学员账号" className="mt12">
          <Input value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 11))} placeholder="11 位手机号" />
        </Field>
      </Modal>

      <Modal open={pickOpen} title="随机点名" onClose={() => setPickOpen(false)} width={400}>
        <div style={{ textAlign: 'center', padding: '14px 6px 18px' }}>
          {pickLoading ? <Loading text="正在从名单里抽一位幸运学员…" /> : pickedStudent ? (
            <>
              <div style={{ display: 'inline-flex', width: 76, height: 76, borderRadius: '50%', background: 'linear-gradient(135deg,#8b7bff,#5a4bd8)', color: '#fff', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 32, boxShadow: '0 10px 24px rgba(108,92,231,.35)' }}>{String(pickedStudent.name).slice(0, 1)}</div>
              <div className="muted small" style={{ marginTop: 14 }}>今天的幸运学员是</div>
              <h2 style={{ fontSize: 24, margin: '4px 0 8px' }}>{pickedStudent.name}</h2>
              <div className="row" style={{ justifyContent: 'center' }}><Badge tone="purple"><Star size={12} /> 请上台分享你的创意</Badge></div>
            </>
          ) : <div className="muted">{cls.error?.message?.includes('暂无学员') ? '班级暂无学员，先添加几位学员吧。' : '还没有抽到学员'}</div>}
          <div className="row mt16" style={{ justifyContent: 'center' }}>
            <Button variant="outline" onClick={() => setPickOpen(false)}>关闭</Button>
            <Button icon={Shuffle} onClick={randomPick}>再抽一次</Button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/* ============================================================
   积分套餐
============================================================ */
export function OrgBillingPackages() {
  const options=useAsync(async()=>({data:normalizePackageModelOptions((await api('/org/billing-packages/model-options')).data)}),[]);
  const catalog=options.data||[],catalogError=options.error||options.loading;
  return (
    <CrudPage
      title="积分套餐" icon={PackageOpen} itemLabel="积分套餐" endpoint="/org/billing-packages"
      sub={`为老师与学员开通或续期的套餐。积分按订单一次发入机构共享余额；模型权限独立于特色说明。${PACKAGE_DATE_HINT}`}
      fields={[
        { key: 'name', label: '套餐名称', required: true, placeholder: '如：成长套餐' },
        { key: 'monthly_price', label: '月价（元）', type: 'number', placeholder: '如：199' },
        { key: 'monthly_points', label: '月积分', type: 'number', placeholder: '如：5000', required: true },
        { key: 'sort', label: '排序（越小越靠前）', type: 'number', placeholder: '0' },
        { key: 'active', label: '是否上架', type: 'switch', onLabel: '启用', offLabel: '停用' },
        {key:'modelPolicy',label:'允许的付费模型（逻辑模型ID）',span:2,renderInput:(value,set)=><PackageModelPolicy value={value} onChange={set} catalog={catalog} catalogError={catalogError}/>},
        { key: 'features_json', label: '特色说明（仅展示，不作为权限）', type: 'textarea', rows: 4, placeholder: '每行一条产品特色', span: 2 },
      ]}
      defaultValues={{ active: true, sort: 0, monthly_price: 0,modelPolicy:initialModelPolicy(null) }}
      searchKeys={['name']}
      fromItem={(r)=>({...r,modelPolicy:initialModelPolicy(r),features_json:parseJsonField(r.features_json,[]).join('\n')})}
      toPayload={(form, editing) => ({
        name: String(form.name || '').trim(), monthly_price: Number(form.monthly_price || 0), monthly_points: Number(form.monthly_points || 0), sort: Number(form.sort || 0),
        active: form.active ? 1 : 0, features_json: JSON.stringify(String(form.features_json || '').split('\n').map((x) => x.trim()).filter(Boolean)),...modelPolicyPayload(form.modelPolicy,editing,catalog),
      })}
      columns={[
        { key: 'name', title: '套餐', render: (r) => <div><b>{r.name}</b><div className="small muted">编号 #{r.id}</div></div> },
        { key: 'monthly_points', title: '月积分', render: (r) => <b className="mono">{fmtNum(r.monthly_points)}</b> },
        { key: 'monthly_price', title: '月价', render: (r) => <b>{fmtMoney(r.monthly_price)}</b> },
        {key:'allowed_models',title:'模型权限',render:r=><PackageModelPolicyBadge row={r}/>},
        { key: 'features', title: '特色说明', render: (r) => { const f = parseJsonField(r.features_json, []); return <div className="row wrap" style={{ gap: 4 }}>{f.slice(0, 3).map((x, i) => <span key={i} className="tag-chip">{x}</span>)}{f.length === 0 ? <span className="muted small">—</span> : null}</div>; } },
        { key: 'active', title: '状态', render: (r) => <Badge tone={r.active ? 'green' : 'gray'} dot>{r.active ? '已上架' : '已停用'}</Badge> },
      ]}
    />
  );
}

/* ============================================================
   学员开通
============================================================ */
export function OrgStudentOrders() {
  const toast = useToast(); const confirm = useConfirm();
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false); const [form, setForm] = useState({}); const [err, setErr] = useState(''); const [saving, setSaving] = useState(false); const [policyBusy, setPolicyBusy] = useState(false);
  const attempt=useRef(null),orderLock=useRef(false);
  const orders = useAsync(() => api('/org/student-orders'), []);
  const packages = useAsync(() => api('/org/billing-packages'), []);
  const students = useAsync(() => api('/org/accounts?role=student&page_size=400'), []);
  const classes = useAsync(() => api('/org/classes?status=active'), []);
  const all = orders.data || []; const policy = orders.raw?.policy || { unified_activation: 0 };
  const unified = Number(policy.unified_activation) === 1;
  const pkgList = packages.data || [];
  const rows = all.filter((o) => (tab === 'all' || o.status === tab) && (!q.trim() || `${o.student_name || ''}${o.package_name || ''}${o.note || ''}#${o.id}`.toLowerCase().includes(q.trim().toLowerCase())));
  const stat = useMemo(() => ({ all: all.length, draft: all.filter((o) => o.status === 'draft').length, activated: all.filter((o) => o.status === 'activated').length, void: all.filter((o) => o.status === 'void').length, amount: all.filter((o) => o.status === 'activated').reduce((s, o) => s + Number(o.amount || 0), 0) }), [all]);
  const openCreate = () => {
    setErr(''); const first = pkgList.find(activePackage);
    setForm({ student_id: '', package_id: first ? String(first.id) : '', months: 1, kind: 'package', amount: first ? String(first.monthly_price) : '0', class_id: '', note: '' });
    setOpen(true);
  };
  const fPkg = pkgList.find((p) => activePackage(p)&&String(p.id) === String(form.package_id));
  const fStudent=(students.data||[]).find(s=>String(s.id)===String(form.student_id));
  const syncAmount = (next) => { const p = next.pkg || fPkg; const n = Number(next.months ?? form.months) || 1; setForm((s) => ({ ...s, ...next, amount: p ? String(Number(p.monthly_price) * n) : s.amount })); };
  const create = async () => {
    setErr('');
    if(orderLock.current||saving)return;
    if(!fStudent){setErr('请选择学员');return;}
    if(!fPkg){setErr('请选择已上架积分套餐');return;}
    let body,next;try{body={student_id:Number(form.student_id),package_id:Number(form.package_id),...validateOrderForm(form.months,form.amount),kind:form.kind,note:form.note,scope:form.kind!=='booster'&&form.class_id?{class_id:Number(form.class_id)}:{}};next=stableOrderAttempt(attempt.current,body);}catch(e){setErr(e.message);return;}
    orderLock.current=true;
    if(attempt.current&&attempt.current.fingerprint!==next.fingerprint){const ok=await confirm({title:'核对上一笔订单',okText:'确认新订单',message:'上一笔订单结果尚未核对，请先刷新订单列表；如确定需要不同内容的新订单，再确认提交。'});if(!ok){orderLock.current=false;return;}}
    attempt.current=next;setSaving(true);
    try{
      const r=await api('/org/student-orders',{method:'POST',body:{...body,request_id:next.request_id}});attempt.current=null;
      const points=r.data?.granted_points;
      toast.success(r.unified_activation?(Number.isSafeInteger(points)?`订单已生效，共享积分增加 ${fmtNum(points)}${r.idempotent?'（原订单回执）':''}`:'订单已生效，请查看实际回执。'):'开通订单已创建，可稍后点击「立即开通」');
      setOpen(false);await orders.reload().catch(()=>{});students.reload().catch(()=>{});
    }catch(e){setErr(e.message);}finally{setSaving(false);orderLock.current=false;}
  };
  const activate = async (o) => {
    if(orderLock.current)return;orderLock.current=true;
    try{
      const ok=await confirm({title:'立即开通',okText:'确认开通',message:`确认为「${o.student_name}」处理「${o.package_name}」订单（${o.months} 月 / 倍数）吗？\n${o.kind==='booster'?PACKAGE_BOOSTER_HINT:PACKAGE_RENEW_HINT}\n${PACKAGE_GRANT_HINT} 实际以服务端回执为准。`});
      if(!ok)return;
      const r=await api(`/org/student-orders/${o.id}/activate`,{method:'POST'}),points=r.data?.order?.granted_points??r.data?.granted_points;toast.success(Number.isSafeInteger(points)?`订单已生效，共享积分增加 ${fmtNum(points)}${r.data.idempotent?'（原订单回执）':''}`:'订单已生效，请查看实际回执。');await orders.reload();students.reload().catch(()=>{});
    }catch(e){toast.error(e);}finally{orderLock.current=false;}
  };
  const cancel = async (o) => {
    const ok = await confirm({ title: '作废订单', danger: true, okText: '作废', message: `作废订单 #${o.id} 后将不能再激活，确定继续吗？` });
    if (!ok) return;
    try { await api(`/org/student-orders/${o.id}/cancel`, { method: 'POST' }); toast.success('订单已作废'); await orders.reload(); } catch (e) { toast.error(e); }
  };
  const remove = async (o) => {
    const ok = await confirm({ title: '删除订单', danger: true, okText: '删除', message: `确定删除订单 #${o.id} 吗？` });
    if (!ok) return;
    try { await api(`/org/student-orders/${o.id}`, { method: 'DELETE' }); toast.success('已删除'); await orders.reload(); } catch (e) { toast.error(e); }
  };
  const toggleUnified = async () => {
    setPolicyBusy(true);
    try { await api('/org/account-policies/activation', { method: 'PUT', body: { unified_activation: unified ? 0 : 1 } }); toast.success(unified ? '已关闭统一开通：新订单需要逐个激活' : '已开启统一开通：新订单创建后立即生效'); await orders.reload(); }
    catch (e) { toast.error(e); } finally { setPolicyBusy(false); }
  };
  const exportCsv = () => downloadFile('/org/student-orders/export.csv', '学员开通订单.csv').catch((e) => toast.error(e));
  return (
    <>
      <PageHeader title="学员开通" icon={ClipboardCheck} sub={`为学员开通或续期积分套餐。草稿可逐单激活，统一开通则创建即生效。${PACKAGE_BOOSTER_HINT}`}
        actions={<><Button variant="outline" icon={Download} onClick={exportCsv}>导出 CSV</Button><Button icon={Plus} onClick={openCreate}>新建开通订单</Button></>} />
      <div className="grid g4 mb16">
        <StatCard label="累计开通" value={fmtNum(stat.activated)} icon={CheckCircle2} tone="green" hint="状态为已开通的订单" />
        <StatCard label="待激活草稿" value={fmtNum(stat.draft)} icon={Clock} tone="amber" hint="创建后尚未开通" />
        <StatCard label="已作废" value={fmtNum(stat.void)} icon={AlertTriangle} tone="pink" hint="不再使用的订单" />
        <StatCard label="已开通订单金额" value={fmtMoney(stat.amount)} icon={Receipt} tone="purple" hint="仅作财务记录，不从余额扣款" />
      </div>
      <div className="card mb16">
        <div className="row between wrap">
          <div>
            <div className="row"><b>统一开通（自动生效）</b><Switch checked={unified} disabled={policyBusy} onChange={toggleUnified} /></div>
            <div className="small muted mt8" style={{ maxWidth: 760 }}>{unified ? '当前已开启：新建学员开通订单会立即发放积分并生效；若订单里指定了班级，学员会自动加入该班级。' : '当前已关闭：新建订单先成为草稿，由管理员在列表中逐单点击「立即开通」后才发放积分并生效。'}</div>
          </div>
          <Badge tone={unified ? 'green' : 'gray'} dot>{unified ? '统一开通已开启' : '逐单激活模式'}</Badge>
        </div>
      </div>
      <div className="card pad-0">
        <div style={{ padding: '14px 16px 0' }} className="row wrap between">
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'all', label: '全部', count: stat.all }, { key: 'draft', label: '草稿', count: stat.draft }, { key: 'activated', label: '已开通', count: stat.activated }, { key: 'void', label: '已作废', count: stat.void }]} />
          <div className="row wrap"><SearchBox value={q} onChange={setQ} placeholder="搜索学员或套餐…" /><button type="button" className="icon-btn" title="刷新" onClick={() => orders.reload().catch(() => {})}><RefreshCw size={15} /></button></div>
        </div>
        <DataTable loading={orders.loading} rows={rows} emptyText="还没有开通订单" emptyDesc="点击「新建开通订单」为学员开通积分套餐。"
          columns={[
            { key: 'id', title: '订单号', render: (o) => <span className="mono small">#{o.id}</span> },
            { key: 'student', title: '学员', render: (o) => <div><b>{o.student_name || '—'}</b></div> },
            { key: 'package', title: '套餐', render: (o) => <div><span>{o.package_name || '—'}</span><div className="small muted">{KIND_LABEL[o.kind] || o.kind}</div></div> },
            {key:'months',title:'月数 / 倍数',render:o=><span>{o.months}{o.kind==='booster'?' 倍':' 个月'}</span>},
            {key:'receipt',title:'实际发放与期限回执',render:o=><OrderReceiptCell order={o}/>},
            { key: 'amount', title: '金额', render: (o) => <span className="mono">{fmtMoney(o.amount)}</span> },
            { key: 'status', title: '状态', render: (o) => <StatusBadge status={o.status} /> },
            { key: 'created_at', title: '创建 / 开通', render: (o) => <div className="small muted">{fmtTime(o.created_at)}{o.activated_at ? <div>开通 {fmtTime(o.activated_at)}</div> : null}</div> },
            { key: 'note', title: '备注', render: (o) => <span className="small muted">{o.note || '—'}</span> },
            { key: 'ops', title: '操作', render: (o) => (
              <div className="actions">
                {['draft', 'paid'].includes(o.status) ? <Button variant="soft" size="sm" icon={CheckCircle2} onClick={() => activate(o)}>立即开通</Button> : null}
                {!['activated', 'void'].includes(o.status) ? <Button variant="ghost" size="sm" onClick={() => cancel(o)}>作废</Button> : null}
                {['draft', 'void'].includes(o.status) ? <Button variant="ghost-danger" size="sm" icon={Trash2} onClick={() => remove(o)}>删除</Button> : null}
                {o.status === 'activated' ? <span className="small muted">已完成</span> : null}
              </div>
            ) },
          ]} />
      </div>

      <Modal open={open} title="新建开通订单" onClose={() => setOpen(false)} width={560}
        footer={<><Button variant="outline" onClick={() => setOpen(false)}>取消</Button><Button loading={saving} onClick={create} icon={unified ? CheckCircle2 : Plus}>{unified ? '创建并立即生效' : '创建订单'}</Button></>}>
        {err ? <div className="login-err">{err}</div> : null}
        <div className="form-grid">
          <Field label="学员" required className="span2">
            <Select aria-label="学员" value={form.student_id || ''} placeholder="请选择学员" options={(students.data || []).map((s) => ({ value: String(s.id), label: `${s.name} · ${s.phone}${s.package_id ? `（当前已开通）` : ''}` }))} onChange={(e) => setForm((s) => ({ ...s, student_id: e.target.value }))} />
          </Field>
          <Field label="积分套餐" required className="span2">
            <Select value={form.package_id || ''} placeholder="请选择套餐" options={pkgList.filter(activePackage).map((p) => ({ value: String(p.id), label: `${p.name} · ${fmtNum(p.monthly_points)} 积分/月 · ${fmtMoney(p.monthly_price)}/月` }))} onChange={(e) => syncAmount({ pkg: pkgList.find((x) => String(x.id) === e.target.value), package_id: e.target.value, months: form.months })} />
          </Field>
          <Field label="月数 / 积分倍数" required hint="1–36 整数，套餐按月顺延；加油包仅积分倍数"><Input type="number" min={1} max={36} value={form.months} onChange={(e) => syncAmount({ months: e.target.value })} /></Field>
          <Field label="订单类型"><Select aria-label="订单类型" value={form.kind || 'package'} options={[{ value: 'package', label: '套餐开通' }, { value: 'booster', label: '加油包' }, { value: 'combo', label: '套餐 + 加油包' }]} onChange={e=>setForm(s=>({...s,kind:e.target.value,class_id:e.target.value==='booster'?'':s.class_id}))}/></Field>
          <Field label="订单金额（元）" hint="可手动调整"><Input type="number" min={0} step="0.01" value={form.amount} onChange={(e) => setForm((s) => ({ ...s, amount: e.target.value }))} /></Field>
          <Field label="并入班级（可选）" hint="仅开启统一开通时生效">
            <Select disabled={form.kind==='booster'} value={form.class_id || ''} placeholder="不并入班级" options={(classes.data || []).map((c) => ({ value: String(c.id), label: c.name }))} onChange={(e) => setForm((s) => ({ ...s, class_id: e.target.value }))} />
          </Field>
          <Field label="备注" className="span2"><Input value={form.note || ''} onChange={(e) => setForm((s) => ({ ...s, note: e.target.value }))} placeholder="如：2026 春季班报名" /></Field>
        </div>
        {fPkg?<div className={`notice ${unified?'ok':'info'} mt12`}><Info size={15}/><div className="stack" style={{gap:5}}><span>{unified?'统一开通已开启：保存后立即处理订单。':'保存后生成草稿，实际激活时重新核对期限和积分。'}</span><span>{PACKAGE_GRANT_HINT}</span><RenewalPreview account={fStudent} months={form.months} kind={form.kind}/></div></div>:null}
      </Modal>
    </>
  );
}

/* ============================================================
   积分充值
============================================================ */
export function OrgRecharge() {
  const toast=useToast(),confirm=useConfirm(),{user}=useAuth()||{};
  const owner=Number.isSafeInteger(Number(user?.id))&&Number(user.id)>0&&Number.isSafeInteger(Number(user?.org_id))&&Number(user.org_id)>0?`${Number(user.org_id)}:${Number(user.id)}`:null;
  const [attempt,setAttempt]=useState(()=>loadAttempt(owner)),[amount,setAmount]=useState(()=>loadAttempt(owner)?.amount||'199'),[method,setMethod]=useState(()=>loadAttempt(owner)?.pay_method||'wechat');
  const [busy,setBusy]=useState(''),[payOrder,setPayOrder]=useState(null),[problem,setProblem]=useState(''),[refundRefresh,setRefundRefresh]=useState(0);
  const active=useRef(true),ownerRef=useRef(owner),actionRef=useRef(false),attemptRef=useRef(attempt);ownerRef.current=owner;attemptRef.current=attempt;
  const home=useAsync(()=>api('/org/home'),[]),orders=useAsync(()=>api('/org/recharge-orders'),[]),paymentQ=useAsync(async()=>parsePaymentStatus(await api('/org/payment/status')),[]);
  const payment=!paymentQ.loading&&!paymentQ.error?paymentQ.data:null;
  const {orders:list,invalidCount}=listRechargeOrders(orders.data||[]);
  const bal=Number(home.data?.org?.balance_points),rate=payment?.points_per_yuan??null;
  let fen=null,preview=null;try{if(payment){fen=amountFen(amount,payment);preview=pointsEstimate(fen,payment);}}catch{}
  const modeMatch=Boolean(attempt&&payment&&(payment.mode==='disabled'||attempt.mode===payment.mode));
  const newAllowed=Boolean(!attempt&&owner&&payment?.available&&payment.methods.includes(method)&&(payment.mode==='wechat'||payment.mode==='dev'&&payment.simulation_allowed)&&fen!==null&&preview!==null&&preview>0);
  const retryAllowed=Boolean(attempt&&owner&&payment&&modeMatch);
  const createAllowed=!busy&&(newAllowed||retryAllowed);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  useEffect(()=>{const recovered=loadAttempt(owner);attemptRef.current=recovered;setAttempt(recovered);setAmount(recovered?.amount||'199');setMethod(recovered?.pay_method||'wechat');setPayOrder(null);setProblem('');},[owner]);
  useEffect(()=>{if(!attempt&&payment?.available&&!payment.methods.includes(method))setMethod(payment.methods[0]||'wechat');},[payment,attempt,method]);
  const context=()=>{const captured=owner;return()=>active.current&&ownerRef.current===captured;};
  const acquire=(kind)=>{if(actionRef.current)return false;actionRef.current=true;setBusy(kind);setProblem('');return true;};
  const release=()=>{actionRef.current=false;if(active.current)setBusy('');};
  function storePending(a){saveAttempt(owner,a);attemptRef.current=a;setAttempt(a);setAmount(a.amount);setMethod(a.pay_method);}
  function forgetPending(a){clearAttempt(owner,undefined,a.idempotency_key);if(attemptRef.current?.idempotency_key===a.idempotency_key){attemptRef.current=null;setAttempt(null);}}
  function verifiedOrder(raw,previous){const o=parseRechargeOrder(raw);if(owner&&(`${o.org_id}:${o.user_id}`!==owner)&&!previous)throw Error('服务器订单归属未确认。');if(previous&&(o.id!==previous.id||o.org_id!==previous.org_id||o.user_id!==previous.user_id||o.amount_fen!==previous.amount_fen||o.pay_method!==previous.pay_method||o.channel!==previous.channel||o.out_trade_no!==previous.out_trade_no))throw Error('返回的不是同一笔充值订单。');return o;}
  const updateOrder=o=>{setPayOrder(o);orders.setData(list.map(item=>item.id===o.id?o:item).some(item=>item.id===o.id)?list.map(item=>item.id===o.id?o:item):[o,...list]);};
  async function reloadAfter(o,live){await orders.reload(true).catch(()=>{});if(live()&&o?.status==='paid'&&o.payment_state==='paid')await home.reload(true).catch(()=>{});}
  async function create(){
    if(!createAllowed||!acquire('create'))return;const live=context();let a=attemptRef.current;
    try{
      const saved=loadAttempt(owner);
      if(saved&&(!a||saved.idempotency_key!==a.idempotency_key)){storePending(saved);setProblem('发现尚未确认的原请求标识，请先确认并重试该请求。');return;}
      if(a){const accepted=await confirm({title:'确认重试原充值请求',okText:'确认重试',message:`本次将以原金额 ¥${a.amount} 与原请求标识核对/重试，不创建第二笔相同请求订单。若原订单尚未创建且通道可用，仅会创建原金额订单。请勿重复支付。`});if(!accepted||!live())return;}
      else {
        if(!newAllowed||fen===null)throw Error('支付通道或金额未确认。');const isReal=payment.mode==='wechat';
        const accepted=await confirm({title:isReal?'确认创建微信支付订单':'确认创建演示订单',okText:'确认创建',message:`确认${isReal?'创建真实微信 Native':'创建本地模拟'}充值订单，金额 ¥${(fen/100).toFixed(2)}，预计 ${fmtNum(preview)} 积分（以订单锁定快照为准）。${isReal?'创建订单不会扣款，只有你随后在微信确认扫码支付才可能扣款。':'开发演示不会连接外部支付或真实扣款。'}`});if(!accepted||!live())return;
        const other=loadAttempt(owner);if(other){storePending(other);setProblem('检测到未确认的原请求，已保留该标识；请先核对再继续。');return;}
        a=requestForAttempt(fen,method,payment.mode);storePending(a);
      }
      const response=await api('/org/recharge-orders',{method:'POST',body:requestPayload(a)});if(!live())return;
      const o=verifiedOrder(response?.data);if(o.amount_fen!==amountFen(a.amount)||o.pay_method!==a.pay_method||(o.idempotency_key&&o.idempotency_key!==a.idempotency_key))throw Error('订单未能与原请求核对，请重试原请求。');
      forgetPending(a);updateOrder(o);await reloadAfter(o,live);
    }catch(e){if(!live())return;if(a&&noOrderCreated(e))forgetPending(a);setProblem(paymentError(e,true));toast.error(paymentError(e,true));}
    finally{release();}
  }
  async function reconcile(o,retry=false){
    if(o.channel!=='wechat'||(retry?!o.can_retry:!o.can_reconcile)||!acquire(retry?'retry':'reconcile'))return;const live=context();
    try{
      if(retry){const accepted=await confirm({title:'确认恢复原订单支付二维码',okText:'确认恢复',message:`只恢复原商户订单 ${o.out_trade_no}（${fmtMoney(o.amount)}）。服务端仅在可信查询允许时请求原单号支付，不重复创建新订单。`});if(!accepted||!live())return;}
      const r=await api(`/org/recharge-orders/${o.id}/reconcile`,{method:'POST',body:retry?{retry_create:true}:{}});if(!live())return;
      const next=verifiedOrder(r?.data?.order,o);updateOrder(next);await reloadAfter(next,live);
      if(verifiedCredit(next))toast.success(r.data.idempotent?'服务端核验：订单此前已支付，不重复入账。':'服务端核验：已支付，到账积分以订单为准。');else toast.info('已读取服务端订单状态。');
    }catch(e){if(live()){setProblem(paymentError(e));toast.error(paymentError(e));await orders.reload(true).catch(()=>{});}}finally{release();}
  }
  async function simulate(o){
    if(!canMockSimulate(o,payment)||!acquire('simulate'))return;const live=context();
    try{const accepted=await confirm({title:'确认本地模拟支付',okText:'确认模拟支付',message:`仅开发演示：模拟订单 ${o.out_trade_no} 的支付入账（${fmtMoney(o.amount)}），不会向任何真实支付服务发送请求或扣款。`});if(!accepted||!live())return;
      const r=await api(`/org/recharge-orders/${o.id}/pay-simulate`,{method:'POST',body:{}});if(!live())return;const next=verifiedOrder(r?.data?.order,o);updateOrder(next);await reloadAfter(next,live);if(verifiedCredit(next))toast.success(r.data.idempotent?'模拟订单此前已入账，不重复增加积分。':'本地模拟已入账，不发生真实扣款。');else toast.info('已读取模拟订单状态。');
    }catch(e){if(live()){setProblem(paymentError(e));toast.error(paymentError(e));}}finally{release();}
  }
  async function closeOrder(o){
    if(!o.can_close||!acquire('close'))return;const live=context();
    try{const accepted=await confirm({title:'请求关闭充值订单',danger:true,okText:'确认请求关闭',message:`请求关闭订单 ${o.out_trade_no}（${fmtMoney(o.amount)}）。关闭结果以服务端核验为准，若已支付不会强行标记关闭。继续？`});if(!accepted||!live())return;
      const r=await api(`/org/recharge-orders/${o.id}/close`,{method:'POST',body:{}});if(!live())return;const next=verifiedOrder(r?.data,o);updateOrder(next);await reloadAfter(next,live);if(next.status==='closed'&&next.payment_state==='closed')toast.success('服务端已确认订单关闭。');else toast.info('已核对服务端结果，订单未确认关闭。');
    }catch(e){if(live()){setProblem(paymentError(e));toast.error(paymentError(e));await orders.reload(true).catch(()=>{});}}finally{release();}
  }
  const refreshOrders=()=>{void paymentQ.reload().catch(()=>{});void orders.reload().catch(()=>{});void home.reload(true).catch(()=>{});setRefundRefresh(v=>v+1);};
  function refundChanged(record,fromRequest=false){if(!active.current||ownerRef.current!==owner||Number(record.org_id)!==Number(user?.org_id))return;const patch={refund_id:record.id,refund_status:record.status,can_request_refund:false};orders.setData(list.map(o=>o.id===record.order_id?{...o,...patch}:o));setPayOrder(o=>o?.id===record.order_id?{...o,...patch}:o);if(fromRequest){setRefundRefresh(v=>v+1);toast.success(record.status==='requested'&&record.points_state==='none'?'退款申请已保存，尚未冻结积分。':'同一订单已有退款记录，请以退款列表实际状态为准。');}void orders.reload(true).catch(()=>{});void home.reload(true).catch(()=>{});}
  function invoiceChanged(record){if(!active.current||ownerRef.current!==owner||record.org_id!==Number(user?.org_id))return;const patch={invoice_id:record.id,invoice_status:record.status,can_request_invoice:false};orders.setData(list.map(o=>o.id===record.order_id?{...o,...patch}:o));setPayOrder(o=>o?.id===record.order_id?{...o,...patch}:o);toast.success('发票内部申请已保存，请在发票申请页面查看实际状态。');void orders.reload(true).catch(()=>{});}
  const notify=(message,tone)=>tone==='success'?toast.success(message):toast.error(message);
  return <>
    <PageHeader title="积分充值" icon={Wallet} sub="为机构积分账户充值。支付通道和兑换比例均由服务器确认；创建订单不会直接扣款。"/>
    <PaymentStatus status={payment} loading={paymentQ.loading} error={paymentQ.error} onRefresh={()=>paymentQ.reload().catch(()=>{})}/>
    <div className="grid g4 mb16">
      <StatCard label="机构当前余额" value={Number.isFinite(bal)&&home.data&&!home.error?fmtNum(bal):'待核对'} icon={Wallet} tone="purple" hint={home.data?.org?.name}/>
      <StatCard label="累计充值记录" value={fmtMoney(list.filter(o=>o.status==='paid').reduce((sum,o)=>sum+o.amount,0))} icon={CreditCard} tone="green" hint={`${list.filter(o=>o.status==='paid').length} 笔已支付记录（含历史/演示）`}/>
      <StatCard label="待支付订单" value={fmtNum(list.filter(o=>o.status==='pending').length)} icon={Clock} tone="amber" hint="支付以服务端核验为准"/>
      <StatCard label="当前积分兑换比例" value={rate?`1 : ${fmtNum(rate)}`:'待核对'} icon={Receipt} tone="blue" hint="服务器当前比例，以实际下单锁定为准"/>
    </div>
    <div className="split-2 mb16"><div className="card"><div className="card-head"><h3><Wallet size={16} color="var(--primary)"/>新建充值</h3></div>
      {attempt&&<div className="notice warn" role="status"><AlertTriangle size={15}/><span>先前提交结果尚未确认，已保留原请求标识及金额。请重试同一请求核对，不会重复创建相同请求订单。{!modeMatch&&payment?'当前支付模式已变化，请先查看历史订单或联系平台，不自动跨模式重试。':''}</span></div>}
      {problem&&<div className="login-err" role="alert">{problem}</div>}
      <div className="field-label mb8">充值金额</div><div className="row wrap mb12">{[99,199,499,999,1999].map(v=><button key={v} type="button" className="btn outline sm" disabled={Boolean(attempt||busy)} style={Number(amount)===v?{borderColor:'var(--primary)',color:'var(--primary-d)',background:'var(--primary-l)'}:undefined} onClick={()=>setAmount(String(v))}>¥{v}</button>)}</div>
      <Field label="自定义金额（元）" hint="支持两位小数；以创建时的订单金额为准。"><Input data-testid="recharge-amount" aria-label="充值金额" type="number" min={payment?(payment.min_amount_fen/100):0.01} max={payment?(payment.max_amount_fen/100):100000} step="0.01" value={amount} disabled={Boolean(attempt||busy)} onChange={e=>setAmount(e.target.value)} placeholder="输入充值金额"/></Field>
      <div className="field-label mt16 mb8">支付方式</div><div className="row wrap">{(attempt?[attempt.pay_method]:payment?.methods||[]).map(v=><button key={v} type="button" className="btn outline" disabled={Boolean(attempt||busy)} style={method===v?{borderColor:'var(--primary)',color:'var(--primary-d)',background:'var(--primary-l)'}:undefined} onClick={()=>setMethod(v)}>{v==='wechat'?<QrCode size={16}/>:<CreditCard size={16}/>} {v==='wechat'?'微信支付':'支付宝'}{payment?.mode==='dev'?'（模拟）':''}</button>)}{!attempt&&!payment?.methods?.length&&<span className="small muted">暂未开放支付方式</span>}</div>
      <div className="pay-order-box mt16"><div><div className="po-k">到账积分（预计）</div><div className="po-v" style={{color:'var(--primary-d)',fontSize:18}}>{preview!=null&&preview>0?`${fmtNum(preview)} 积分`:'待核对'}</div></div><div><div className="po-k">支付通道</div><div className="po-v">{payment?.mode==='wechat'&&payment.available?'微信 Native':payment?.mode==='dev'&&payment.available?'本地模拟支付':'暂不可用'}</div></div></div>
      <Button data-testid="recharge-create" className="block mt16" size="lg" icon={CreditCard} loading={busy==='create'} disabled={!createAllowed} onClick={create}>{attempt?'重试原充值请求':'生成充值订单'}</Button>
      <div className="notice info mt12"><Info size={15}/><span>积分以服务端订单锁定及支付核验为准。请勿因页面暂未到账而重复新建或支付订单。</span></div>
    </div><div className="balance-card"><div className="bl">当前可用积分</div><div className="bv">{Number.isFinite(bal)&&home.data&&!home.error?fmtNum(bal):'—'}<small>积分</small></div><div className="bl">可用于学员套餐发放与 AI 创作消耗；到账以服务端核验为准。</div><div className="divider" style={{background:'rgba(255,255,255,.12)'}}/><div className="small" style={{color:'#c8cef5',lineHeight:1.9}}>· 同一充值请求使用稳定的请求标识，避免重复生成订单。<br/>· 支付查询不会模拟成功或再次扣款。<br/>· 订单关闭与积分入账均依据服务端核验。</div></div></div>
    <div className="card pad-0"><div className="row between" style={{padding:'14px 16px'}}><h3 style={{fontSize:15}}>充值订单</h3><Button size="sm" variant="outline" icon={RefreshCw} disabled={Boolean(busy)} onClick={refreshOrders}>刷新订单</Button></div>
      {orders.error&&<div className="notice warn">订单列表未确认，请刷新核对。</div>}{invalidCount>0&&<div className="notice warn">{invalidCount} 条订单记录未能核对，暂不显示其支付操作，请联系平台。</div>}
      <DataTable loading={orders.loading} rows={list} emptyText="还没有充值订单" emptyDesc="请在已开放的支付通道中创建订单。" columns={[
        {key:'out_trade_no',title:'商户订单号',render:o=><span className="mono small">{o.out_trade_no}</span>},{key:'amount',title:'金额',render:o=><b className="mono">{fmtMoney(o.amount)}</b>},{key:'points',title:'订单锁定积分',render:o=><b className="mono">{fmtNum(o.points)}</b>},{key:'channel',title:'支付来源',render:o=><span className="small">{channelLabel(o)}</span>},{key:'status',title:'核验状态',render:o=><OrderStatus order={o}/>},{key:'created_at',title:'创建 / 支付时间',render:o=><div className="small muted">{fmtTime(o.created_at)}<br/>{o.paid_at?fmtTime(o.paid_at):'—'}</div>},
        {key:'ops',title:'操作',render:o=><div className="actions"><Button variant="outline" type="button" size="sm" aria-label={`查看订单 ${o.out_trade_no}`} disabled={Boolean(busy)} onClick={()=>setPayOrder(o)}>查看订单</Button>{o.can_close&&<Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={()=>closeOrder(o)}>请求关闭</Button>}<RefundRequestAction order={o} paymentStatus={payment} user={user} disabled={Boolean(busy||orders.loading||orders.error)} onChanged={r=>refundChanged(r,true)}/><InvoiceRequestAction order={o} user={user} disabled={Boolean(busy||orders.loading||orders.error)} onChanged={invoiceChanged}/></div>},
      ]}/>
    </div>
    <RefundPanel scope="org" user={user} paymentStatus={payment} refreshNonce={refundRefresh} onChanged={refundChanged}/>
    <RechargeOrderModal order={payOrder} paymentStatus={payment} busy={busy} onClose={()=>{if(!actionRef.current)setPayOrder(null);}} onReconcile={o=>reconcile(o)} onRetry={o=>reconcile(o,true)} onSimulate={simulate} notify={notify}/>
  </>;
}

/* ============================================================
   师资培训
============================================================ */
export function OrgTeacherTraining() {
  const nav = useNavigate();
  const list = useAsync(() => api('/org/teacher-trainings'), []);
  const rows = list.data || [];
  return (
    <>
      <PageHeader title="师资培训" icon={GraduationCap} sub="面向老师的 AI 创意教学微课：从课堂方法到工具实操。完成每一节后可标记学习进度，帮助机构掌握师资成长情况。" />
      {list.loading ? <Loading /> : rows.length === 0 ? <EmptyState icon={GraduationCap} title="暂时没有已发布的培训" desc="平台管理员发布师资培训后会出现在这里。" /> : (
        <div className="grid g3">
          {rows.map((t, i) => {
            const total = Number(t.lesson_count || 0); const done = Number(t.completed_count || 0); const pct = total ? Math.round((done / total) * 100) : 0;
            return (
              <div key={t.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="row between"><div className={`stat-ico ${['purple', 'blue', 'green'][i % 3]}`}><GraduationCap size={20} /></div>{t.org_id ? <Badge tone="blue">本机构专属</Badge> : <Badge tone="purple">平台公开课</Badge>}</div>
                <h3 style={{ fontSize: 16 }}>{t.title}</h3>
                <div className="small muted" style={{ minHeight: 44 }}>{t.description || '暂无简介'}</div>
                <div className="row small muted"><Clock size={13} />{t.minutes || 0} 分钟 · {total} 节</div>
                <div>
                  <div className="row between small mb8"><span className="muted">学习进度</span><b>{done} / {total} 节 · {pct}%</b></div>
                  <div className="meter"><i style={{ width: `${pct}%` }} /></div>
                </div>
                <Button variant={pct === 100 && total > 0 ? 'soft' : 'primary'} className="mt8" icon={PlayCircle} onClick={() => nav(`/org/teacher-training/${t.id}`)}>{done > 0 ? (done >= total && total > 0 ? '复习课程' : '继续学习') : '开始学习'}</Button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

export function OrgTrainingDetail() {
  const { id } = useParams(); const nav = useNavigate(); const toast = useToast();
  const tr = useAsync(() => api(`/org/teacher-trainings/${id}`), [id]);
  const [cur, setCur] = useState(0); const [busy, setBusy] = useState(false);
  const d = tr.data;
  if (tr.loading && !d) return <Loading text="正在加载培训内容…" />;
  if (!d) return <EmptyState icon={AlertTriangle} title="培训不存在或未发布" desc={tr.error?.message} action={<Button onClick={() => nav('/org/teacher-training')}>返回师资培训</Button>} />;
  const lessons = d.lessons || []; const lesson = lessons[cur] || lessons[0];
  const doneCount = lessons.filter((l) => l.completed).length;
  const complete = async () => {
    if (!lesson || lesson.completed) return;
    setBusy(true);
    try { await api(`/org/training-lessons/${lesson.id}/complete`, { method: 'POST' }); toast.success('已标记为学完本节'); await tr.reload(true); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="row mb12"><Button variant="ghost" size="sm" icon={ChevronLeft} onClick={() => nav('/org/teacher-training')}>返回师资培训</Button></div>
      <PageHeader title={d.title} icon={GraduationCap} sub={`${d.minutes || 0} 分钟 · ${lessons.length} 节 · 已完成 ${doneCount} / ${lessons.length}`} actions={<Badge tone={doneCount >= lessons.length && lessons.length > 0 ? 'green' : 'purple'}><Star size={12} />{doneCount >= lessons.length && lessons.length > 0 ? '已学完' : '学习中'}</Badge>} />
      <div className="reader">
        <div className="card reader-nav">
          <div className="small muted mb8" style={{ fontWeight: 600 }}>课程目录</div>
          {lessons.map((l, i) => (
            <button key={l.id} type="button" className={`reader-lesson ${cur === i ? 'active' : ''}`} onClick={() => setCur(i)}>
              {l.completed ? <CheckCircle2 size={15} color="var(--green)" style={{ marginTop: 2, flex: '0 0 auto' }} /> : <span className="n">{String(i + 1).padStart(2, '0')}</span>}
              <span style={{ flex: 1 }}>{l.title}</span>
            </button>
          ))}
          <div className="divider" />
          <div className="small muted">已学完 {doneCount} / {lessons.length} 节</div>
          <div className="meter mt8"><i style={{ width: `${lessons.length ? Math.round((doneCount / lessons.length) * 100) : 0}%` }} /></div>
        </div>
        <div className="reader-content">
          {lesson ? (
            <>
              <div className="row wrap mb12"><Badge tone="purple">第 {cur + 1} 节</Badge>{lesson.completed ? <Badge tone="green"><CheckCircle2 size={12} />已完成</Badge> : null}<span className="small muted"><Clock size={12} style={{ verticalAlign: -2 }} /> 建议 {lesson.minutes || 15} 分钟</span></div>
              <h2>{lesson.title}</h2>
              {lesson.summary ? <div className="small muted" style={{ marginTop: 4 }}>{lesson.summary}</div> : null}
              <div className="divider" />
              <div className="rich-text">{lesson.content || lesson.body || '本节暂未填写正文内容。'}</div>
              <div className="divider" />
              <div className="row between wrap">
                <div className="row">
                  <Button variant="outline" icon={ChevronLeft} disabled={cur <= 0} onClick={() => setCur((i) => Math.max(0, i - 1))}>上一节</Button>
                  <Button variant="outline" disabled={cur >= lessons.length - 1} onClick={() => setCur((i) => Math.min(lessons.length - 1, i + 1))}>下一节 <ChevronRight size={15} /></Button>
                </div>
                {lesson.completed ? <Button variant="soft" icon={CheckCircle2} disabled>本节已学完</Button> : <Button icon={CheckCircle2} loading={busy} onClick={complete}>标记本节已学完</Button>}
              </div>
            </>
          ) : <EmptyState icon={GraduationCap} title="培训暂无章节" desc="管理员还没有为这个培训添加内容。" />}
        </div>
      </div>
    </>
  );
}

/* ============================================================
   宣传物料
============================================================ */
export function OrgPromoMaterials() {
  const toast = useToast();
  const list = useAsync(() => api('/org/promo-materials'), []);
  const rows = list.data || [];
  const [downloading, setDownloading] = useState(null);
  const use = async (m) => {
    setDownloading(m.id);
    try { const r = await api(`/org/promo-materials/${m.id}/download`, { method: 'POST' }); toast.success(`已记录一次下载：${m.title}（累计 ${r.data?.downloads ?? '—'} 次）`); await list.reload(true); }
    catch (e) { toast.error(e); } finally { setDownloading(null); }
  };
  const palette = [['#6c5ce7', '#a29bfe'], ['#ff8a4c', '#ffc074'], ['#16a36a', '#67d5a8'], ['#2f7cf6', '#7db4ff'], ['#e8508f', '#ff9bc2']];
  return (
    <>
      <PageHeader title="宣传物料" icon={Megaphone} sub="平台与机构提供的招生物料：海报、横幅与朋友圈素材，可直接用于本地机构的课程宣传。演示环境的物料为效果预览，不包含真实外部链接或二维码。" />
      {list.loading ? <Loading /> : rows.length === 0 ? <EmptyState icon={Megaphone} title="暂无可用的宣传物料" desc="平台发布物料后会出现在这里。" /> : (
        <div className="grid g3">
          {rows.map((m, i) => {
            const [c1, c2] = palette[i % palette.length];
            return (
              <div key={m.id} className="card pad-0" style={{ overflow: 'hidden' }}>
                <div style={{ height: 164, background: `linear-gradient(135deg, ${c1}, ${c2})`, color: '#fff', padding: '18px 18px', position: 'relative', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <div style={{ position: 'absolute', right: -28, top: -28, width: 130, height: 130, borderRadius: '50%', background: 'rgba(255,255,255,.12)' }} />
                  <div style={{ position: 'absolute', right: 26, bottom: -30, width: 90, height: 90, borderRadius: 24, background: 'rgba(255,255,255,.1)', transform: 'rotate(18deg)' }} />
                  <div className="row between" style={{ position: 'relative' }}><Badge tone="gray" style={{ background: 'rgba(255,255,255,.22)', color: '#fff' }}>{USAGE_LABEL[m.usage] || m.usage || '物料'}</Badge>{m.org_id ? <Badge style={{ background: 'rgba(255,255,255,.22)', color: '#fff' }}>本机构</Badge> : <Badge style={{ background: 'rgba(255,255,255,.22)', color: '#fff' }}>平台</Badge>}</div>
                  <div style={{ position: 'relative' }}><div style={{ fontSize: 11, letterSpacing: 3, opacity: .8 }}>{brand.name_en}</div><div style={{ fontSize: 20, fontWeight: 800, lineHeight: 1.35, marginTop: 2 }}>{m.title}</div></div>
                </div>
                <div style={{ padding: '14px 16px 16px' }}>
                  <div className="small muted" style={{ minHeight: 42, lineHeight: 1.65 }}>{m.description || '暂无说明'}</div>
                  <div className="divider" style={{ margin: '12px 0' }} />
                  <div className="row between"><span className="small muted"><Download size={13} style={{ verticalAlign: -2 }} /> 已下载 {fmtNum(m.downloads)} 次</span><Button size="sm" icon={Download} loading={downloading === m.id} onClick={() => use(m)}>下载物料</Button></div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

/* ============================================================
   机构黑客松
============================================================ */
export function OrgHackathon() {
  const toast = useToast(); const confirm = useConfirm();
  const [statusTab, setStatusTab] = useState('all');
  const settings = useAsync(() => api('/org/hackathon/settings'), []);
  const subs = useAsync(() => api(`/org/hackathon/submissions${statusTab !== 'all' ? `?status=${statusTab}` : ''}`), [statusTab]);
  const [form, setForm] = useState(null); const [saving, setSaving] = useState(false); const [err, setErr] = useState('');
  const [review, setReview] = useState(null); const [revNote, setRevNote] = useState(''); const [revPts, setRevPts] = useState(100); const [revBusy, setRevBusy] = useState(false);
  useEffect(() => { if (settings.data && !form) { const s = settings.data; setForm({ season: s.season || '', reward_points: s.reward_points ?? 100, student_entry_enabled: !!s.student_entry_enabled, status: s.status || 'active' }); } }, [settings.data]);
  const s = settings.data; const rows = subs.data || [];
  const save = async () => {
    setErr(''); setSaving(true);
    try { await api('/org/hackathon/settings', { method: 'PUT', body: { season: form.season, reward_points: Number(form.reward_points) || 0, student_entry_enabled: form.student_entry_enabled ? 1 : 0, status: form.status } }); toast.success('黑客松设置已保存'); await settings.reload(true); }
    catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const openReview = (sub, action) => { setReview({ sub, action }); setRevNote(''); setRevPts(Number(s?.reward_points ?? 100)); };
  const submitReview = async () => {
    if (!review) return; setRevBusy(true);
    try {
      const r = await api(`/org/hackathon/submissions/${review.sub.id}/review`, { method: 'POST', body: { action: review.action, note: revNote, points_awarded: review.action === 'approve' ? Number(revPts) || 0 : 0 } });
      toast.success(review.action === 'approve' ? `已通过，并向 ${review.sub.user_name || '学员'} 发放 ${fmtNum(r.data?.points_awarded || 0)} 积分` : '已驳回该作品');
      setReview(null); await subs.reload(true);
    } catch (e) { toast.error(e); } finally { setRevBusy(false); }
  };
  return (
    <>
      <PageHeader title="黑客松" icon={Trophy} sub="机构可以自定义赛季主题与获奖奖励积分、开关学员提交入口，并对提交的作品进行审核。学员在桌面端提交自己的已发布作品，通过审核后自动获得积分奖励。" />
      <div className="split-2 mb16">
        <div className="card">
          <div className="card-head"><h3><Settings2 size={16} color="var(--primary)" />赛季设置</h3><Badge tone={s?.status === 'active' ? 'green' : 'gray'} dot>{s?.status === 'active' ? '进行中' : '已结束'}</Badge></div>
          {!form ? <Loading /> : (
            <>
              {err ? <div className="login-err">{err}</div> : null}
              <div className="form-grid">
                <Field label="赛季主题" className="span2" hint="例如：2026 春季创意黑客松 · 让生活更方便的小工具"><Input value={form.season} onChange={(e) => setForm((x) => ({ ...x, season: e.target.value }))} placeholder="给这个赛季起个响亮的名字" /></Field>
                <Field label="获奖奖励积分" hint="审核通过时默认发放给学员，可在审核时单独调整"><Input type="number" min={0} value={form.reward_points} onChange={(e) => setForm((x) => ({ ...x, reward_points: e.target.value }))} /></Field>
                <Field label="赛季状态"><Select value={form.status} onChange={(e) => setForm((x) => ({ ...x, status: e.target.value }))} options={[{ value: 'active', label: '进行中（可提交）' }, { value: 'closed', label: '已结束（停止提交）' }]} /></Field>
                <Field label="学员提交入口" className="span2"><div className="row"><Switch checked={form.student_entry_enabled} onChange={(v) => setForm((x) => ({ ...x, student_entry_enabled: v }))} /><span className="small muted">{form.student_entry_enabled ? '已开启：学员可在桌面端提交已发布作品参赛' : '已关闭：学员暂时不能提交新作品'}</span></div></Field>
              </div>
              <div className="row mt16"><Button icon={Save} loading={saving} onClick={save}>保存赛季设置</Button><span className="small muted">上次更新：{s?.updated_at ? fmtTime(s.updated_at) : '—'}</span></div>
            </>
          )}
        </div>
        <div className="card">
          <div className="card-head"><h3><Trophy size={16} color="var(--orange)" />赛季看板</h3></div>
          <div className="row mb12" style={{ gap: 12 }}>
            <div className={`stat-ico orange`} style={{ width: 52, height: 52 }}><Trophy size={24} /></div>
            <div><div className="small muted">当前赛季</div><div style={{ fontSize: 17, fontWeight: 800 }}>{s?.season || '尚未设置主题'}</div></div>
          </div>
          <div className="kv-grid">
            <div className="kv"><label>奖励积分</label><div>{fmtNum(s?.reward_points)} 积分 / 件</div></div>
            <div className="kv"><label>学员入口</label><div>{s?.student_entry_enabled ? '已开启' : '已关闭'}</div></div>
            <div className="kv"><label>提交规则</label><div>已发布作品 · 每件作品仅可参赛一次</div></div>
            <div className="kv"><label>审核方式</label><div>机构管理员通过 / 驳回</div></div>
          </div>
          <div className="notice purple mt12"><Sparkles size={15} /><span>小提示：在桌面端学员可以提交自己的作品，但获奖积分来自机构余额，审核通过即发放，无法撤回，请老师先确认作品质量。</span></div>
        </div>
      </div>
      <div className="card pad-0">
        <div style={{ padding: '14px 16px 0' }} className="row wrap between">
          <Tabs value={statusTab} onChange={setStatusTab} tabs={[{ key: 'all', label: '全部' }, { key: 'pending', label: '待审核' }, { key: 'approved', label: '已通过' }, { key: 'rejected', label: '已驳回' }]} />
          <button type="button" className="icon-btn" title="刷新" onClick={() => subs.reload().catch(() => {})}><RefreshCw size={15} /></button>
        </div>
        <DataTable loading={subs.loading} rows={rows} emptyText="暂无参赛作品" emptyDesc="学员在桌面端提交作品后，这里会出现待审核记录。"
          columns={[
            { key: 'title', title: '参赛作品', render: (r) => <div className="row"><div style={{ width: 46, height: 34, borderRadius: 8, overflow: 'hidden', background: 'linear-gradient(135deg,#8b7bff,#5a4bd8)', flex: '0 0 auto' }}>{r.cover ? <img src={r.cover} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}</div><div><b>{r.title || r.work_title}</b><div className="small muted">{r.work_title && r.work_title !== r.title ? `原作品：${r.work_title}` : `作品 #${r.work_id}`}</div></div></div> },
            { key: 'user_name', title: '提交学员', render: (r) => <div className="row"><Avatar name={r.user_name} size="sm" tone="c4" />{r.user_name || '—'}</div> },
            { key: 'status', title: '状态', render: (r) => <StatusBadge status={r.status} /> },
            { key: 'points_awarded', title: '奖励积分', render: (r) => r.status === 'approved' ? <b className="mono" style={{ color: 'var(--green)' }}>+{fmtNum(r.points_awarded)}</b> : <span className="muted">—</span> },
            { key: 'created_at', title: '提交时间', render: (r) => <span className="small muted">{fmtTime(r.created_at)}</span> },
            { key: 'review_note', title: '审核意见', render: (r) => <span className="small muted">{r.review_note || '—'}</span> },
            { key: 'ops', title: '操作', render: (r) => r.status === 'pending' ? <div className="actions"><Button variant="success" size="sm" icon={CheckCircle2} onClick={() => openReview(r, 'approve')}>通过并发奖</Button><Button variant="ghost-danger" size="sm" icon={X} onClick={() => openReview(r, 'reject')}>驳回</Button></div> : <span className="small muted">已审核</span> },
          ]} />
      </div>
      <Modal open={!!review} title={review?.action === 'approve' ? '通过参赛作品' : '驳回参赛作品'} onClose={() => setReview(null)} width={460}
        footer={<><Button variant="outline" onClick={() => setReview(null)}>取消</Button><Button variant={review?.action === 'approve' ? 'success' : 'danger'} loading={revBusy} onClick={submitReview}>{review?.action === 'approve' ? '确认通过并发奖' : '确认驳回'}</Button></>}>
        {review ? (
          <>
            <div className="pay-order-box">
              <div><div className="po-k">参赛作品</div><div className="po-v">{review.sub.title || review.sub.work_title}</div></div>
              <div><div className="po-k">提交学员</div><div className="po-v">{review.sub.user_name}</div></div>
            </div>
            {review.action === 'approve' ? <Field label="奖励积分" hint="从机构积分余额扣除并发放给该学员" className="mt12"><Input type="number" min={0} value={revPts} onChange={(e) => setRevPts(e.target.value)} /></Field> : null}
            <Field label={review.action === 'approve' ? '点评 / 审核意见（可选）' : '驳回原因（可选）'} className="mt12"><Textarea rows={3} value={revNote} onChange={(e) => setRevNote(e.target.value)} placeholder={review.action === 'approve' ? '写得真棒！' : '请完善作品后再次提交'} /></Field>
          </>
        ) : null}
      </Modal>
    </>
  );
}

/* ============================================================
   阿飞提醒（机构站内信）
============================================================ */
const MSG_KIND = { system: '系统通知', billing: '计费提醒', course: '课程动态', hackathon: '黑客松', activity: '运营活动' };
export function OrgInbox() {
  const toast = useToast();
  const list = useAsync(() => api('/org/inbox-messages'), []);
  const [curId, setCurId] = useState(null);
  const msgs = list.data || [];
  const cur = msgs.find((m) => m.id === curId) || msgs[0] || null;
  const [filter, setFilter] = useState('all');
  const [marking, setMarking] = useState(false);
  const view = msgs.filter((m) => filter === 'all' || (filter === 'unread' ? !m.read_at : m.kind === filter));
  const unread = msgs.filter((m) => !m.read_at).length;
  const markRead = async (m) => {
    if (!m || m.read_at) return;
    try {
      const r = await api(`/org/inbox-messages/${m.id}/read`, { method: 'PATCH' });
      list.setData(msgs.map((x) => x.id === m.id ? { ...x, read_at: r.data?.read_at || new Date().toISOString() } : x));
    } catch (e) { toast.error(e); }
  };
  const markAll = async () => {
    const targets = msgs.filter((m) => !m.read_at); if (!targets.length) return;
    setMarking(true);
    try {
      const results = await Promise.all(targets.map((m) => api(`/org/inbox-messages/${m.id}/read`, { method: 'PATCH' }).then((r) => [m.id, r.data?.read_at || new Date().toISOString()])));
      const map = Object.fromEntries(results);
      list.setData(msgs.map((x) => map[x.id] ? { ...x, read_at: map[x.id] } : x));
      toast.success(`已将 ${targets.length} 条提醒标为已读`);
    } catch (e) { toast.error(e); await list.reload(true).catch(() => {}); } finally { setMarking(false); }
  };
  const kinds = [...new Set(msgs.map((m) => m.kind).filter(Boolean))];
  return (
    <>
      <PageHeader title={brandText('阿飞提醒')} icon={InboxIcon} sub={brandText('来自阿飞与平台的系统通知、计费提醒、课程动态和运营消息，都会送到机构的站内信箱。点击消息即可查看全文并标记为已读。')}
        actions={<><Button variant="outline" icon={RefreshCw} onClick={() => list.reload().catch(() => {})}>刷新</Button><Button icon={CheckCircle2} loading={marking} disabled={unread === 0} onClick={markAll}>全部标为已读{unread ? `（${unread}）` : ''}</Button></>} />
      <div className="card pad-0">
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--line)' }} className="row wrap between">
          <Tabs value={filter} onChange={setFilter} tabs={[{ key: 'all', label: '全部', count: msgs.length }, { key: 'unread', label: '未读', count: unread }, ...kinds.map((k) => ({ key: k, label: MSG_KIND[k] || k }))]} />
          <span className="small muted">共 {msgs.length} 条消息 · {unread} 条未读</span>
        </div>
        {list.loading && msgs.length === 0 ? <Loading /> : msgs.length === 0 ? <EmptyState icon={InboxIcon} title={brandText('阿飞还没有给你留言')} desc="平台或机构发出的通知会出现在这里。" /> : (
          <div className="inbox-layout" style={{ gap: 0 }}>
            <div style={{ borderRight: '1px solid var(--line)', maxHeight: 620, overflowY: 'auto' }}>
              {view.length === 0 ? <EmptyState icon={InboxIcon} title="没有符合条件的消息" /> : view.map((m) => (
                <div key={m.id} className={`msg-item ${cur?.id === m.id ? 'active' : ''}`} onClick={() => { setCurId(m.id); markRead(m); }}>
                  <span className={`dot ${m.read_at ? 'read' : ''}`} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row between" style={{ gap: 6 }}><b className="ellipsis">{m.title}</b><span className="small muted" style={{ flex: '0 0 auto' }}>{fmtDate(m.created_at)}</span></div>
                    <div className="small muted ellipsis" style={{ marginTop: 3 }}>{m.body}</div>
                    <div className="row wrap" style={{ gap: 5, marginTop: 6 }}><Badge tone={m.kind === 'billing' ? 'amber' : m.kind === 'system' ? 'purple' : 'blue'}>{MSG_KIND[m.kind] || m.kind || '通知'}</Badge>{!m.read_at ? <Badge tone="green" dot>未读</Badge> : null}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="msg-detail">
              {cur ? (
                <>
                  <div className="row wrap" style={{ gap: 6 }}><Badge tone="purple">{MSG_KIND[cur.kind] || cur.kind || '通知'}</Badge>{!cur.read_at ? <Badge tone="green" dot>未读</Badge> : <Badge>已读</Badge>}<span className="small muted">发送于 {fmtTime(cur.created_at)}</span></div>
                  <h2 className="mt12">{cur.title}</h2>
                  <div className="msg-body">{cur.body}</div>
                  {!cur.read_at ? <Button variant="outline" size="sm" className="mt16" icon={CheckCircle2} onClick={() => markRead(cur)}>标为已读</Button> : null}
                </>
              ) : <EmptyState icon={InboxIcon} title="选择一条消息查看" />}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/* ============================================================
   小程序通知设置
============================================================ */
export function OrgMpNotify() { return <OrgGuardianNotices/>; }
