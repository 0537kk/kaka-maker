import React, { useRef, useState } from 'react';
import {
  Activity, AlertTriangle, AudioLines, CircleDollarSign, Coins, Cpu, Image, MessageSquare,
  Mic, Network, Pencil, Plus, Podcast, RefreshCw, Settings2, Speech, Video,
} from 'lucide-react';
import { api, auth, fmtTime } from '../api.js';
import { Badge, Button, DataTable, EmptyState, Loading, Modal, PageHeader, Tabs, useConfirm, useToast } from '../components.jsx';
import { useAsync } from './OrgPages.jsx';
import FleetAiAcceptance from './FleetAiAcceptance.jsx';
import AsrConfigPanel from './AsrConfigPanel.jsx';
import { ASR_CONFIG_PATH, parseAsrConfig, verifyAsrSave } from './asr-config.js';
import { fixedRows, impacts, impactLabel, keyStatus, preview, protocolOf, studentWarning } from './ai-capabilities.js';
import { BindingEditor, ConnectionEditor, PriceEditor, ExchangeEditor, Directory } from './AiBillingEditors.jsx';

const tabs = [
  {key:'models',label:'模型管理',icon:Cpu},
  {key:'providers',label:'供应商管理',icon:Network},
  {key:'prices',label:'积分计费',icon:Coins},
];
const icons = {
  'kaka-chat':MessageSquare, 'kaka-image':Image, 'kaka-video':Video, 'kaka-podcast':Podcast,
  'kaka-voice':Speech, 'kaka-asr':Mic, 'kaka-realtime':AudioLines,
};
const testLabel = {ok:'目录可达',error:'测试失败',untested:'未测试'};
const protocolLabels = {ark:'方舟兼容',openai:'OpenAI 兼容'};

async function readBilling() {
  const [modelReply,connectionReply,asr,settings] = await Promise.all([
    api('/admin/ai-capabilities'), api('/admin/ai-provider'),
    api(ASR_CONFIG_PATH).then(parseAsrConfig).catch(() => null),
    api('/admin/settings').then(r => r.data && ({'billing.points_per_yuan':100,...r.data})).catch(() => null),
  ]);
  if (!Array.isArray(modelReply?.data) || !Array.isArray(connectionReply?.data?.providers)) {
    throw Error('无法核对模型和供应商列表，请刷新。');
  }
  return {models:modelReply.data, providers:connectionReply.data.providers, asr, settings};
}

function Identity({row}) {
  const Icon = icons[row.name];
  return <div className="row ai-identity">
    <span className={'ai-symbol '+row.name}><Icon size={17}/></span>
    <div><b>{row.label}</b><div className="mono small">{row.name}</div></div>
  </div>;
}
function Price({row}) {
  if (!row.priced) return <span className="muted">待定价</span>;
  if (row.modality === 'chat') return <>输入 <b>{row.input_price}</b> · 输出 <b>{row.output_price}</b></>;
  return <b>{row.price_per_minute ?? row.price_per_call}</b>;
}
function Preview({row}) {
  if (!row.priced) return '—';
  const [label,points] = preview(row,row);
  return <>{label} ≈ <b>{points}</b> 积分</>;
}
const identityColumn = {key:'name',title:'能力',render:row=><Identity row={row}/>};

function Models({rows,providers,configure,toggle,pending}) {
  const enabled = rows.filter(r => r.enabled && r.ready).length;
  const pendingCount = rows.filter(r => !r.ready).length;
  return <>
    <div className="ai-bar">
      <div className="ai-counts">
        <strong>{rows.length} 项能力</strong>
        <span>已启用 <b>{enabled}</b></span><span>已停用 <b>{rows.length - enabled - pendingCount}</b></span>
        <span>待配置 <b>{pendingCount}</b></span>
        <span>共享供应商 <b>{providers.length}</b></span>
      </div>
      <span className="small muted">先配置供应商，再绑定真实模型并设置单价。</span>
    </div>
    <div className="ai-models">
      <DataTable rowKey="name" rows={rows} columns={[
        identityColumn,
        {key:'providerName',title:'供应商',render:r=><span className="ai-value">{r.providerName || '—'}</span>},
        {key:'upstream_model',title:'真实模型 ID',render:r=><span className="mono ai-value" title={r.upstream_model}>{r.upstream_model || '—'}</span>},
        {key:'status',title:'配置状态',render:r=><Badge tone={!r.ready?'amber':r.enabled?'green':'gray'} dot>{r.status}</Badge>},
        {key:'enabled',title:'启用',render:r=><button type="button" className={'switch'+(r.ready && r.enabled?' on':'')}
          role="switch" aria-checked={r.ready && r.enabled} aria-label={r.label+'启用状态'} disabled={!!pending || r.missing}
          title={r.ready?(r.enabled?'停用':'启用'):'先完成配置'} onClick={()=>toggle(r)}/>},
        {key:'action',title:'操作',align:'right',render:r=><Button variant="soft" size="sm" icon={Settings2} disabled={!!pending || r.missing} onClick={()=>configure(r)}>配置</Button>},
      ]}/>
    </div>
  </>;
}

