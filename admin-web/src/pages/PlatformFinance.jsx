import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, CircleDollarSign, Clock, Coins, CreditCard, Globe2, Info, Receipt, RefreshCw, TrendingUp, Zap } from 'lucide-react';
import { brandText } from '../brand.js';
import { useAuth } from '../api.js';
import { PaymentStatus, OrderStatus } from './RechargeShared.jsx';
import RefundPanel from './RefundPanel.jsx';
import { parsePaymentStatus, parseRechargeOrder, listRechargeOrders, channelLabel, canMockSimulate, verifiedCredit, paymentError } from './recharge-policy.js';
import { api, fmtTime, fmtNum, fmtMoney, useOrgs, OrgSelectOptions, MeterBar, modalityLabel, MODALITY_TONE, PAY_STATUS_LABEL, MODALITY_LABEL, roleLabel } from './platformCommon.jsx';
import { useAsync } from './OrgPages.jsx';
import { PageHeader, StatCard, Badge, Button, Select, SearchBox, EmptyState, Loading, DataTable, useToast, useConfirm } from '../components.jsx';
import { billingModality } from './ai-capabilities.js';

export { SuperBilling } from './AiBilling.jsx';
export { SuperSettings, SuperStudentMediaPolicy } from './PlatformSettings.jsx';

