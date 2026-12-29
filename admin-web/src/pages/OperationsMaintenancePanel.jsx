import React,{useEffect,useRef,useState} from 'react';
import {auth,fmtNum} from '../api.js';
import {Badge,Button} from '../components.jsx';
import {readMaintenanceStatus} from './operations-policy.js';
import {guardianSecureTransport} from './guardian-policy.js';
const states={never_run:'尚未运行',running:'已领取维护任务',succeeded:'最近维护成功',failed:'最近维护失败'};
const abnormal={wechat_pending:'待人工核对的微信充值',refund_held:'待人工核对的冻结退款',video_pending:'待人工核对的未结束视频'};
const cleanup={login_buckets:'到期登录失败桶',mfa_enrollments:'到期 MFA 申请',mfa_challenges:'到期 MFA 临时挑战',sms_verify_events:'旧短信验证限流事件',guardian_rate_events:'旧家长限流事件',org_rate_events:'旧机构限流事件',expired_sms_challenges:'已失效短信挑战',expired_media_reviews:'到期媒体审核原件'};
const utc=value=>value?value.replace('T',' ').replace(/\.\d{3}Z$/,' UTC'):'暂无';
export default function OperationsMaintenancePanel({user,token,sessionChanged}){
 const [state,setState]=useState({loading:true,data:null,error:false});
 const alive=useRef(false),current=useRef(null);const valid=()=>alive.current&&!sessionChanged&&auth.token===token&&guardianSecureTransport(window.location,window.isSecureContext);
 async function refresh(){
  if(current.current||!valid())return;const c=new AbortController();current.current=c;setState({loading:true,data:null,error:false});
  try{const data=await readMaintenanceStatus({user,token,signal:c.signal});if(valid()&&current.current===c)setState({loading:false,data,error:false});}
  catch{if(valid()&&current.current===c)setState({loading:false,data:null,error:true});}
  finally{if(current.current===c)current.current=null;}
 }
 useEffect(()=>{alive.current=true;if(!sessionChanged)void refresh();return()=>{alive.current=false;current.current?.abort();current.current=null;};},[sessionChanged,token]);
 const visible=auth.token===token&&!sessionChanged,d=visible?state.data:null;
 return <section data-testid="operations-maintenance" className="card" style={{marginTop:16,padding:16}} aria-busy={visible&&state.loading}>
  <div className="row between wrap"><div><b>本地维护与待核对异常</b><div className="small muted">读取服务器最近一次持久维护快照，不执行维护命令。</div></div><Button type="button" variant="outline" size="sm" loading={visible&&state.loading} disabled={!visible} onClick={()=>void refresh()}>刷新维护状态</Button></div>
  <p className="small muted" style={{marginTop:10}}>本地维护默认关闭，需运维独立明确启用。超时或缺少可核对时间的非终态订单与任务仅计数，不代表已失败；不会自动关闭、结算、退款、发通知或停服务。备份和留存清理仅在全部写者停机且人工确认的离线流程执行。</p>
  {!visible?<p className="small muted">登录已变化，请重新进入。</p>:state.loading?<p className="small muted">正在读取维护快照…</p>:state.error?<p className="small muted">维护状态暂不可用，请手动刷新。</p>:d&&<>
   <div className="row between" style={{margin:'10px 0'}}><Badge dot tone={d.state==='failed'||d.needs_attention?'amber':d.state==='succeeded'?'green':'gray'}>{states[d.state]}</Badge><span className="small muted">已领取任务 {fmtNum(d.attempts)} 次</span></div>
   <div className="grid g2" style={{gap:8}}>{[['started_at','最近领取'],['finished_at','最近结束'],['last_success_at','最近成功'],['next_run_at',d.state==='running'?'租约截止':'最早可再次运行']].map(([k,label])=><div key={k}><div className="small muted">{label}</div><div>{utc(d[k])}</div></div>)}</div>
   {d.needs_attention&&<p className="notice warn">有需要人工核对的维护状态或业务异常，请使用原业务的可信核对入口。</p>}
   {d.abnormal===null?<p className="small muted">尚无已成功维护的聚合记录，不能据此判断外部服务正常。</p>:<><h4>最近成功快照 · 异常计数</h4>{Object.entries(abnormal).map(([k,label])=><div className="row between" key={k} data-testid={'maintenance-abnormal-'+k}><span>{label}</span><b>{d.abnormal[k]>=d.count_cap?'≥ ':''}{fmtNum(d.abnormal[k])}</b></div>)}<h4>最近成功快照 · 短期认证清理</h4>{Object.entries(cleanup).map(([k,label])=><div className="row between small" key={k}><span>{label}</span><b>{d.cleanup[k]===null?'本次不支持':fmtNum(d.cleanup[k])}</b></div>)}</>}
  </>}
 </section>;
}
