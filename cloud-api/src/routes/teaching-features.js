import { enforceOrgRate } from '../org-rate-limits.js';
// Fixed first-party, read-only teaching tools: internal MCP 2025-06-18 JSON HTTP subset.
// No external server, executable, arbitrary command, filesystem access or network connector is configured or invoked.
import {row,rows,run,tx,now} from '../db.js';
import {guard} from '../auth.js';
import {HttpError} from '../crud.js';
import {auditAction} from '../permissions.js';

const VERSION='2025-06-18',MCP='/api/org/mcp',P='/api/admin/teaching-features',O='/api/org/teaching-features';
const integer={type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER};
const items=Object.freeze([
  {key:'course_lesson_outline',type:'tool',name:'课程资料 / 课时概要',description:'只读查看已发布的官方或本机构课时概要与材料标题，不读取文件、URL或私有内容。',input_schema:{type:'object',properties:{lesson_id:integer,meeting_id:integer},required:['lesson_id'],additionalProperties:false}},
  {key:'classroom_timer',type:'tool',name:'课堂计时器',description:'计算当前有权访问的进行中课堂的计划剩余时间，不修改课堂。',input_schema:{type:'object',properties:{meeting_id:integer},additionalProperties:false}},
  {key:'storyboard_plan',type:'skill',name:'创作故事板',description:'先把点子整理成简短故事板，再开始创作。',template:'我的创作主题是：____。希望观众看到：____。\n请帮我将这个想法整理成开头、变化、结尾三个场景，每个场景用一句话说明画面与动作，再提出一个我能自己完成的小修改。不要替我完成作品。'},
  {key:'debug_reflection',type:'skill',name:'调试思路',description:'用观察、定位、验证的方法理解问题，不代做。',template:'我的预期是：____。实际发生的是：____。我已经尝试：____。\n请先帮我找出可能的原因，再给一个能由我自己验证的最小步骤。每次只改变一个因素，解释为什么，并让我先尝试。'},
  {key:'lesson_reflection',type:'skill',name:'课后复盘',description:'记录本节课做到了什么、学到了什么和下一步。',template:'本节课完成了：____。最有意思的发现是：____。遇到的困难是：____。下一次我想改进：____。\n请根据这四点帮我整理一份简短学习记录，并给出一个可执行的小目标。只使用我真实填写的内容。'}
]);
const byKey=new Map(items.map(x=>[x.key,x]));
const object=x=>Boolean(x&&typeof x==='object'&&!Array.isArray(x));
const only=(x,keys)=>object(x)&&Object.keys(x).every(k=>keys.includes(k));
const fail=(status,message,code)=>{throw new HttpError(status,message,code);};
const bad=(message='参数不合法',code='invalid_input')=>fail(400,message,code);
const forbidden=(message='未授权此教学功能')=>fail(403,message,'forbidden');
const missing=(message='该资源不存在或不可用')=>fail(404,message,'not_found');
const conflict=(message='当前状态不允许操作',code='invalid_state')=>fail(409,message,code);
const int=(v,label='编号')=>{if(!Number.isSafeInteger(v)||v<1)bad(label+'不合法');return v;};
const paramId=(v,label='编号')=>{if(typeof v!=='string'||!(/^[1-9][0-9]*$/).test(v))bad(label+'不合法');return int(Number(v),label);};
const audit=(db,req,action,key,detail={},result='success',orgId=req.user?.org_id??null)=>auditAction(db,req,{action,target_type:'teaching_feature',target_id:key,org_id:orgId,detail,result});
// Stored metadata is untrusted data, never a link or instruction to run. Strip
// external URL/path-looking strings and controls; never select asset content or URLs.
function safeText(value,max=120){
  return String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ')
    .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s]+/g,'[链接已隐藏]')
    .replace(/(^|[\s"'(\[{（【])(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|(?:\.\.[\\/])+|\/)[^\s"'()\[\]{}（）【】]+/g,'$1[路径已隐藏]')
    .replace(/\b(?:sk-|Bearer\s+)[A-Za-z0-9._-]{8,}/gi,'[凭据已隐藏]').trim().slice(0,max);
}
function platformPolicy(db,key){return row(db,'SELECT * FROM teaching_feature_platform WHERE item_key=?',[key])||{enabled:0,revision:0,updated_at:null};}
function orgPolicy(db,org,key){return row(db,'SELECT * FROM teaching_feature_org WHERE org_id=? AND item_key=?',[org,key])||{enabled:0,student_enabled:0,revision:0,updated_at:null};}
const publishedFeature=(x,template=false)=>({key:x.key,type:x.type,name:x.name,description:x.description,...(x.type==='tool'?{input_schema:x.input_schema}:template?{template:x.template}:{})});
function platformDto(db,x){
  const p=platformPolicy(db,x.key);return {...publishedFeature(x,true),enabled:p.enabled===1,revision:p.revision,updated_at:p.updated_at};
}
function orgDto(db,x,org){
  const p=platformPolicy(db,x.key),o=orgPolicy(db,org,x.key),effective=p.enabled===1&&o.enabled===1;
  return {...publishedFeature(x,true),platform_enabled:p.enabled===1,enabled:o.enabled===1,student_enabled:o.student_enabled===1,
    effective_enabled:effective,effective_student_enabled:effective&&o.student_enabled===1,revision:o.revision,updated_at:o.updated_at};
}
function canUse(db,req,x){
  const p=platformPolicy(db,x.key),o=orgPolicy(db,req.user.org_id,x.key);
  return p.enabled===1&&o.enabled===1&&(req.user.role!=='student'||o.student_enabled===1);
}
function findFeature(key){const x=byKey.get(key);if(!x)missing('没有此内置教学功能');return x;}
function validRevision(b,p){
  if(!Number.isSafeInteger(b.revision)||b.revision<0)bad('授权版本号不合法');
  if(b.revision!==p.revision)conflict('授权已被更新，请刷新后重试','stale_revision');
}
const actualClassMember=(db,m,uid)=>Boolean(row(db,`SELECT 1 ok FROM class_members cm JOIN users u ON u.id=cm.user_id AND u.org_id=?
  WHERE cm.class_id=? AND cm.user_id=? AND u.role='student' AND u.status='active'`,[m.org_id,m.class_id,uid]));
const attended=(db,m,uid)=>Boolean(row(db,'SELECT 1 ok FROM meeting_members WHERE meeting_id=? AND user_id=?',[m.id,uid]));
const sameOrgMeeting=(db,org,id)=>row(db,`SELECT m.*,c.teacher_id,c.status class_status FROM meetings m
  JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE m.id=? AND m.org_id=?`,[id,org]);
function currentMeeting(db,req){
  const role=req.user.role,uid=req.user.id,org=req.user.org_id;
  let filter,params;
  if(role==='student'){
    filter=` AND EXISTS(SELECT 1 FROM meeting_members mm WHERE mm.meeting_id=m.id AND mm.user_id=?)
      AND EXISTS(SELECT 1 FROM class_members cm WHERE cm.class_id=m.class_id AND cm.user_id=?)`;params=[uid,uid];
  }else if(role==='teacher'){filter=' AND c.teacher_id=?';params=[uid];}
  else{filter=' AND (m.opened_by=? OR EXISTS(SELECT 1 FROM meeting_members mm WHERE mm.meeting_id=m.id AND mm.user_id=?))';params=[uid,uid];}
  return row(db,`SELECT m.*,c.teacher_id,c.status class_status FROM meetings m JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id
    WHERE m.org_id=? AND m.state='live' AND c.status='active'${filter} ORDER BY m.started_at DESC,m.id DESC LIMIT 1`,[org,...params]);
}
function liveMeeting(db,req,provided){
  const role=req.user.role,uid=req.user.id,org=req.user.org_id;
  if(provided!==undefined)int(provided,'课堂编号');
  if(req.auth?.scope==='meeting'){
    if(provided!==undefined&&provided!==req.auth.meeting_id)forbidden('课堂会话不能切换到其他课堂');
    provided=req.auth.meeting_id;
  }
  const m=provided===undefined?currentMeeting(db,req):sameOrgMeeting(db,org,provided);
  if(!m){if(provided!==undefined)missing('课堂不存在');conflict('当前没有可用的进行中课堂','meeting_ended');}
  if(role==='teacher'&&m.teacher_id!==uid)forbidden('只能访问本人任教班级的课堂');
  if(role==='student'&&(!actualClassMember(db,m,uid)||!attended(db,m,uid)))forbidden('你未加入该课堂或已不在该班');
  if(m.state!=='live'||m.class_status!=='active')conflict('课堂已结束或班级已归档','meeting_ended');
  if(role==='student'&&req.auth?.scope!=='meeting'&&currentMeeting(db,req)?.id!==m.id)forbidden('只能访问当前进行中的课堂');
  return m;
}
function lessonFor(db,req,id,{timer=false}={}){
  const l=row(db,`SELECT l.id,l.series_id,l.title,l.summary,l.minutes,l.status,s.title course_title,s.source,s.org_id,s.status course_status,s.plaza_status
    FROM lessons l JOIN course_series s ON s.id=l.series_id WHERE l.id=?`,[id]);
  const visible=l&&(l.source==='official'&&l.org_id===null||l.source==='school'&&l.org_id===req.user.org_id||
    timer&&['school','plaza'].includes(l.source)&&l.plaza_status==='approved');
  if(!visible||l.status!=='published'||l.course_status!=='published')missing('课时不存在或未发布');
  return l;
}
function courseOutline(db,req,args){
  if(!only(args,['lesson_id','meeting_id']))bad('课程概要参数不合法');
  const id=int(args.lesson_id,'课时编号');
  if(args.meeting_id!==undefined||req.auth?.scope==='meeting'){
    const m=liveMeeting(db,req,args.meeting_id);
    if(m.lesson_id!==id)forbidden('此课时不属于指定课堂');
  }
  const l=lessonFor(db,req,id);
  const assets=rows(db,'SELECT id,title,kind,"group" AS group_name FROM lesson_assets WHERE lesson_id=? ORDER BY sort,id LIMIT 31',[id]);
  return {lesson_id:l.id,course_id:l.series_id,course_title:safeText(l.course_title),title:safeText(l.title),summary:safeText(l.summary,1600),
    minutes:Number.isSafeInteger(l.minutes)&&l.minutes>0?l.minutes:null,
    materials:assets.slice(0,30).map(x=>({id:x.id,title:safeText(x.title),kind:safeText(x.kind,40),group:safeText(x.group_name,40)})),truncated:assets.length>30};
}
function timerResult(db,req,args){
  if(!only(args,['meeting_id']))bad('课堂计时器参数不合法');
  const m=liveMeeting(db,req,args.meeting_id),l=lessonFor(db,req,m.lesson_id,{timer:true});
  if(!Number.isSafeInteger(l.minutes)||l.minutes<1||l.minutes>1440)conflict('课堂的课时计划时长无效','invalid_lesson_duration');
  const stamp=String(m.started_at||''),start=Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp)?stamp.replace(' ','T')+'Z':stamp);
  if(!Number.isFinite(start))conflict('课堂开始时间无效','invalid_meeting_time');
  const current=Date.now(),elapsed=Math.max(0,Math.floor((current-start)/1000));
  return {meeting_id:m.id,class_id:m.class_id,lesson_id:l.id,title:safeText(m.title||l.title),started_at:new Date(start).toISOString(),
    planned_minutes:l.minutes,elapsed_seconds:elapsed,remaining_seconds:Math.max(0,l.minutes*60-elapsed),server_time:new Date(current).toISOString()};
}
/** Origin is trustworthy only for the local same-origin browser or explicit deployment allowlist.
 * A client-provided Host alone does not authorize DNS-rebinding origins. Native Bearer calls have no Origin. */