function Providers({data,onEdit,onTest,onDirectory,pending,asrEditor,onAsrChange}) {
  const {providers,models,asr} = data;
  return <>
    <div className="ai-bar">
      <div><b>共享连接</b><p className="muted small">点击测试或读取目录才会请求供应商。目录可达仅代表连接成功。</p></div>
      <Button icon={Plus} size="sm" disabled={!!pending} onClick={()=>onEdit(null)}>添加供应商</Button>
    </div>
    <div className="ai-providers"><DataTable rowKey="provider" rows={providers} columns={[
      {key:'label',title:'供应商 / 协议',render:p=><><b>{p.label}</b><div className="muted small">{protocolLabels[protocolOf(p)]}</div></>},
      {key:'base_url',title:'基础地址 / 密钥',render:p=><><div className="ai-value mono small">{p.base_url}</div><span className="muted small">Key · {keyStatus(p)}</span></>},
      {key:'impact',title:'关联能力',render:p=><span className="ai-value">{impactLabel(impacts(p,models))}</span>},
      {key:'status',title:'连接 / 目录',render:p=><><Badge tone={p.enabled&&p.key_configured&&!p.key_error?'green':'gray'} dot>{p.key_error?'需修复':!p.key_configured?'待配置':p.enabled?'已启用':'已停用'}</Badge>
        <div className="small muted" title={fmtTime(p.last_tested_at)}>{testLabel[p.last_test_status] || '未测试'}</div></>},
      {key:'actions',title:'操作',align:'right',render:p=><div className="ai-actions">
        <Button variant="soft" size="sm" disabled={!!pending} onClick={()=>onEdit(p)}>编辑</Button>
        <Button variant="outline" size="sm" disabled={!!pending || !p.key_configured || !!p.key_error} loading={pending===p.provider} onClick={()=>onTest(p)}>测试连接</Button>
        <Button variant="outline" size="sm" disabled={!!pending || !p.key_configured || !!p.key_error} onClick={()=>onDirectory(p)}>读取目录</Button>
      </div>},
    ]}/></div>
    <div className="ai-asr">
      {asr && <AsrConfigPanel initialConfig={asr} openEditor={asrEditor} onConfig={onAsrChange}/>}
    </div>
  </>;
}

function Pricing({rows,settings,edit,exchange}) {
  const rate = settings?.['billing.points_per_yuan'];
  return <>
    <div className="ai-bar">
      <div className="row wrap"><strong>积分兑换比例</strong><span className="ai-rate">¥1 = {rate ?? '—'} 积分</span>
        <span className="small muted">用于新充值订单</span></div>
      <Button variant="outline" icon={Pencil} size="sm" disabled={!settings} onClick={exchange}>修改兑换比例</Button>
    </div>
    <div className="ai-prices"><DataTable rowKey="name" rows={rows} columns={[
      identityColumn,{key:'unit',title:'单位',render:r=>'积分 / '+r.unit},
      {key:'price',title:'当前单价',render:r=><Price row={r}/>},
      {key:'preview',title:'扣费预览',render:r=><Preview row={r}/>},
      {key:'edit',title:'操作',align:'right',render:r=><Button icon={Pencil} variant="soft" size="sm" disabled={r.missing} onClick={()=>edit(r)}>修改单价</Button>},
    ]}/></div>
    <p className="ai-note">示例按单次请求估算。对话用量向上取整，最低扣 1 积分。修改单价只影响后续调用。</p>
  </>;
}

