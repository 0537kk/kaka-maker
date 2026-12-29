// Collect and normalize student completions before any client receives a byte.
// Unrecognized/oversize/interrupted streams fail closed; never relay raw SSE,
// provider diagnostics, reasoning or arbitrary completion metadata.
import crypto from 'node:crypto';
import {inspectStudentOutput,studentOutputError} from './student-content-safety.js';
import {recordStudentContentEvent} from './student-content-events.js';
const LIMIT=2*1024*1024,MAX_TEXT=200000,MAX_ARGS=65536;
const SAFE_NAME=/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/,SAFE_ID=/^[A-Za-z0-9_-]{1,128}$/;
const FINISH=['stop','length','tool_calls','function_call','content_filter'];
const bad=()=>{throw studentOutputError('invalid_output');};
const max=()=>{throw studentOutputError('inspect_limit');};
const integer=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
export const isStudentRequest=req=>req.user?.role==='student';
export function safeStudentUsage(raw){
 const input=raw?.prompt_tokens??raw?.input_tokens,output=raw?.completion_tokens??raw?.output_tokens;
 if(!integer(input)||!integer(output))return null;
 return {prompt_tokens:input,completion_tokens:output,total_tokens:input+output};
}
export async function readStudentResponse(resp){
 const parts=[];let size=0;
 if(!resp.body)bad();
 try{for await(const offset of resp.body){const b=Buffer.from(offset);size+=b.length;if(size>LIMIT)max();parts.push(b);}}
 catch(e){if(e?.safetyReason)throw e;bad();}
 try{return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts,size));}catch{bad();}
}
export function enforceStudentOutput(db,req,value,{usageId=null,modality,secret}={}){
 if(!isStudentRequest(req))return;
 const finding=inspectStudentOutput(value,{secret});
 if(finding)rejectStudentOutput(db,req,finding,{usageId,modality});
}
export function rejectStudentOutput(db,req,reason,{usageId=null,modality}={}){
 recordStudentContentEvent(db,req,{stage:'output',reason,usageId,modality});throw studentOutputError(reason);
}
export async function cancelStudentProviderError(response){try{await response.body?.cancel();}catch{}}
function names(body){
 const out=new Set();for(const tool of Array.isArray(body.tools)?body.tools:[])if(typeof tool?.function?.name==='string')out.add(tool.function.name);
 for(const fn of Array.isArray(body.functions)?body.functions:[])if(typeof fn?.name==='string')out.add(fn.name);
 return out;
}
function validateChoice(i){if(i!==undefined&&i!==0)bad();}
function requiredString(s,limit){if(typeof s!=='string'||s.length>limit)bad();return s;}
function parseArguments(s){if(typeof s!=='string'||s.length>MAX_ARGS)max();try{const p=JSON.parse(s);if(!p||typeof p!=='object'||Array.isArray(p))bad();return p;}catch(e){if(e?.safetyReason)throw e;bad();}}
function checkTools(tools,provided,legacy){
 const ids=new Set(),actual=[];
 for(const t of tools){
  if(!SAFE_ID.test(t.id)||ids.has(t.id)||!SAFE_NAME.test(t.function.name)||!provided.has(t.function.name))bad();ids.add(t.id);
  actual.push({id:t.id,name:t.function.name,arguments:parseArguments(t.function.arguments)});
 }
 if(legacy){if(!SAFE_NAME.test(legacy.name)||!provided.has(legacy.name))bad();actual.push({name:legacy.name,arguments:parseArguments(legacy.arguments)});}
 return actual;
}
function finish(x,def='stop'){if(x===null||x===undefined)return def;if(!FINISH.includes(x))bad();return x;}
function addText(old,x,limit=MAX_TEXT){if(x===undefined||x===null)return old;if(typeof x!=='string')bad();if(old.length+x.length>limit)max();return old+x;}
const base=(model)=>({id:'chatcmpl-kaka-'+crypto.randomBytes(12).toString('hex'),created:Math.floor(Date.now()/1000),model});
export function projectStudentCompletion(payload,body,model){
 if(!payload||!Array.isArray(payload.choices)||payload.choices.length!==1)bad();
 const c=payload.choices[0];validateChoice(c.index);const m=c.message;
 if(!m||typeof m!=='object'||Array.isArray(m)||m.role!=null&&m.role!=='assistant')bad();
 const content=m.content===null||m.content===undefined?null:requiredString(m.content,MAX_TEXT),out={role:'assistant',content};
 if(m.tool_calls!==undefined){
  if(!Array.isArray(m.tool_calls)||m.tool_calls.length>32)bad();
  out.tool_calls=m.tool_calls.map(t=>{
   if(t?.type!=='function')bad();
   return {id:requiredString(t.id,128),type:'function',function:{name:requiredString(t.function?.name,64),arguments:requiredString(t.function?.arguments,MAX_ARGS)}};
  });
 }
 if(m.function_call!==undefined&&m.function_call!==null)out.function_call={name:requiredString(m.function_call.name,64),arguments:requiredString(m.function_call.arguments,MAX_ARGS)};
 const tools=checkTools(out.tool_calls||[],names(body),out.function_call);
 if(!content&&!tools.length)bad();
 const finish_reason=finish(c.finish_reason);
 const usage=safeStudentUsage(payload.usage);
 return {payload:{...base(model),object:'chat.completion',choices:[{index:0,message:out,finish_reason}],...(usage?{usage}:{})},inspect:[content,tools],usage,text:content||'',toolArgs:(out.tool_calls||[]).map(t=>t.function.arguments).join('')+(out.function_call?.arguments||'')};
}
export function projectStudentStream(raw,body,model){
 let done=false,ended=false,content='',legacy=null,usage=null,frames=[],tools=new Map(),role=false,finishReason=null;
 const supplied=names(body),identity=base(model);
 for(const line of raw.split(/\r?\n/)){
  if(!line.trim()||line.startsWith(':'))continue;
  if(!line.startsWith('data:')||done)bad();
  const value=line.slice(5).trim();
  if(value==='[DONE]'){done=true;continue;}
  let obj;try{obj=JSON.parse(value);}catch{bad();}
  if(!obj||obj.error||!Array.isArray(obj.choices)||obj.choices.length>1)bad();
  if(obj.usage){const safe=safeStudentUsage(obj.usage);if(!safe)bad();if(usage&&JSON.stringify(usage)!==JSON.stringify(safe))bad();usage=safe;}
  if(obj.choices.length===0)continue;
  if(ended)bad();
  const c=obj.choices[0],d=c.delta;validateChoice(c.index);if(!d||typeof d!=='object'||Array.isArray(d))bad();
  const clean={};
  if(d.role!==undefined){if(d.role!=='assistant'||role)bad();role=true;clean.role='assistant';}
  if(d.content!==undefined&&d.content!==null){content=addText(content,d.content);clean.content=d.content;}
  if(d.tool_calls!==undefined&&d.tool_calls!==null){
   if(!Array.isArray(d.tool_calls)||d.tool_calls.length>32)bad();
   clean.tool_calls=d.tool_calls.map(t=>{
    if(!Number.isSafeInteger(t?.index)||t.index<0||t.index>=32||t.type!==undefined&&t.type!=='function'||!t.function||typeof t.function!=='object')bad();
    const existing=tools.get(t.index)||{id:'',type:'function',function:{name:'',arguments:''}},part={index:t.index,function:{}};
    if(t.id!==undefined){if(existing.id||typeof t.id!=='string'||!SAFE_ID.test(t.id))bad();existing.id=t.id;part.id=t.id;}
    if(t.type!==undefined)part.type='function';
    for(const k of ['name','arguments'])if(t.function[k]!==undefined){existing.function[k]=addText(existing.function[k],t.function[k],k==='name'?64:MAX_ARGS);part.function[k]=t.function[k];}
    tools.set(t.index,existing);return part;
   });
  }
  if(d.function_call!==undefined&&d.function_call!==null){
   if(typeof d.function_call!=='object'||Array.isArray(d.function_call))bad();legacy??={name:'',arguments:''};clean.function_call={};
   for(const k of ['name','arguments'])if(d.function_call[k]!==undefined){legacy[k]=addText(legacy[k],d.function_call[k],k==='name'?64:MAX_ARGS);clean.function_call[k]=d.function_call[k];}
  }
  if(c.finish_reason!==undefined&&c.finish_reason!==null){finishReason=finish(c.finish_reason);ended=true;}
  if(Object.keys(clean).length||ended)frames.push({...identity,object:'chat.completion.chunk',choices:[{index:0,delta:clean,finish_reason:ended?finishReason:null}]});
 }
 if(!done)bad();
 // A provider may omit a finish reason on a text-only stream but sends a
 // definitive [DONE]. The checked complete text is still a valid response.
 if(!ended){if(tools.size||legacy||!content)bad();frames.push({...identity,object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'stop'}]});}
 const list=[...tools.entries()].sort((a,b)=>a[0]-b[0]);if(list.some(([n],i)=>n!==i))bad();
 const actual=checkTools(list.map(x=>x[1]),supplied,legacy);
 if(!content&&!actual.length)bad();
 if(usage)frames.push({...identity,object:'chat.completion.chunk',choices:[],usage});
 return {frames,inspect:[content,actual],usage,text:content,toolArgs:list.map(x=>x[1].function.arguments).join('')+(legacy?.arguments||'')};
}

// Usage is measured independently of content acceptance. Even a rejected
// completion can have valid supplier usage; fall back to the original
// gateway's estimates rather than charging twice or exposing rejected data.
export function measureStudentCompletion(raw,stream){
 let usage=null,characters=0;
 const take=v=>{const u=safeStudentUsage(v?.usage);if(u)usage=u;for(const c of v?.choices||[]){const m=stream?c?.delta:c?.message;if(!m)continue;if(typeof m.content==='string')characters+=m.content.length;for(const t of Array.isArray(m.tool_calls)?m.tool_calls:[])if(typeof t?.function?.arguments==='string')characters+=t.function.arguments.length;if(typeof m.function_call?.arguments==='string')characters+=m.function_call.arguments.length;}};
 if(stream){for(const line of raw.split(/\r?\n/)){if(!line.startsWith('data:'))continue;try{take(JSON.parse(line.slice(5).trim()));}catch{}}}else{try{take(JSON.parse(raw));}catch{}}
 return {usage,characters};
}
