// Official built-ins only. The renderer cannot supply a transport, endpoint,
// command, path or any other MCP operation. All outputs are inert read-only data.
const ROOT='/api/org/teaching-features',MCP_PATH='/api/org/mcp',PROTOCOL='2025-06-18';
const COURSE='course_lesson_outline',TIMER='classroom_timer';
const SKILLS=new Set(['storyboard_plan','debug_reflection','lesson_reflection']);
const TOOLS=new Set([COURSE,TIMER]);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const nonnegative=v=>Number.isSafeInteger(v)&&v>=0;
const str=(v,n)=>typeof v==='string'?v.slice(0,n):'';
const problem=(message,code='invalid_teaching_request',status=400)=>Object.assign(new Error(message),{code,status});
function toolSchema(name,s){
 if(!TOOLS.has(name)||!s||s.type!=='object'||!s.properties||typeof s.properties!=='object'||Array.isArray(s.properties)||s.additionalProperties===true)return null;
 const expected=name===COURSE?['lesson_id','meeting_id']:['meeting_id'];
 if(Object.keys(s.properties).length!==expected.length||expected.some(k=>s.properties[k]?.type!=='integer'))return null;
 const required=s.required??[];
 if(!Array.isArray(required)||(name===COURSE?(required.length!==1||required[0]!=='lesson_id'):required.length!==0))return null;
 const properties=Object.fromEntries(expected.map(k=>{
   const p=s.properties[k];return [k,{type:'integer',...(positive(p.minimum)?{minimum:p.minimum}:{}),...(positive(p.maximum)?{maximum:p.maximum}:{}),...(typeof p.description==='string'?{description:p.description.slice(0,500)}:{})}];
 }));
 return {type:'object',properties,required:[...required],additionalProperties:false};
}
function normalizeCatalog(reply){
 const d=reply?.data;
 if(!d||d.mcp_path!==MCP_PATH||d.protocol_version!==PROTOCOL||!Array.isArray(d.tools)||!Array.isArray(d.skills))throw problem('官方教学工具目录无法确认，请刷新。','teaching_catalog_invalid',502);
 const tools=[],skills=[];
 for(const t of d.tools){if(!t||t.type!=='tool'||tools.some(x=>x.key===t.key))continue;const schema=toolSchema(t.key,t.input_schema);if(!schema)continue;tools.push({key:t.key,type:'tool',name:str(t.name,120)||t.key,description:str(t.description,1000),input_schema:schema});}
 for(const s of d.skills){if(!s||s.type!=='skill'||!SKILLS.has(s.key)||skills.some(x=>x.key===s.key))continue;skills.push({key:s.key,type:'skill',name:str(s.name,120)||s.key,description:str(s.description,1000)});}
 return {tools,skills,protocol_version:PROTOCOL,mcp_path:MCP_PATH};
}
function intersectMcpTools(catalog,result){
 if(!Array.isArray(result?.tools))throw problem('官方 MCP 工具列表返回异常。','teaching_catalog_invalid',502);
 const tools=catalog.tools.flatMap(t=>{
   const item=result.tools.find(m=>m?.name===t.key),schema=toolSchema(t.key,item?.inputSchema);
   if(!schema)return [];
   return [{...t,input_schema:schema}];
 });
 return {...catalog,tools};
}
function prepareToolArguments(name,args,confirmed,source=null){
 if(confirmed!==true)throw problem('请明确点击要读取的教学工具。','tool_confirmation_required');
 if(!TOOLS.has(name)||!args||typeof args!=='object'||Array.isArray(args))throw problem('只允许调用官方内置教学工具。','tool_not_allowed',403);
 const allowed=name===COURSE?['lesson_id','meeting_id']:['meeting_id'];
 if(Object.keys(args).some(k=>!allowed.includes(k)||!positive(args[k])))throw problem('教学工具只接受合法的数字编号，不能包含路径、网址或命令。');
 if(source){
   if(!positive(source.meetingId)||!positive(source.lessonId)||!positive(source.classId))throw problem('本机课堂来源无效。','invalid_classroom');
   if(args.meeting_id!==undefined&&args.meeting_id!==source.meetingId||name===COURSE&&args.lesson_id!==undefined&&args.lesson_id!==source.lessonId)throw problem('课堂项目只能读取所属的同一课堂和课时。','forbidden',403);
   return name===COURSE?{lesson_id:source.lessonId,meeting_id:source.meetingId}:{meeting_id:source.meetingId};
 }
 if(name===COURSE){
   if(!positive(args.lesson_id)||args.meeting_id!==undefined)throw problem('个人作品请选择可学习的已发布课时，不得伪造课堂来源。');
   return {lesson_id:args.lesson_id};
 }
 // The backend may provide an authorized default; the desktop deliberately
 // requires an explicit meeting selection for personal projects.
 if(!positive(args.meeting_id))throw problem('请选择一节自己有权限的进行中课堂。');
 return {meeting_id:args.meeting_id};
}
function normalizeToolResult(name,result,args,source=null){
 if(result?.isError!==false||!result.structuredContent||typeof result.structuredContent!=='object'||Array.isArray(result.structuredContent))throw problem('教学工具未返回可核对的只读结果。','tool_result_invalid',502);
 const d=result.structuredContent;
 if(name===COURSE){
   if(d.lesson_id!==args.lesson_id||!positive(d.course_id)||typeof d.title!=='string'||typeof d.summary!=='string'||!Array.isArray(d.materials)||(d.minutes!==null&&!positive(d.minutes)))throw problem('返回的课时概要与选择不一致。','tool_result_invalid',502);
   const material=d.materials.filter(m=>positive(m?.id)).slice(0,100).map(m=>({id:m.id,title:str(m.title,300),kind:str(m.kind,120),group:str(m.group,120)}));
   return {lesson_id:d.lesson_id,course_id:d.course_id,course_title:str(d.course_title,300),title:str(d.title,300),summary:str(d.summary,16000),minutes:d.minutes,materials:material,truncated:d.truncated===true||d.materials.length>material.length||d.summary.length>16000};
 }
 if(name===TIMER){
   if(d.meeting_id!==args.meeting_id||!positive(d.class_id)||!positive(d.lesson_id)||source&&(d.class_id!==source.classId||d.lesson_id!==source.lessonId)||
     typeof d.title!=='string'||(!positive(d.planned_minutes)||d.planned_minutes>1440)||!nonnegative(d.elapsed_seconds)||!nonnegative(d.remaining_seconds)||typeof d.started_at!=='string'||typeof d.server_time!=='string')throw problem('返回的课堂计时与选择不一致。','tool_result_invalid',502);
   return {meeting_id:d.meeting_id,class_id:d.class_id,lesson_id:d.lesson_id,title:str(d.title,300),started_at:str(d.started_at,80),planned_minutes:d.planned_minutes,elapsed_seconds:d.elapsed_seconds,remaining_seconds:d.remaining_seconds,server_time:str(d.server_time,80)};
 }
 throw problem('工具未知。','tool_not_allowed',403);
}
function normalizeSkill(reply,key){
 const d=reply?.data;
 if(!SKILLS.has(key)||!d||d.key!==key||d.type!=='skill'||typeof d.template!=='string'||!d.template.trim()||d.template.length>12000||d.template.includes('\0'))throw problem('技能文字模板不可用。','skill_unavailable',404);
 return {key,type:'skill',name:str(d.name,120)||key,description:str(d.description,1000),template:d.template};
}
module.exports={ROOT,MCP_PATH,PROTOCOL,TOOLS,SKILLS,normalizeCatalog,intersectMcpTools,prepareToolArguments,normalizeToolResult,normalizeSkill};
