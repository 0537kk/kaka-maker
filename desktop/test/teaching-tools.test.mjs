import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
const mainPath=fileURLToPath(new URL('../electron/main.cjs',import.meta.url)),require=createRequire(mainPath);
const root='/api/org/teaching-features',mcp='/api/org/mcp';
const protocol='2025-06-18';
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const int={type:'integer',minimum:1};
const course={key:'course_lesson_outline',type:'tool',name:'课时概要',description:'只读课程',input_schema:schema({lesson_id:int,meeting_id:int},['lesson_id'])};
const timer={key:'classroom_timer',type:'tool',name:'课堂计时',description:'读取服务器时间',input_schema:schema({meeting_id:int})};
const skill={key:'storyboard_plan',type:'skill',name:'分镜规划',description:'安全文字示例'};
const courseData={lesson_id:18,course_id:7,course_title:'课程',title:'合成课时',summary:'<script>不得执行</script>',minutes:40,materials:[{id:1,title:'资料',kind:'text',group:'课件'}],truncated:false};
const timerData={meeting_id:33,class_id:12,lesson_id:18,title:'课堂',started_at:'2026-12-29T00:00:00Z',planned_minutes:40,elapsed_seconds:25,remaining_seconds:2375,server_time:'2026-12-29T00:00:25Z'};
const catalog={data:{tools:[course,timer,{key:'shell',type:'tool',name:'evil',input_schema:schema({})}],skills:[skill,{key:'evil',type:'skill',name:'evil'}],protocol_version:protocol,mcp_path:mcp}};
test('仅两个内置工具和三个只读技能，Schema与参数白名单，课堂绑定不允许替换',()=>{
 const {normalizeCatalog,intersectMcpTools,prepareToolArguments,normalizeToolResult,normalizeSkill}=require('./teaching-policy.cjs');
 const got=normalizeCatalog(catalog);assert.deepEqual(got.tools.map(t=>t.key),[course.key,timer.key]);assert.deepEqual(got.skills.map(s=>s.key),[skill.key]);
 const listed=intersectMcpTools(got,{tools:[{name:course.key,description:course.description,inputSchema:course.input_schema},{name:'shell',inputSchema:schema({})}]});assert.deepEqual(listed.tools.map(t=>t.key),[course.key]);
 const src={meetingId:33,classId:12,lessonId:18};
 assert.deepEqual(prepareToolArguments(course.key,{},true,src),{lesson_id:18,meeting_id:33});
 assert.deepEqual(prepareToolArguments(timer.key,{},true,src),{meeting_id:33});
 assert.deepEqual(prepareToolArguments(course.key,{lesson_id:18},true,null),{lesson_id:18});
 for(const [name,args,confirmed,source] of [['shell',{},true,null],[course.key,{lesson_id:19},true,src],[timer.key,{meeting_id:34},true,src],[course.key,{lesson_id:18,meeting_id:33},true,null],[timer.key,{meeting_id:33,path:'/tmp'},true,null],[timer.key,{meeting_id:33},false,null],[timer.key,{meeting_id:'33'},true,null]])assert.throws(()=>prepareToolArguments(name,args,confirmed,source));
 const result=normalizeToolResult(course.key,{content:[{type:'text',text:JSON.stringify(courseData)}],structuredContent:{...courseData,secret:'NOT RETURNED'},isError:false},{lesson_id:18},null);assert.equal(result.summary,courseData.summary);assert.equal(result.secret,undefined);
 assert.throws(()=>normalizeToolResult(timer.key,{structuredContent:timerData,isError:false},{meeting_id:34},null));
 assert.equal(normalizeSkill({data:{...skill,template:'只读文字 <script>示例</script>'}},skill.key).template,'只读文字 <script>示例</script>');
});
test('真实主进程：MCP固定握手/list/call、实时禁用、跨项目/课堂/会话门禁、技能仅纯文本，不需要AI权限',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-teaching-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let userId=7,allowed=true,meetingLive=true,enabled=true,disableAfterList=false,defer=null;
 const handlers=new Map(),requests=[];
 const user=()=>({id:userId,org_id:9,role:'student',status:'active',capabilities:['class.read','course.read','meeting.read','work.read','work.manage',...(allowed?['teaching_tools.use']:[])]});
 class Runtime{constructor(){this.active=null;}async start(){}async shutdown(){}status(){return {state:'ready',ready:true};}}
 const stub={app:{isPackaged:false,setName(){},setPath(){},getVersion(){return '1.0.0'},getPath(){return dir;},whenReady(){return {then(){}}},on(){}},ipcMain:{handle:(n,f)=>handlers.set(n,f)},protocol:{registerSchemesAsPrivileged(){},handle(){}},safeStorage:{isEncryptionAvailable(){return false;}},shell:{openPath:async()=>''}};
 const context={meeting:{id:33,org_id:9,class_id:12,lesson_id:18,state:'live',title:'课堂'},class:{id:12,org_id:9,name:'班'},lesson:{id:18,title:'课'},my_usage:{used:3,cap:3,remaining:0}};
 const ctx=vm.createContext({require:n=>n==='electron'?stub:n==='./hermes-runtime.cjs'?{HermesRuntime:Runtime}:require(n),__dirname:path.dirname(mainPath),__filename:mainPath,process:{...process,env:{KAKA_USER_DATA:dir,KAKA_NO_KEYCHAIN:'1',KAKA_CLOUD_API:'https://fixture.invalid'},resourcesPath:dir},console,Buffer,URL,TextEncoder,TextDecoder,Response,Headers,AbortSignal,AbortController,setTimeout,clearTimeout,
 fetch:async(url,opts)=>{
   const p=new URL(url).pathname,b=opts.body?JSON.parse(opts.body):null;
   assert.equal(new URL(url).origin,'https://fixture.invalid');requests.push({p,b,headers:opts.headers});
   if(p==='/api/auth/login')return Response.json({token:'fake-testing-token-123456789'});
   if(p==='/api/auth/me')return Response.json({user:user(),org:{id:9,status:'active'},capabilities:user().capabilities});
   if(p==='/api/auth/logout')return Response.json({ok:true});
   if(p==='/api/org/meetings/current')return Response.json({data:meetingLive?context:null});
   if(p===root+'/catalog')return Response.json({data:{...catalog.data,tools:enabled?[course,timer]:[timer]}});
   if(p===root+'/skills/storyboard_plan')return Response.json({data:{...skill,template:'合成模板 <script>只保留文字</script>'}});
   if(p===mcp){
     assert.equal(opts.headers.Authorization,'Bearer fake-testing-token-123456789');assert.match(opts.headers.Accept,/application\/json.*text\/event-stream/);
     const ok=result=>Response.json({jsonrpc:'2.0',id:b.id,result});
     if(b.method==='initialize'){assert.equal(b.params.protocolVersion,protocol);return ok({protocolVersion:protocol,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});}
     assert.equal(opts.headers['MCP-Protocol-Version'],protocol);
     if(b.method==='notifications/initialized')return new Response(null,{status:202});
     if(b.method==='tools/list'){
       if(defer){const d=defer;defer=null;d.enter();await d.ready;}
       const live=enabled?[course,timer]:[timer];if(disableAfterList){enabled=false;disableAfterList=false;}
       return ok({tools:live.map(t=>({name:t.key,description:t.description,inputSchema:t.input_schema}))});
     }
     if(b.method==='tools/call'){
       if(!enabled&&b.params.name===course.key)return Response.json({jsonrpc:'2.0',id:b.id,error:{code:-32000,message:'工具已停用',data:{code:'tool_disabled'}}},{status:403});
       const data=b.params.name===course.key?courseData:timerData;return ok({content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data,isError:false});
     }
   }
   return Response.json({error:{code:'forbidden',message:'fixture拒绝'}},{status:403});
 }});
 vm.runInContext(fs.readFileSync(mainPath,'utf8')+'\nuserData='+JSON.stringify(dir)+';registerIpc();',ctx,{filename:mainPath});
 const call=(n,p)=>Promise.resolve().then(()=>handlers.get(n)(null,p));
 const login=await call('auth:login',{account:'A',password:'x'}),epoch=login.session_epoch;
 const personal=await call('projects:create',{title:'个人'}),classroom=await call('projects:create',{title:'课堂',meetingId:33});
 const env={projectId:personal.meta.id,expectedEpoch:epoch};
 const executions=()=>requests.filter(x=>x.p===mcp&&x.b?.method==='tools/call');
 let cat=await call('teaching:catalog',env);assert.equal(cat.ok,true);assert.equal(cat.data.tools.length,2);assert.equal(executions().length,0);
 assert.deepEqual(requests.filter(x=>x.p===mcp).map(x=>x.b.method),['initialize','notifications/initialized','tools/list']);
 assert.equal((await call('teaching:skill',{...env,key:'storyboard_plan'})).data.template.includes('<script>'),true);
 assert.equal((await call('teaching:skill',{...env,key:'../../shell'})).ok,false);assert.equal(executions().length,0);
 const run=(over={})=>call('teaching:call',{...env,name:course.key,args:{lesson_id:18},confirmed:true,...over});
 for(const args of [{expectedEpoch:undefined},{projectId:undefined},{confirmed:false},{name:'shell'},{args:{lesson_id:18,endpoint:'https://evil.invalid'}},{args:{lesson_id:18,meeting_id:33}}]){
   assert.equal((await run(args)).ok,false);assert.equal(executions().length,0);
 }
 assert.equal((await call('cloud:request',{method:'POST',path:mcp,body:{jsonrpc:'2.0',method:'tools/call'}})).ok,false);
 assert.equal((await run()).ok,true);assert.deepEqual(executions().at(-1).b.params.arguments,{lesson_id:18});
 assert.equal((await run({projectId:classroom.meta.id,args:{}})).ok,true);assert.deepEqual(executions().at(-1).b.params.arguments,{lesson_id:18,meeting_id:33});
 assert.equal((await run({projectId:classroom.meta.id,name:timer.key,args:{}})).ok,true);assert.deepEqual(executions().at(-1).b.params.arguments,{meeting_id:33});
 const before=executions().length;
 assert.equal((await run({projectId:classroom.meta.id,args:{lesson_id:99}})).ok,false);assert.equal(executions().length,before);
 meetingLive=false;assert.equal((await run({projectId:classroom.meta.id,name:timer.key,args:{}})).ok,false);assert.equal(executions().length,before);
 enabled=false;assert.equal((await run()).ok,false);assert.equal(executions().length,before);
 enabled=true;disableAfterList=true;assert.equal((await run()).ok,false);assert.equal(executions().length,before+1);
 enabled=true;let enter,release;const entered=new Promise(r=>enter=r),ready=new Promise(r=>release=r);defer={enter,ready};
 const pending=run();await entered;await call('auth:logout');userId=8;await call('auth:login',{account:'B',password:'x'});release();assert.equal((await pending).ok,false);assert.equal(executions().length,before+1);
 assert.equal((await run()).ok,false);assert.equal(executions().length,before+1);
});