async function originCheck(req){
  const raw=req.headers.origin;if(raw===undefined)return;
  let parsed;try{parsed=new URL(raw);}catch{fail(403,'不可信的 MCP 请求来源','untrusted_origin');}
  if(typeof raw!=='string'||parsed.origin!==raw||!['http:','https:'].includes(parsed.protocol))fail(403,'不可信的 MCP 请求来源','untrusted_origin');
  const allowed=new Set(String(process.env.KAKA_MCP_TRUSTED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean));
  if(allowed.has(parsed.origin))return;
  const loopback=['localhost','127.0.0.1','[::1]'].includes(parsed.hostname);
  let same=false;
  try{same=parsed.origin===new URL(req.protocol+'://'+req.headers.host).origin;}catch{}
  if(!(loopback&&same))fail(403,'不可信的 MCP 请求来源','untrusted_origin');
}
const rpcError=(reply,id,status,code,message,data)=>reply.code(status).send({jsonrpc:'2.0',id:id??null,error:{code,message,...(data?{data}:{} )}});
const rpcResult=(reply,id,result)=>reply.send({jsonrpc:'2.0',id,result});
const validRpcId=id=>(typeof id==='string'&&id.length>=1&&id.length<=64&&!(/[\u0000-\u001f\u007f]/.test(id)))||Number.isSafeInteger(id);
function acceptsBoth(req){
  const h=req.headers.accept;if(typeof h!=='string')return false;
  const types=h.split(',').flatMap(x=>{const [v,...parts]=x.trim().toLowerCase().split(';');return parts.some(p=>/^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(p))?[]:[v.trim()];});
  return types.includes('application/json')&&types.includes('text/event-stream');
}
export default async function teachingFeatureRoutes(app,{db}){
  const managePlatform=guard(db,['platform_admin'],'teaching_tools.manage');
  const manageOrg=guard(db,['org_admin'],'teaching_tools.manage');
  const use=guard(db,['org_admin','teacher','student'],'teaching_tools.use');
  app.get(P,{preHandler:managePlatform},async()=>({data:items.map(x=>platformDto(db,x)),total:items.length}));
  app.put(P+'/:key',{preHandler:managePlatform},async req=>tx(db,()=>{
    const x=findFeature(req.params.key),b=req.body,p=platformPolicy(db,x.key);
    if(!only(b,['enabled','revision'])||typeof b.enabled!=='boolean')bad('平台授权参数不合法');
    validRevision(b,p);
    const enabled=b.enabled?1:0;
    if(p.enabled!==enabled)run(db,`INSERT INTO teaching_feature_platform(item_key,enabled,revision,updated_at,updated_by) VALUES (?,?,?,?,?)
      ON CONFLICT(item_key) DO UPDATE SET enabled=excluded.enabled,revision=excluded.revision,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,[x.key,enabled,p.revision+1,now(),req.user.id]);
    let revoked=0;
    if(!enabled)revoked=Number(run(db,'UPDATE teaching_feature_org SET enabled=0,student_enabled=0,revision=revision+1,updated_at=?,updated_by=? WHERE item_key=? AND (enabled<>0 OR student_enabled<>0)',[now(),req.user.id,x.key]).changes);
    audit(db,req,'teaching.platform.policy',x.key,{enabled:b.enabled,revoked_org_count:revoked});
    return {data:platformDto(db,x)};
  }));
  app.get(O,{preHandler:manageOrg},async req=>({data:items.map(x=>orgDto(db,x,req.user.org_id)),total:items.length}));
  app.put(O+'/:key',{preHandler:manageOrg},async req=>tx(db,()=>{
    const x=findFeature(req.params.key),b=req.body,org=req.user.org_id,p=platformPolicy(db,x.key),o=orgPolicy(db,org,x.key);
    if(!only(b,['enabled','student_enabled','revision','confirm_student_use'])||typeof b.enabled!=='boolean'||typeof b.student_enabled!=='boolean')bad('机构授权参数不合法');
    validRevision(b,o);
    if(b.enabled&&p.enabled!==1)conflict('平台尚未允许此功能','platform_disabled');
    if(b.student_enabled&&!b.enabled)bad('学生授权必须同时启用机构功能');
    if(b.student_enabled&&o.student_enabled!==1&&b.confirm_student_use!==true)bad('请明确确认允许学生使用此功能','student_confirmation_required');
    const enabled=b.enabled?1:0,students=b.student_enabled&&enabled?1:0;
    if(o.enabled!==enabled||o.student_enabled!==students)run(db,`INSERT INTO teaching_feature_org(org_id,item_key,enabled,student_enabled,revision,updated_at,updated_by) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(org_id,item_key) DO UPDATE SET enabled=excluded.enabled,student_enabled=excluded.student_enabled,revision=excluded.revision,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,[org,x.key,enabled,students,o.revision+1,now(),req.user.id]);
    audit(db,req,'teaching.org.policy',x.key,{enabled:Boolean(enabled),student_enabled:Boolean(students)});
    return {data:orgDto(db,x,org)};
  }));
  app.get(O+'/catalog',{preHandler:use},async req=>{
    const available=items.filter(x=>canUse(db,req,x));
    return {data:{tools:available.filter(x=>x.type==='tool').map(x=>publishedFeature(x)),skills:available.filter(x=>x.type==='skill').map(x=>publishedFeature(x)),protocol_version:VERSION,mcp_path:MCP}};
  });
  app.get(O+'/skills/:key',{preHandler:use},async req=>{
    const x=findFeature(req.params.key);if(x.type!=='skill')missing();
    if(!canUse(db,req,x))forbidden();
    audit(db,req,'teaching.skill.view',x.key);return {data:publishedFeature(x,true)};
  });

  // Historical data is retained solely as redacted metadata. No legacy connector
  // route or arbitrary external transport is executable, even if a DB row is malformed.
  const legacy='/api/admin/mcp-connectors';
  const historical=x=>{
    let hint='未登记地址';
    if(x.endpoint){
      try{const u=new URL(x.endpoint);if(['http:','https:'].includes(u.protocol))hint=u.protocol+'//'+u.hostname+(u.port?':'+u.port:'');else hint='历史命令/地址已保留，未执行';}
      catch{hint='历史命令/地址已保留，未执行';}
    }
    return {id:x.id,name:safeText(x.name),description:safeText(x.description,500),category:safeText(x.category,40),transport:safeText(x.transport,24),endpoint_hint:hint,enabled:0,legacy:true,created_at:x.created_at};
  };
  app.get(legacy,{preHandler:managePlatform},async req=>{
    const q=req.query||{},page=q.page===undefined?1:paramId(q.page,'页码'),page_size=q.page_size===undefined?50:Math.min(200,paramId(q.page_size,'每页数量'));
    const offset=(page-1)*page_size;if(!Number.isSafeInteger(offset))bad('分页不合法');
    const conditions=[],params=[];
    if(q.category&&q.category!=='all'){conditions.push('category=?');params.push(String(q.category).slice(0,40));}
    if(q.enabled==='1'||q.enabled==='true')conditions.push('0=1');
    if(q.q){conditions.push('(name LIKE ? OR description LIKE ?)');params.push('%'+String(q.q).slice(0,200)+'%','%'+String(q.q).slice(0,200)+'%');}
    const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
    const total=Number(row(db,'SELECT COUNT(*) n FROM mcp_connectors'+where,params).n);
    return {data:rows(db,'SELECT * FROM mcp_connectors'+where+' ORDER BY id LIMIT ? OFFSET ?',[...params,page_size,offset]).map(historical),total,page,page_size};
  });
  app.get(legacy+'/:id',{preHandler:managePlatform},async req=>{
    const x=row(db,'SELECT * FROM mcp_connectors WHERE id=?',[paramId(req.params.id)]);if(!x)missing();return {data:historical(x)};
  });
  const locked=async()=>fail(403,'历史连接器只读保留，不支持配置或执行外部连接','legacy_connector_read_only');
  app.post(legacy,{preHandler:managePlatform},locked);
  app.put(legacy+'/:id',{preHandler:managePlatform},locked);app.patch(legacy+'/:id',{preHandler:managePlatform},locked);app.delete(legacy+'/:id',{preHandler:managePlatform},locked);

  const mcpOpts={preHandler:[originCheck,use],config:{cors:false},bodyLimit:8192};
  app.get(MCP,mcpOpts,async(req,reply)=>reply.header('Allow','POST').code(405).send({error:{code:'method_not_allowed',message:'只支持内部 JSON-RPC POST，不提供 SSE'}}));
  app.delete(MCP,mcpOpts,async(req,reply)=>reply.header('Allow','POST').code(405).send({error:{code:'method_not_allowed',message:'此内部协议无服务器会话'}}));
  app.post(MCP,mcpOpts,async(req,reply)=>{
    const b=req.body,id=validRpcId(b?.id)?b.id:null;
    if(!acceptsBoth(req))return rpcError(reply,id,400,-32600,'Accept 必须包含 application/json 与 text/event-stream');
    if(!only(b,['jsonrpc','id','method','params'])||b.jsonrpc!=='2.0'||typeof b.method!=='string'||b.method.length>64)return rpcError(reply,id,400,-32600,'无效的单条 JSON-RPC 请求');
    const isNotification=b.method==='notifications/initialized';
    if(isNotification?Object.hasOwn(b,'id'):!validRpcId(b.id))return rpcError(reply,id,400,-32600,'JSON-RPC 请求编号无效');
    const header=req.headers['mcp-protocol-version'];
    if((b.method!=='initialize'&&header!==VERSION)||(header!==undefined&&header!==VERSION))return rpcError(reply,id,400,-32600,'仅支持 MCP 2025-06-18');
    const params=b.params===undefined?{}:b.params;
    if(b.method==='initialize'){
      if(!only(params,['protocolVersion','capabilities','clientInfo'])||params.protocolVersion!==VERSION||!object(params.capabilities)||
        !only(params.clientInfo,['name','version'])||typeof params.clientInfo.name!=='string'||!params.clientInfo.name.trim()||params.clientInfo.name.length>80||typeof params.clientInfo.version!=='string'||params.clientInfo.version.length>40)
        return rpcError(reply,id,400,-32602,'初始化参数或协议版本不合法');
      return rpcResult(reply,id,{protocolVersion:VERSION,capabilities:{tools:{listChanged:false}},serverInfo:{name:'kaka-teaching-tools',version:'1.0'}});
    }
    if(isNotification){
      if(!only(params,[]))return rpcError(reply,null,400,-32602,'通知参数不合法');
      return reply.code(202).send();
    }
    if(b.method==='tools/list'){
      if(!only(params,[]))return rpcError(reply,id,400,-32602,'列表参数不合法');
      return rpcResult(reply,id,{tools:items.filter(x=>x.type==='tool'&&canUse(db,req,x)).map(x=>({name:x.key,description:x.description,inputSchema:x.input_schema}))});
    }
    if(b.method!=='tools/call')return rpcError(reply,id,200,-32601,'不支持该 MCP 方法');
    if(!only(params,['name','arguments'])||typeof params.name!=='string'||!object(params.arguments===undefined?{}:params.arguments))return rpcError(reply,id,400,-32602,'工具参数不合法');
    const x=byKey.get(params.name);
    if(!x||x.type!=='tool')return rpcError(reply,id,400,-32602,'只允许固定内置只读工具');
    if(x.key==='course_lesson_outline' && canUse(db,req,x))enforceOrgRate(db,req,'course_access');
    try{
      const data=tx(db,()=>{
        if(!canUse(db,req,x))forbidden();
        const output=x.key==='course_lesson_outline'?courseOutline(db,req,params.arguments??{}):timerResult(db,req,params.arguments??{});
        audit(db,req,'teaching.tool.call',x.key,{lesson_id:output.lesson_id??null,meeting_id:output.meeting_id??params.arguments?.meeting_id??null});
        return output;
      });
      return rpcResult(reply,id,{content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data,isError:false});
    }catch(e){
      if(!(e instanceof HttpError))throw e;
      audit(db,req,'teaching.tool.call',x.key,{status:e.statusCode,error_code:e.code},'denied');
      const code=e.statusCode===400?-32602:e.statusCode===403?-32003:e.statusCode===404?-32004:-32009;
      return rpcError(reply,id,e.statusCode,code,e.message,{code:e.code});
    }
  });
}