export function SuperBilling() {
  const toast = useToast(), confirm = useConfirm();
  const [tab,setTab] = useState('models'), [dialog,setDialog] = useState(null);
  const [asrEditor,setAsrEditor] = useState(false), [pending,setPending] = useState('');
  const owner = useRef(auth.token);
  const q = useAsync(readBilling,[]);
  const data = q.data;
  const rows = data ? fixedRows(data.models,data.providers,data.asr) : [];
  const busy = pending || q.loading;
  const close = () => setDialog(null);
  function changeTab(key) { close(); setAsrEditor(false); setTab(key); }
  function configure(row) {
    if (row.modality === 'asr') { setTab('providers'); setAsrEditor(true); }
    else setDialog({type:'binding',row});
  }
  const reload = () => q.reload().catch(()=>{});
  function onDone(message) { close(); toast.success(message); void reload(); }
  async function toggle(row) {
    if (busy) return;
    if (!row.ready) {
      if (row.upstream_model && !row.priced) { changeTab('prices'); setDialog({type:'price',row}); }
      else configure(row);
      return;
    }
    if (row.studentMedia && !await confirm({title:(row.enabled?'停用':'启用')+row.label,message:studentWarning,okText:'确认修改'})) return;
    setPending(row.name);
    try {
      const isAsr = row.modality === 'asr';
      const body = {enabled:!row.enabled,...(isAsr?{revision:row.revision}:{})};
      const response = await api(isAsr ? ASR_CONFIG_PATH : '/admin/ai-capabilities/'+row.name,
        {method:'PUT',body,expectedToken:owner.current});
      if (isAsr) verifyAsrSave(response,body);
      else if (response.data?.name !== row.name || Boolean(response.data.enabled)!==body.enabled) throw Error('请刷新核对启用状态。');
      toast.success(row.label+(body.enabled?'已启用':'已停用'));
    } catch (e) { toast.error(e); } finally { await reload(); setPending(''); }
  }
  async function readDirectory(p) {
    if (busy) return;
    setPending('directory');
    try {
      const {data:result} = await api('/admin/ai-provider/discover',{method:'POST',body:{provider:p.provider,base_url:p.base_url},expectedToken:owner.current});
      if (result?.ok!==true || !Array.isArray(result.model_catalog)) throw Error();
      const profile = {...p, model_catalog:result.model_catalog};
      q.setData({...data,providers:data.providers.map(x=>x.provider===p.provider?profile:x)});
      setDialog({type:'directory',profile});
    } catch { toast.error('目录读取失败，请检查已保存的连接及权限。'); } finally { setPending(''); }
  }
  async function test(p) {
    if (busy) return;
    setPending(p.provider);
    try {
      const {data:result} = await api('/admin/ai-provider/test',{method:'POST',body:{provider:p.provider},expectedToken:owner.current});
      if (result?.ok === true) toast.success(`${p.label} 目录连接成功，耗时 ${result.latency_ms ?? '—'} ms`);
      else toast.error('目录连接失败，请核对地址、密钥和目录访问权限。');
    } catch { toast.error('测试结果未确认，请刷新连接状态。'); } finally { await reload(); setPending(''); }
  }
  const common = {onClose:close,onDone,token:owner.current};
  return <>
    <PageHeader title="计费与模型" icon={CircleDollarSign} actions={<>
      <Button variant="outline" icon={Activity} onClick={()=>setDialog({type:'diagnostics'})}>接入诊断</Button>
      <Button variant="outline" icon={RefreshCw} disabled={!!busy} onClick={reload}>刷新</Button>
    </>}/>
    <section className="card ai-billing">
      <Tabs tabs={tabs} value={tab} onChange={changeTab}/>
      {q.error ? <EmptyState icon={AlertTriangle} title="模型配置读取失败" desc={q.error.message} action={<Button onClick={reload}>重试</Button>}/> :
        !data || q.loading ? <Loading text="正在核对模型配置…"/> : <>
        {(!data.asr || !data.settings || rows.some(r=>r.missing)) && <div role="alert" className="notice warn mt12">
          <AlertTriangle size={15}/> 部分配置读取失败，请刷新后再修改{rows.filter(r=>r.missing).map(r=>r.label).join('、')}{!data.settings?'及兑换比例':''}。
        </div>}
        {tab==='models' && <Models rows={rows} providers={data.providers} configure={configure} toggle={toggle} pending={pending}/>}
        {tab==='providers' && <Providers data={data} pending={pending} onEdit={profile=>setDialog({type:'connection',profile})}
          onTest={test} onDirectory={readDirectory} asrEditor={asrEditor}
          onAsrChange={asr=>{setAsrEditor(false); q.setData({...data,asr});}}/>}
        {tab==='prices' && <Pricing rows={rows} settings={data.settings} edit={row=>setDialog({type:'price',row})} exchange={()=>setDialog({type:'exchange'})}/>}
      </>}
    </section>
    {dialog?.type==='binding' && <BindingEditor {...common} row={dialog.row} providers={data.providers} goTo={changeTab}/>}
    {dialog?.type==='connection' && <ConnectionEditor {...common} profile={dialog.profile} data={data}/>}
    {dialog?.type==='directory' && <Directory {...common} profile={dialog.profile}/>}
    {dialog?.type==='price' && <PriceEditor {...common} row={dialog.row}/>}
    {dialog?.type==='exchange' && <ExchangeEditor {...common} rate={data.settings['billing.points_per_yuan']}/>}
    {dialog?.type==='diagnostics' && <Modal open width={780} title="接入诊断" onClose={close}><FleetAiAcceptance/></Modal>}
  </>;
}