/* ============================================================
   积分用量
============================================================ */
export function SuperUsage() {
  const q = useAsync(async () => {
    const [ov, rec, users] = await Promise.all([api('/admin/usage/overview'), api('/admin/usage-records?page_size=200'), api('/admin/users?page_size=200')]);
    return { ov: ov.data, records: rec.data || [], users: users.data || [] };
  }, []);
  const { orgs, orgMap } = useOrgs();
  const [org, setOrg] = useState(''); const [modality, setModality] = useState(''); const [search, setSearch] = useState('');
  const ov = q.data?.ov || { totals: {}, by_modality: [], by_org: [] };
  const records = q.data?.records || [];
  const userMap = useMemo(() => Object.fromEntries((q.data?.users || []).map((u) => [Number(u.id), u])), [q.data]);
  const t = ov.totals || {};
  const rows = useMemo(() => records.filter((r) => {
    if (org && String(r.org_id) !== String(org)) return false;
    if (modality && billingModality(r) !== modality) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); const u = userMap[Number(r.user_id)]; return `${r.model || ''}${r.detail || ''}${u?.name || ''}${u?.phone || ''}`.toLowerCase().includes(k); }
    return true;
  }), [records, org, modality, search, userMap]);
  const modalityRows = ov.by_modality || []; const orgRows = ov.by_org || [];
  const maxModality = Math.max(1, ...modalityRows.map((m) => Number(m.points || 0)));
  const maxOrg = Math.max(1, ...orgRows.map((o) => Number(o.points || 0)));
  const MOD_COLORS = { chat: '#6c5ce7', code: '#2f7cf6', vision: '#16a36a', image: '#e8508f', video: '#ff8a4c', audio: '#d97706', podcast: '#aa55be', asr: '#16a36a', realtime: '#2f7cf6' };
  return (
    <>
      <PageHeader title="积分用量" icon={Activity} sub="查看全平台 AI 调用的次数、Token 与积分消耗：按能力类型与机构汇总，并逐条追溯每一笔用量记录。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新数据</Button>} />
      {q.loading && !q.data ? <Loading text="正在汇总用量数据…" /> : q.error && !q.data ? <EmptyState icon={AlertTriangle} title="加载用量数据失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} /> : (
        <>
          <div className="grid g4 mb16">
            <StatCard label="AI 调用总次数" value={fmtNum(t.calls)} icon={Zap} tone="purple" hint="全部能力合计，含历史调用" />
            <StatCard label="累计消耗积分" value={fmtNum(t.points)} icon={Coins} tone="orange" hint="机构与学生实际扣减的积分" />
            <StatCard label="Token 用量" value={fmtNum(Number(t.input_tokens || 0) + Number(t.output_tokens || 0))} icon={Activity} tone="blue" hint={`输入 ${fmtNum(t.input_tokens)} · 输出 ${fmtNum(t.output_tokens)}`} />
            <StatCard label="估算上游成本" value={fmtMoney(t.upstream_cost)} icon={CircleDollarSign} tone="green" hint="仅演示统计，用于测算毛利参考" />
          </div>
          <div className="split-2 mb16" style={{ alignItems: 'start' }}>
            <div className="card">
              <div className="row between" style={{ marginBottom: 12 }}><h3 style={{ fontSize: 15 }}><Globe2 size={15} style={{ verticalAlign: -2, color: 'var(--primary)' }} /> 各能力类型消耗</h3><span className="small muted">按积分占比</span></div>
              {modalityRows.length === 0 ? <EmptyState icon={Activity} title="还没有用量记录" desc="机构端发起 AI 对话 / 生成后，这里会出现统计。" /> : (
                <div className="stack" style={{ gap: 14 }}>
                  {[...modalityRows].sort((a, b) => Number(b.points) - Number(a.points)).map((m) => (
                    <div key={m.modality}>
                      <div className="row between small" style={{ marginBottom: 5 }}><span><Badge tone={MODALITY_TONE[m.modality] || 'gray'}>{modalityLabel(m.modality)}</Badge></span><span className="mono" style={{ fontWeight: 700 }}>{fmtNum(m.points)} 积分 <span className="muted" style={{ fontWeight: 400 }}>· {fmtNum(m.calls)} 次</span></span></div>
                      <MeterBar value={Number(m.points)} max={maxModality} color={MOD_COLORS[m.modality] || '#6c5ce7'} height={8} />
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="card">
              <div className="row between" style={{ marginBottom: 10 }}><h3 style={{ fontSize: 15 }}><TrendingUp size={15} style={{ verticalAlign: -2, color: 'var(--green)' }} /> 机构消耗排行</h3><span className="small muted">按积分降序</span></div>
              {orgRows.length === 0 ? <EmptyState icon={Building2Fallback} title="暂无机构消耗" desc="还没有任何机构产生 AI 用量。" /> : (
                <div className="stack" style={{ gap: 9 }}>
                  {orgRows.map((o, i) => (
                    <div key={o.org_id ?? i} className="row" style={{ gap: 10 }}>
                      <span className="small mono" style={{ width: 22, color: i < 3 ? 'var(--primary)' : 'var(--muted)', fontWeight: 700 }}>{i + 1}</span>
                      <span className="small" style={{ width: 150, flex: '0 0 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.org_name || orgMap?.[Number(o.org_id)]?.name || '未知机构'}</span>
                      <div style={{ flex: 1 }}><MeterBar value={Number(o.points)} max={maxOrg} color={i === 0 ? '#6c5ce7' : '#9aa7f5'} height={8} /></div>
                      <span className="small mono" style={{ width: 112, textAlign: 'right', fontWeight: 700 }}>{fmtNum(o.points)} 积分</span>
                      <span className="small muted" style={{ width: 54, textAlign: 'right' }}>{fmtNum(o.calls)} 次</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="card pad-0">
            <div className="row between" style={{ padding: '16px 16px 6px', flexWrap: 'wrap', gap: 8 }}><h3 style={{ fontSize: 15 }}><Receipt size={16} style={{ verticalAlign: -2, color: 'var(--blue)' }} /> 用量明细</h3><span className="small muted">筛选结果 {rows.length} / 全部 {records.length} 条（最近 200 条）</span></div>
            <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '8px 16px 12px' }}>
              <SearchBox value={search} onChange={setSearch} placeholder="搜索模型名、调用人、说明…" width={230} />
              <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{ width: 'auto', minWidth: 150 }} />
              <Select value={modality} onChange={(e) => setModality(e.target.value)} placeholder="全部能力类型" options={Object.entries(MODALITY_LABEL).filter(([id]) => !['code', 'vision'].includes(id) || records.some(r => r.modality === id)).map(([value, label]) => ({ value, label }))} style={{ width: 'auto', minWidth: 130 }} />
            </div>
            <div style={{ padding: '0 12px 12px' }}>
              <DataTable loading={q.loading} rows={rows} emptyText={records.length === 0 ? '还没有 AI 用量记录' : '没有符合条件的记录'} emptyDesc={records.length === 0 ? brandText('登录机构端账号（老师或学员），在课堂或课后向阿飞发起一次 AI 对话后，这里就会生成真实的扣费与用量记录。') : '调整筛选条件后再试。'} columns={[
                { key: 'created_at', title: '时间', render: (r) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(r.created_at)}</span> },
                { key: 'org', title: '机构', render: (r) => <span className="small">{orgMap?.[Number(r.org_id)]?.name || `机构 #${r.org_id}`}</span> },
                { key: 'user', title: '调用人', render: (r) => { const u = userMap[Number(r.user_id)]; return u ? <div><div className="small">{u.name}</div><div className="small muted">{roleLabel(u.role)}</div></div> : <span className="small muted">用户 #{r.user_id}</span>; } },
                { key: 'model', title: '模型 / 类型', render: (r) => <div><b className="mono small">{r.model || '—'}</b><div style={{ marginTop: 4 }}><Badge tone={MODALITY_TONE[billingModality(r)] || 'gray'}>{modalityLabel(billingModality(r))}</Badge></div></div> },
                { key: 'tokens', title: 'Token（入 / 出）', render: (r) => <span className="small mono">{fmtNum(r.input_tokens)} / {fmtNum(r.output_tokens)}</span> },
                { key: 'points', title: '消耗积分', align: 'right', render: (r) => <b className="mono" style={{ color: 'var(--primary)' }}>{fmtNum(r.points)}</b> },
                { key: 'upstream_cost', title: '上游成本', align: 'right', render: (r) => <span className="small mono muted">{fmtMoney(r.upstream_cost || 0)}</span> },
                { key: 'detail', title: '说明', render: (r) => <span className="small muted" style={{ display: 'inline-block', maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.detail || ''}>{r.detail || '—'}</span> },
              ]} />
            </div>
          </div>
        </>
      )}
    </>
  );
}
// 仅用于用量页空态的本地小图标包装（避免额外 import 命名占用业务语义）
function Building2Fallback(props) { return <Globe2 {...props} />; }

/* ============================================================
   在线充值
============================================================ */
export function SuperRecharge() {
  const toast=useToast(),confirm=useConfirm(),{user}=useAuth()||{};const [refundRefresh,setRefundRefresh]=useState(0);
  const q=useAsync(async()=>{const [o,u]=await Promise.all([api('/admin/recharge-orders?page_size=200'),api('/admin/users?page_size=200')]);return {orders:o.data||[],users:u.data||[]};},[]);
  const paymentQ=useAsync(async()=>parsePaymentStatus(await api('/admin/payment/status')),[]),payment=!paymentQ.loading&&!paymentQ.error?paymentQ.data:null;
  const {orgs,orgMap}=useOrgs(),[status,setStatus]=useState(''),[org,setOrg]=useState(''),[search,setSearch]=useState(''),[busyId,setBusyId]=useState(null),[busyKind,setBusyKind]=useState('');const active=useRef(true),lock=useRef(false);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const {orders,invalidCount}=listRechargeOrders(q.data?.orders||[]),userMap=useMemo(()=>Object.fromEntries((q.data?.users||[]).map(u=>[Number(u.id),u])),[q.data]);
  const stats=orders.reduce((m,o)=>{m.total++;if(o.status==='paid'){m.paid++;m.amount+=o.amount;m.points+=o.points;}if(o.status==='pending')m.pending++;return m;},{total:0,paid:0,pending:0,amount:0,points:0});
  const rows=orders.filter(o=>{if(status&&o.status!==status)return false;if(org&&String(o.org_id)!==String(org))return false;if(search.trim()){const k=search.trim().toLowerCase();return `${o.out_trade_no}${o.pay_method}${userMap[Number(o.user_id)]?.name||''}`.toLowerCase().includes(k);}return true;});
  async function run(o,kind){
    if(lock.current||(kind==='simulate'?!canMockSimulate(o,payment):o.channel!=='wechat'||!o.can_reconcile))return;lock.current=true;setBusyId(o.id);setBusyKind(kind);
    try{
      if(kind==='simulate'){const ok=await confirm({title:'确认本地模拟支付',okText:'确认模拟支付',message:`仅开发演示：模拟机构订单「${o.out_trade_no}」的积分入账（${fmtMoney(o.amount)}），不会真实收款或模拟任何微信 Native 真实订单。`});if(!ok||!active.current)return;}
      const r=await api(`/admin/recharge-orders/${o.id}/${kind==='simulate'?'pay-simulate':'reconcile'}`,{method:'POST',body:{}});if(!active.current)return;
      const next=parseRechargeOrder(r?.data?.order);if(next.id!==o.id||next.org_id!==o.org_id||next.amount_fen!==o.amount_fen||next.channel!==o.channel||next.out_trade_no!==o.out_trade_no)throw Error('返回订单不一致。');
      q.setData({...q.data,orders:(q.data?.orders||[]).map(row=>Number(row.id)===next.id?next:row)});
      if(verifiedCredit(next))toast.success(next.channel==='mock'?'模拟已入账（非真实支付）。':r.data.idempotent?'服务端已核验此前支付，不重复入账。':'服务端已核验真实支付及到账。');else toast.info('已查询服务端支付状态，未将点击视为支付成功。');
      await q.reload(true).catch(()=>{});
    }catch(e){if(active.current){toast.error(paymentError(e));await q.reload(true).catch(()=>{});}}finally{lock.current=false;if(active.current){setBusyId(null);setBusyKind('');}}
  }
  return <>
    <PageHeader title="在线充值" icon={Receipt} sub="查看各机构充值订单、支付来源及服务端核验状态。平台仅查询真实微信订单，不可模拟真实支付。" actions={<Button variant="outline" icon={RefreshCw} onClick={()=>{void q.reload().catch(()=>{});void paymentQ.reload().catch(()=>{});setRefundRefresh(v=>v+1);}}>刷新</Button>}/>
    <PaymentStatus status={payment} loading={paymentQ.loading} error={paymentQ.error} onRefresh={()=>paymentQ.reload().catch(()=>{})}/>
    <div className="grid g4 mb16"><StatCard label="充值订单总数" value={fmtNum(stats.total)} icon={Receipt} tone="purple" hint={`待支付 ${stats.pending} 笔 · 已支付 ${stats.paid} 笔`}/><StatCard label="累计充值记录" value={fmtMoney(stats.amount)} icon={CreditCard} tone="green" hint="已支付状态订单金额合计（含历史或演示）"/><StatCard label="累计到账积分" value={fmtNum(stats.points)} icon={Coins} tone="orange" hint="订单入账积分合计"/><StatCard label="待支付金额" value={fmtMoney(orders.filter(o=>o.status==='pending').reduce((s,o)=>s+o.amount,0))} icon={Clock} tone="amber" hint="必须由服务端核验订单状态"/></div>
    <div className="card pad-0"><div className="filter-bar" style={{display:'flex',flexWrap:'wrap',gap:10,alignItems:'center',padding:'14px 16px'}}><SearchBox value={search} onChange={setSearch} placeholder="搜索订单号、下单人…" width={230}/><Select value={status} onChange={e=>setStatus(e.target.value)} placeholder="全部状态" options={Object.entries(PAY_STATUS_LABEL).map(([value,label])=>({value,label}))} style={{width:'auto',minWidth:120}}/><Select value={org} onChange={e=>setOrg(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{width:'auto',minWidth:160}}/><div className="spacer"/><span className="small muted">共 {rows.length} 笔订单</span></div>
    {q.loading&&!q.data?<Loading text="正在加载充值订单…"/>:q.error&&!q.data?<EmptyState icon={AlertTriangle} title="加载订单失败" desc="无法确认订单状态，请重试。" action={<Button onClick={()=>q.reload().catch(()=>{})}>重试</Button>}/>:<div style={{padding:'0 12px 14px'}}>{q.error&&<div className="notice warn">订单列表未确认最新状态，请刷新。</div>}{invalidCount>0&&<div className="notice warn">{invalidCount} 条订单数据未能核对，请联系部署人员。</div>}
      <DataTable rows={rows} emptyText={orders.length?'没有符合条件的订单':'还没有在线充值订单'} emptyDesc="调整筛选条件或由机构创建充值订单。" columns={[
        {key:'order',title:'订单号',render:o=><div><b className="mono small">{o.out_trade_no}</b><div className="small muted">订单 ID #{o.id}</div></div>},{key:'org',title:'机构',render:o=><span className="small">{orgMap?.[o.org_id]?.name||`机构 #${o.org_id}`}</span>},{key:'user',title:'下单人',render:o=><div className="small">{userMap[o.user_id]?.name||`用户 #${o.user_id}`}</div>},{key:'amount',title:'充值金额',align:'right',render:o=><b className="mono">{fmtMoney(o.amount)}</b>},{key:'points',title:'订单积分',align:'right',render:o=><span className="mono">{fmtNum(o.points)}</span>},{key:'channel',title:'支付来源',render:o=><span className="small">{channelLabel(o)}</span>},{key:'status',title:'核验状态',render:o=><OrderStatus order={o}/>},{key:'created_at',title:'创建 / 支付时间',render:o=><div className="small muted">{fmtTime(o.created_at)}<br/>{o.paid_at?`支付：${fmtTime(o.paid_at)}`:'—'}</div>},{key:'ops',title:'操作',width:1,render:o=>o.channel==='wechat'&&o.can_reconcile?<Button type="button" data-testid={`admin-wechat-reconcile-${o.id}`} size="sm" icon={RefreshCw} disabled={busyId!==null} loading={busyId===o.id&&busyKind==='reconcile'} onClick={()=>run(o,'reconcile')}>查询支付状态</Button>:canMockSimulate(o,payment)?<Button type="button" data-testid={`admin-recharge-simulate-${o.id}`} size="sm" disabled={busyId!==null} loading={busyId===o.id&&busyKind==='simulate'} onClick={()=>run(o,'simulate')}>模拟支付（仅开发）</Button>:<span className="small muted">—</span>},
      ]}/></div>}
    </div>
    <RefundPanel scope="admin" user={user} paymentStatus={payment} refreshNonce={refundRefresh} onChanged={r=>{if(!active.current)return;q.setData({...q.data,orders:(q.data?.orders||[]).map(o=>Number(o.id)===r.order_id?{...o,refund_id:r.id,refund_status:r.status,can_request_refund:false}:o)});void q.reload(true).catch(()=>{});}}/>
    <div className="notice info mt16"><Info size={15}/><span>微信 Native 订单仅依据服务端可信回调或查询核验入账，不以点击按钮判定支付成功。平台不展示机构的微信收款二维码。历史未核验订单不能模拟或强行关闭。</span></div>
  </>;
}
