import React,{useEffect,useRef,useState} from 'react';
import {BarChart3,Download,RefreshCw} from 'lucide-react';
import {api,auth,toQuery,useAuth} from '../api.js';
import {Badge,Button,DataTable,Field,Input,PageHeader,StatCard} from '../components.jsx';
import {institutionSecureTransport} from './institution-secure-transport.js';
const ROOT='/org/reports/institution',PAGE=20;
const TYPES={ai_usage:'AI 用量与成本估算',attendance:'人工考勤与实际课消',lesson_ledger:'独立课时流水',point_ledger:'机构实际积分流水',accounts:'账户、套餐与机构服务'};
const STATES={active:'有效/启用',disabled:'停用',deleted:'已删除',expired:'过期',invalid:'配置异常',unlimited:'无独立到期',shared:'共享权益',unknown:'未知',unavailable:'不可用',not_started:'尚未开始',present:'出勤',late:'迟到',absent:'缺席',excused:'请假',attendance_confirmed:'考勤已确认',settled:'已结算',grant:'课时额度登记',consume:'实扣课时',server_demo:'服务器演示通道',provider_record:'供应商通道记录（非账单）'};
const localDay=(offset=0)=>new Date(Date.now()+8*3600000+offset*86400000).toISOString().slice(0,10);
const num=v=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString('zh-CN'):'未知';
const text=v=>v===null||v===undefined||v===''?'—':String(v);
const state=v=>STATES[v]||text(v);
const time=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short',hourCycle:'h23'}).format(new Date(v)):'未知';
import {capabilityName} from './ai-capabilities.js';
const filterDefaults=dataset=>({dataset,from:localDay(-29),to:localDay(1),class_id:'',user_id:'',model:''});
const classAllowed=k=>k!=='point_ledger';
function filtersFor(v){
 const params={dataset:v.dataset};
 if(v.dataset!=='accounts'){params.from=v.from;params.to=v.to;}
 if(classAllowed(v.dataset)&&v.class_id)params.class_id=v.class_id;if(v.user_id)params.user_id=v.user_id;
 if(v.dataset==='ai_usage'&&v.model)params.model=v.model;return params;
}
function readyQuery(v){
 if(!Object.hasOwn(TYPES,v.dataset))return false;
 const id=x=>!x||/^[1-9]\d{0,14}$/.test(x);
 if(!id(v.class_id)||!id(v.user_id)||v.model&&!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v.model))return false;
 if(v.dataset==='accounts')return true;
 const diff=Date.parse(v.to+'T00:00:00Z')-Date.parse(v.from+'T00:00:00Z');return /^\d{4}-\d\d-\d\d$/.test(v.from)&&/^\d{4}-\d\d-\d\d$/.test(v.to)&&diff>0&&diff<=90*86400000;
}
export function InstitutionReportsSecureRequired(){return <main className="card" style={{margin:'8vh auto',maxWidth:560,padding:24}}><h2>机构报表需要 HTTPS</h2><p>当前连接不是安全地址，不发送机构报表或登录凭据。请联系管理员配置 HTTPS。</p></main>;}
const labels={
 ai_usage:[['occurred_at','北京时间',time],['user_name','机构用户',v=>text(v)],['class_name','实际课堂班级',v=>v||'未归班/未核对'],['model','模型',v=>capabilityName(v)?capabilityName(v)+' · '+v:text(v)],['source_kind','记录通道',state],['input_tokens','输入 Token',num],['output_tokens','输出 Token',num],['recorded_points','实际记载净积分',num],['current_tariff_points_estimate','当前费率估算积分',num],['historical_rate_known','历史费率依据',v=>v?'已核对':'未知'],['vendor_actual_cost','供应商账单',()=> '未记录']],
 attendance:[['occurred_at','排课北京时间',time],['class_name','冻结班级',text],['student_name','冻结学员',text],['status','人工考勤',state],['session_status','确认/结算状态',state],['consumed_units','实际已扣课时',num]],
 lesson_ledger:[['occurred_at','入账北京时间',time],['student_name','冻结学员',text],['class_name','关联课消班级',v=>v||'未归班'],['session_id','排课编号',text],['kind','流水类型',state],['units_signed','实际增减课时',num],['balance_after','当时课时额度',num]],
 point_ledger:[['occurred_at','入账北京时间',time],['user_name','机构用户',text],['kind','真实流水类型',text],['points','实际增减积分',num],['balance_after','机构当时余额',num]],
 accounts:[['user_name','姓名',text],['role','角色',v=>v==='teacher'?'教师':'学生'],['account_status','现行账号状态',state],['account_expiry_state','独立有效期状态',state],['account_expires_at','账号独立到期（北京时间）',v=>v?time(v):'无日期/待核对'],['package_name','本机构套餐',v=>v||'未绑定'],['package_expires_at','套餐独立到期日期',text],['package_state','现行套餐权益',state]]
};
function validResponse(r,f,page){
 return !!r&&r.dataset===f.dataset&&Array.isArray(r.rows)&&r.rows.length<=PAGE&&Number.isSafeInteger(r.total)&&r.total>=0&&r.page===page&&r.page_size===PAGE&&r.summary&&r.service&&Number.isSafeInteger(r.unplaced_time_count)&&r.unplaced_time_count>=0&&
  (f.dataset==='accounts'?r.period===null:r.period?.from===f.from&&r.period?.to===f.to&&r.period?.end_exclusive===true);
}
function Summary({report}){
 const {summary:s,dataset,service}=report;
 const items=dataset==='ai_usage'?[['实际用量记录次数',s.calls],['记载净积分（非估算）',s.recorded_points],['当前费率估算积分（已知部分）',s.current_tariff_estimated_points],['当前费率未知记录',s.estimate_unknown_rows]]:
 dataset==='point_ledger'?[['实际增加积分',s.credits_points],['实际减少积分',s.debits_points],['实际 AI 扣积分',s.ai_debit_points],['实际 AI 退积分',s.ai_refund_points]]:
 dataset==='attendance'?[['人工出勤',s.present],['迟到',s.late],['缺席 / 请假',(s.absent??0)+(s.excused??0)],['实际已扣课时',s.consumed_units]]:
 dataset==='lesson_ledger'?[['登记课时额度',s.granted_units],['实际扣减课时',s.consumed_units],['课时净变化',s.net_units]]:
 [['启用账号（不等于未过期）',s.active_accounts],['账号独立到期',s.account_expired],['套餐独立到期',s.package_expired],['套餐配置异常',s.package_invalid]];
 return <><div className="card" style={{padding:14,marginTop:12}}><b>机构服务与席位 · 当前快照</b><div className="row wrap mt8"><Badge tone="blue">{state(service.contract_state)}</Badge><span>合同服务：{service.contract_start||'无起始限制'} 至 {service.contract_end||'无结束限制'}（北京时间）</span><span>教师 {num(service.teacher?.used)} / {num(service.teacher?.capacity)}</span><span>学员 {num(service.student?.used)} / {num(service.student?.capacity)}</span></div><p className="small muted">机构服务日期、账号独立到期、套餐权益、课时额度与 AI 积分分别记录；不根据一个状态猜测另一个。</p></div>
 <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(155px,1fr))',gap:10,marginTop:12}}>{items.map(([label,value])=><StatCard key={label} label={label} value={num(value)} />)}</div>
 {dataset==='ai_usage'&&<div className="card mt12" style={{padding:14}} data-testid="reports-cost-boundary"><h3>成本与账本口径</h3><p><b>供应商实际账单：未记录／无法核对。</b> 历史 upstream_cost 为占位或无可信对账凭证，不表示免费。</p><p>当前平台费率估算已核对 {num(s.estimate_available_rows)} 条，未知 {num(s.estimate_unknown_rows)} 条；历史平台费率存在可核对依据 {num(s.historical_rate_known_rows)} 条，其余 {num(s.historical_rate_unknown_rows)} 条未知。记录积分不按当前价格倒推。</p><p>{s.current_points_per_yuan===null?'未配置明确当前积分兑换比例，人民币预算估算不可用。':<>当前兑换比例 {num(s.current_points_per_yuan)} 积分/元；按当前兑换比例对已记载净积分折算的预算：<b>{s.budget_estimate_fen===null?'不可核对': '¥'+(s.budget_estimate_fen/100).toFixed(2)}</b>（不是历史付款金额、不是供应商实际费用）。</>}</p><small>服务器演示通道若计积分，也计入实际用量记录；本机免费规则创作不会被虚构为云端调用。Token 为记录值，不承诺均来自供应商实际账单。</small></div>}
 {dataset==='point_ledger'&&<p className="small muted">这里是独立、真实已入账的机构积分流水。部分历史AI流水无可靠班级/模型外键，不进行臆测归属；各用户筛选时余额仍为机构当时余额。</p>}
 {dataset==='lesson_ledger'&&<p className="small muted">只统计真实课时流水，不等同付款或AI积分。按班级筛选时，只计能关联实际排课的课消；未归班的额度登记不分摊到班级。</p>}
 {dataset==='attendance'&&<p className="small muted">仅人工确认的考勤；实际课堂加入记录不是正式考勤。未结算出勤的实际已扣课时仍为0，不视为已扣或已结算。</p>}
 {(s.unknown_points_rows>0||s.unknown_units_rows>0||s.unknown_attendance>0||s.unknown_token_rows>0)&&<p className="small" style={{color:'#9a5b00'}}>部分源数值无法核对：积分 {num(s.unknown_points_rows??0)} 条、课时 {num(s.unknown_units_rows??0)} 条、考勤 {num(s.unknown_attendance??0)} 条、Token {num(s.unknown_token_rows??0)} 条。上方数值仅合计已知部分，未知不当作真实零值。</p>}
 {report.unplaced_time_count>0&&<p role="status" style={{color:'#9a5b00'}} data-testid="reports-unknown-time">存在 {num(report.unplaced_time_count)} 条无法核对发生时间的源记录，不编造日期，未归入本次时间范围的统计。</p>}
 </>;
}
async function downloadApplied(query,format,token){
 const headers={Authorization:'Bearer '+token,Accept:format==='csv'?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'},r=await fetch('/api'+ROOT+'/export'+toQuery({...query,format}),{headers,redirect:'error',cache:'no-store',credentials:'omit'});
 if(auth.token!==token)throw Error('登录已变化，未保存文件。');
 if(!r.ok){let j;try{j=await r.json();}catch{}throw Error(j?.error?.message||'导出未确认，请缩小范围后重试。');}
 const ct=r.headers.get('content-type')||'';
 if(!r.headers.get('content-disposition')?.includes('attachment')||!(format==='csv'?ct.startsWith('text/csv'):ct.startsWith('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))||Number(r.headers.get('content-length')||0)>16*1024*1024)throw Error('导出附件格式异常。');
 const blob=await r.blob();if(blob.size>16*1024*1024||auth.token!==token)throw Error('文件过大或登录已变化，未保存。');
 const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='institution-'+query.dataset+'.'+format;document.body.appendChild(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
}
export function InstitutionReportsPage({user}){
 const secure=institutionSecureTransport(window.location,window.isSecureContext),token=auth.token,scope=secure&&user?.role==='org_admin'&&user.capabilities?.includes('billing.read')&&user.capabilities?.includes('report.read')?user.id+':'+user.org_id+':'+token:null,scopeRef=useRef(scope);scopeRef.current=scope;
 const [form,setForm]=useState(filterDefaults('ai_usage')),[query,setQuery]=useState(filtersFor(filterDefaults('ai_usage'))),[page,setPage]=useState(1),[options,setOptions]=useState(null),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[downloading,setDownloading]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const seq=useRef(0),alive=useRef(true),guard=useRef(false);
 const same=k=>alive.current&&scopeRef.current===k&&auth.token===token;
 const queryKey=JSON.stringify(query),dirty=JSON.stringify(filtersFor(form))!==queryKey;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;};},[]);
 useEffect(()=>{setResult(null);setOptions(null);setError('');setNotice('');if(!scope)return;const key=scope;
  api(ROOT+'/options',{expectedToken:token}).then(r=>{if(same(key)&&Array.isArray(r?.data?.classes)&&Array.isArray(r?.data?.users)&&Array.isArray(r?.data?.models))setOptions(r.data);}).catch(e=>{if(same(key))setError(e.message);});
 },[scope]);
 async function load(){
  if(!scope)return;const key=scope,n=++seq.current;setBusy(true);setError('');setNotice('');setResult(null);
  try{const r=(await api(ROOT+toQuery({...query,page,page_size:PAGE}),{expectedToken:token})).data;if(!same(key)||n!==seq.current)return;if(!validResponse(r,query,page))throw Error('报表数据无法核对，请刷新。');setResult({scope,key:queryKey,page,data:r});}
  catch(e){if(same(key)&&n===seq.current)setError(e.message||'报表尚未核对');}
  finally{if(same(key)&&n===seq.current)setBusy(false);}
 }
 useEffect(()=>{if(scope)void load();return()=>{seq.current++;};},[scope,queryKey,page]);
 function tab(dataset){const next={...form,dataset,class_id:classAllowed(dataset)?form.class_id:'',model:dataset==='ai_usage'?form.model:''};setForm(next);if(readyQuery(next)){setQuery(filtersFor(next));setPage(1);}setNotice('');}
 function apply(e){e.preventDefault();if(!readyQuery(form)){setError('请输入正确编号、模型和不超过90天的有效日期范围。');return;}setError('');setNotice('');const next=filtersFor(form);if(JSON.stringify(next)===queryKey&&page===1){void load();return;}setPage(1);setQuery(next);}
 const visible=!dirty&&result?.scope===scope&&result?.key===queryKey&&result?.page===page?result.data:null;
 async function exportFile(format){
  if(!visible||busy||guard.current||visible.total>10000)return;const key=scope;guard.current=true;setDownloading(true);setError('');setNotice('');
  try{await downloadApplied(query,format,token);if(same(key))setNotice('已发起当前筛选的完整附件下载。');}catch(e){if(same(key))setError(e.message);}
  finally{guard.current=false;if(same(key))setDownloading(false);}
 }
 if(!secure)return <InstitutionReportsSecureRequired/>;if(!scope)return null;
 return <><PageHeader title="机构经营与教学报表" icon={BarChart3} sub="本机构真实历史及当前状态。独立服务/账号/套餐、课时与积分账本，费用估算不冒充账单。"/>
 <div className="row wrap mb12">{Object.entries(TYPES).map(([id,name])=><Button key={id} variant={form.dataset===id?'primary':'outline'} data-testid={'report-tab-'+id} onClick={()=>tab(id)}>{name}</Button>)}</div>
 <form className="card row wrap" data-testid="institution-report-filters" onSubmit={apply} style={{padding:14,alignItems:'end',gap:12}}>
 {form.dataset!=='accounts'?<><Field label="开始日期（北京，含当天）"><Input type="date" aria-label="报表开始日期" data-testid="report-from" value={form.from} onChange={e=>setForm({...form,from:e.target.value})}/></Field><Field label="结束日期（不含当天）"><Input type="date" aria-label="报表结束日期" data-testid="report-to" value={form.to} onChange={e=>setForm({...form,to:e.target.value})}/></Field></>:<p>账号和套餐只提供当前状态快照，不能推断历史有效期。</p>}
 {classAllowed(form.dataset)&&<Field label="班级编号（不限）"><Input type="text" inputMode="numeric" list="report-classes" data-testid="report-class" placeholder="不限或选择班级" value={form.class_id} onChange={e=>setForm({...form,class_id:e.target.value})}/><datalist id="report-classes">{options?.classes.map(x=><option key={x.id} value={x.id}>{x.name} {x.status==='archived'?'（归档）':''}</option>)}</datalist></Field>}
 <Field label="用户编号（不限）"><Input type="text" inputMode="numeric" list="report-users" data-testid="report-user" placeholder="不限或选择用户" value={form.user_id} onChange={e=>setForm({...form,user_id:e.target.value})}/><datalist id="report-users">{options?.users.map(x=><option key={x.id} value={x.id}>{x.name} · {x.role}</option>)}</datalist></Field>
 {form.dataset==='ai_usage'&&<Field label="逻辑模型（不限）"><Input list="report-models" data-testid="report-model" placeholder="不限或选择模型" value={form.model} onChange={e=>setForm({...form,model:e.target.value})}/><datalist id="report-models">{options?.models.map(x=><option key={x} value={x} label={capabilityName(x)||x}/>)}</datalist></Field>}
 <Button type="submit" data-testid="report-apply" icon={RefreshCw} loading={busy}>查询报表</Button>
 </form>
 {options&&Object.values(options.truncated||{}).some(Boolean)&&<p className="small muted">候选列表有安全上限；可输入已知本机构的编号或模型精确筛选。</p>}
 {dirty&&<p>筛选已变化，请查询后再导出，旧结果已隐藏。</p>}{error&&<p role="alert" className="login-err">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {visible&&<Summary report={visible}/>}
 <section className="card pad-0 mt12" data-testid="institution-report-table">
 <div className="row between wrap" style={{padding:14}}><b>{TYPES[query.dataset]} · {visible?num(visible.total):'待核对'} 条</b><div className="row wrap"><Button variant="outline" icon={Download} data-testid="report-export-csv" disabled={!visible||busy||downloading||visible.total>10000} onClick={()=>exportFile('csv')}>导出 CSV</Button><Button variant="outline" icon={Download} data-testid="report-export-xlsx" disabled={!visible||busy||downloading||visible.total>10000} onClick={()=>exportFile('xlsx')}>导出 XLSX</Button></div></div>
 {visible?.total>10000&&<p className="small muted" style={{padding:12}}>完整导出上限10,000条；请缩小日期或人员范围，不会静默截断。</p>}
 <DataTable loading={busy} rows={visible?.rows.map((r,i)=>({...r,_rowKey:i}))||[]} rowKey="_rowKey" columns={labels[query.dataset].map(([key,title,render])=>({key,title,render:r=>render(r[key])}))} emptyText={dirty?'请应用当前筛选':'当前筛选暂无确认记录'}/>
 <div className="row between" style={{padding:14}}><Button size="sm" variant="outline" disabled={!visible||page<=1||busy} onClick={()=>setPage(p=>p-1)}>上一页</Button><span>第 {page} 页 · 每页 {PAGE} 条</span><Button size="sm" variant="outline" disabled={!visible||busy||visible.total<=page*PAGE} onClick={()=>setPage(p=>p+1)}>下一页</Button></div>
 <p className="small muted" style={{padding:'0 14px 12px'}}>查询安全上限20,000条，导出完整筛选上限10,000条。不会导出手机号、令牌、原始对话、教学私评、入口地址或其他机构数据。</p>
 </section></>;
}
export function OrgInstitutionReports(){const {user}=useAuth();return <InstitutionReportsPage user={user}/>;}
