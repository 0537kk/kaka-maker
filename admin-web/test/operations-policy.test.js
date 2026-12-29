import test from 'node:test';import assert from 'node:assert/strict';
import {operationsAccess,parseOperationsStatus,readOperationsStatus,isOperationsPath} from '../src/pages/operations-policy.js';
import {canAccessRoute,filteredNav} from '../src/permissions.js';
const user={id:1,org_id:null,role:'platform_admin',capabilities:['operations.read']};
const status={ready:true,service:'kaka-cloud',version:'1.0.0',schema_version:16,uptime_seconds:0,checked_at:'2026-01-01T00:00:00.000Z',checks:{database:'ok',schema:'ok',cloud_storage:'ok',admin_web:'ok'},requests:{total:15,success:10,redirect:2,client_error:1,server_error:1,other:1}};

test('运行监控只接受平台角色+能力，不给机构或普通角色，并识别敏感入口编码形式',()=>{
 assert.equal(operationsAccess(user),true);assert.equal(canAccessRoute(user,'/admin/operations'),true);
 assert.equal(operationsAccess({...user,id:0}),false);assert.equal(operationsAccess({...user,org_id:9}),false);assert.equal(operationsAccess({...user,capabilities:['platform.manage']}),false);
 for(const role of ['org_admin','teacher','student']){assert.equal(operationsAccess({...user,role}),false);assert.equal(canAccessRoute({...user,role},'/admin/operations'),false);}
 const nav=[{items:[{to:'/admin/operations'}]}];assert.deepEqual(filteredNav({...user,capabilities:[]},nav),[]);
 for(const url of ['/admin/operations','/admin/operations/','/ADMIN/OPERATIONS','/admin/oper%61tions'])assert.equal(isOperationsPath(url),true);
 for(const url of ['/admin','/org/operations','/admin/operations/status','/invalid%'])assert.equal(isOperationsPath(url),false);
});

test('运行快照完整字段、UTC时间、真实健康状态以及独立计数一致性，不接收额外隐私内容',()=>{
 assert.deepEqual(parseOperationsStatus({data:{...status,private:'danger',checks:{...status.checks,details:'danger'},requests:{...status.requests,raw:'danger'}}}),status);
 const degraded={...status,ready:false,schema_version:null,checks:{database:'unavailable',schema:'unavailable',cloud_storage:'ok',admin_web:'unavailable'}};assert.deepEqual(parseOperationsStatus({data:degraded}),degraded);
 const mismatch={...status,ready:false,schema_version:15,checks:{...status.checks,schema:'mismatch'}};assert.deepEqual(parseOperationsStatus({data:mismatch}),mismatch);
 for(const d of [{...status,ready:1},{...status,ready:false},{...status,service:'other-service'},{...status,version:'<script>bad</script>'},{...status,schema_version:null},{...status,checked_at:'2026-02-30T00:00:00.000Z'},{...status,checked_at:'2026-01-01T00:00:00'},{...status,uptime_seconds:-1},{...status,uptime_seconds:1.5},{...status,requests:{...status.requests,total:16}},{...status,requests:{...status.requests,success:'10'}},{...status,checks:{...status.checks,schema:'ok',database:'unavailable'}},{...status,checks:{...status.checks,admin_web:'UNKNOWN'}}])assert.throws(()=>parseOperationsStatus({data:d}));
});

test('查询只发同源固定GET、不缓存或跟随重定向，拒绝远程HTTP/不安全上下文/缺权',async()=>{
 const calls=[];const fetcher=async(url,options)=>{calls.push({url,options});return new Response(JSON.stringify({data:status}),{headers:{'content-type':'application/json'}});};
 const args={user,token:'synthetic-token',location:{protocol:'https:',hostname:'monitor.invalid'},secureContext:true};
 assert.deepEqual(await readOperationsStatus(args,fetcher),status);assert.equal(calls[0].url,'/api/admin/operations/status');assert.equal(calls[0].options.method,'GET');assert.equal(calls[0].options.headers.Authorization,'Bearer synthetic-token');assert.equal(calls[0].options.cache,'no-store');assert.equal(calls[0].options.redirect,'error');assert.equal(calls[0].options.credentials,'omit');assert.equal('body' in calls[0].options,false);
 for(const patch of [{location:{protocol:'http:',hostname:'monitor.invalid'}},{secureContext:false},{user:{...user,capabilities:[]}},{token:''}])await assert.rejects(()=>readOperationsStatus({...args,...patch},fetcher));assert.equal(calls.length,1);
 for(const host of ['localhost','127.0.0.1','[::1]'])assert.deepEqual(await readOperationsStatus({...args,location:{protocol:'http:',hostname:host}},fetcher),status);
});

test('异常返回不泄露原始错误详情，只有有效身份失效才标记需重新登录',async()=>{
 const args={user,token:'synthetic-token',location:{protocol:'https:',hostname:'monitor.invalid'},secureContext:true};
 for(const [status,code,invalidSession] of [[403,'forbidden',false],[403,'org_disabled',true],[401,'unauthorized',true],[503,'backend_down',false]]){
  await assert.rejects(()=>readOperationsStatus(args,async()=>new Response(JSON.stringify({error:{code,message:'SECRET-DETAIL'}}),{status,headers:{'content-type':'application/json'}})),e=>e.status===status&&e.invalidSession===invalidSession&&!e.message.includes('SECRET-DETAIL'));
 }
});
