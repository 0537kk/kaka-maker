import React from 'react';
import {CAPABILITIES,capabilityName} from './ai-capabilities.js';
import {Badge,Field,Input,Select} from '../components.jsx';
import {PACKAGE_DATE_HINT,packageAccountState,packageDateState,modelPolicyDraft,orderReceipt,previewPackageRenewal} from './package-entitlements.js';

export function PackageModelPolicy({value,onChange,catalog,catalogError}){
 const p=modelPolicyDraft(value),set=d=>onChange(JSON.stringify(d));
 const available=CAPABILITIES.map(c=>catalog.find(m=>m.id===c.name && m.modality===c.modality)).filter(Boolean);
 const legacy=p.ids.filter(id=>!capabilityName(id));
 const unknown=p.ids.filter(id=>capabilityName(id)&&!available.some(m=>m.id===id));
 return <div className="stack" style={{gap:8}}>
   <Select aria-label="套餐模型权限" value={p.mode} onChange={e=>set({...p,mode:e.target.value})} options={[...(p.mode==='preserve'?[{value:'preserve',label:'保留异常原记录，等待校正'}]:[]),{value:'shared',label:'共享默认'},{value:'limited',label:'明确限制允许模型'}]}/>
   {p.mode==='preserve'?<span className="small muted">旧模型权限未核对或配置异常，保留原记录不改变权限；请明确设置才能修复。</span>:null}
   {p.mode==='shared'?<span className="small muted">继承平台可用的机构共享模型，不主动启用任何模型；实际权限仍受有效期与其他安全规则约束。</span>:null}
   {p.mode==='limited'?<>
      <span className="small muted">空列表表示不允许任何付费模型。未启用模型即使列入也不会自动启用；本机离线演示独立。</span>
      {catalogError?<span className="login-err">模型选项暂未核对，刷新后再修改名单。</span>:null}
      <div className="check-group">{available.map(m=><label className="check-item" key={m.id}><input type="checkbox" checked={p.ids.includes(m.id)} disabled={Boolean(catalogError)} onChange={e=>set({...p,ids:e.target.checked?[...p.ids,m.id]:p.ids.filter(x=>x!==m.id)})}/><span>{capabilityName(m.id)} · {m.id} · {m.enabled?'平台已启用':'平台未启用'}</span></label>)}</div>
      {legacy.length>0&&<span className="small muted">保留 {legacy.length} 项历史授权。切换为共享默认将替换整个名单。</span>}
      {unknown.map(id=><label className="check-item" key={id}><input type="checkbox" checked onChange={()=>set({...p,ids:p.ids.filter(x=>x!==id)})}/><span>{id} · 原记录，现不可核对</span></label>)}
   </>:null}
 </div>;
}
export function PackageModelPolicyBadge({row}){
 if(row?.allowed_models_valid===false)return <Badge tone="red">模型权限配置异常</Badge>;
 if(row?.allowed_models===null)return <Badge tone="blue">共享默认</Badge>;
 if(Array.isArray(row?.allowed_models))return row.allowed_models.length?<div className="row wrap">{row.allowed_models.map(id=><span className="tag-chip" key={id}>{capabilityName(id)||'历史授权'}</span>)}</div>:<Badge tone="gray">无付费模型</Badge>;
 return <span className="small muted">模型权限未核对</span>;
}
export function PackageDateBadge({value,account,pkg}){
 const s=account?packageAccountState(account,pkg):packageDateState(value);
 return <div className="stack" style={{gap:4}}><span><Badge tone={s.tone}>{s.label}</Badge></span>{s.date?<span className="small muted">{s.date}（北京时间，含当日）</span>:null}</div>;
}
export function PackageAccountFields({form,setForm,packages,showAssociation=true,className='span2'}){
 const value=form.package_id??'';
 const available=packages.map(p=>({value:String(p.id),label:`${p.name}${p.active===1||p.active===true?'':'（未上架）'}`}));
 if(value!==''&&value!==null&&!available.some(p=>p.value===String(value)))available.unshift({value:String(value),label:'原关联套餐 · 待核对'});
 return <>
  {showAssociation?<Field label="套餐档案关联" hint="仅直接关联或校正档案，不发积分、不创建订单。正常购买请用开通 / 续期。" className={className}><Select aria-label="套餐档案关联" value={String(value??'')} options={available} placeholder="不关联（共享默认）" onChange={e=>setForm(s=>({...s,package_id:e.target.value}))}/></Field>:null}
  <Field label="套餐到期日（北京时间）" hint={PACKAGE_DATE_HINT+' 留空表示不设日期。直接改日期不发放积分。'} className={className}><Input aria-label="套餐到期日（北京时间）" placeholder="YYYY-MM-DD" value={form.package_expire_at??''} onChange={e=>setForm(s=>({...s,package_expire_at:e.target.value}))}/></Field>
 </>;
}
export function RenewalPreview({account,months,kind='package'}){
 if(kind==='booster')return <span>加油包只增加机构共享积分，不改变个人套餐关联、到期日或账号状态。</span>;
 if(!account)return <span>请选择账号后核对续期日期。</span>;
 try{return <span>预计到期日：<b>{previewPackageRenewal(account.package_expire_at,Number(months))}</b>（北京时间，含当日；以实际订单回执为准）</span>;}
 catch{return <span>原到期日、月数或当前日期无法核对，请先校正档案或填写有效月数；实际激活由服务端核验。</span>;}
}
export function OrderReceiptCell({order}){
 if(order?.status!=='activated')return <span className="small muted">尚未实际开通</span>;
 const r=orderReceipt(order);
 if(r.points===null)return <span className="small muted">旧订单未登记实际积分与期限回执，不推算。</span>;
 const d=v=>v.date||v.label;
 return <div className="stack small" style={{gap:4}}><b>+{r.points.toLocaleString('zh-CN')} 共享积分</b><span>{r.result}</span><span className="muted">{d(r.before)} → {d(r.after)}（北京时间）</span></div>;
}
