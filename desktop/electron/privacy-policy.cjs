// Exact native self-only privacy surface; no renderer-supplied actor, project,
// admin decision or arbitrary download address may reach the cloud.
const ROOT='/api/org/privacy-requests',CANDIDATES='/api/org/privacy-candidates',statuses=new Set(['all','pending','processing','completed','partial','rejected','withdrawn']);
const positive=n=>Number.isSafeInteger(n)&&n>0,plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const fail=(code='invalid_privacy_request',status=400)=>Object.assign(new Error(status===403?'当前账号不能使用该隐私操作。':'隐私请求参数无效。'),{code,status});
const denied=()=>fail('forbidden',403);
const exact=(b,fields,required=fields)=>plain(b)&&Object.keys(b).every(k=>fields.includes(k))&&required.every(k=>Object.hasOwn(b,k));
function prepare({apiPath,method,body,role,can,epoch,expectedEpoch,projectId,lockId,expectedGeneration}){
 if(role!=='student'||!can('class.read')||!can('privacy.read_own')||expectedEpoch!==epoch||!Number.isSafeInteger(expectedEpoch)||projectId!==undefined||lockId!==undefined||expectedGeneration!==undefined)throw denied();
 if(typeof apiPath!=='string'||apiPath.length>512||!['GET','POST'].includes(method))throw denied();
 if(method==='GET'){
  if(body!==undefined)throw denied();
  if(apiPath===CANDIDATES)return {method,path:CANDIDATES};
  if(apiPath===ROOT||apiPath.startsWith(ROOT+'?')){
   const u=new URL(apiPath,'https://fixture.invalid'),p=[...u.searchParams.entries()];
   if(u.pathname!==ROOT||u.hash||new Set(p.map(x=>x[0])).size!==p.length||p.some(([k,v])=>!['page','page_size','status'].includes(k)||k==='status'&&!statuses.has(v)||k!=='status'&&(!/^[1-9]\d{0,6}$/.test(v)||k==='page_size'&&Number(v)>100)))throw fail();
   return {method,path:ROOT+(p.length?'?'+u.searchParams.toString():'')};
  }
  const detail=/^\/api\/org\/privacy-requests\/([1-9]\d{0,14})$/.exec(apiPath);
  if(detail&&positive(Number(detail[1])))return {method,path:ROOT+'/'+detail[1]};
  const ex=/^\/api\/org\/privacy-requests\/([1-9]\d{0,14})\/export\?format=(json|csv)$/.exec(apiPath);
  if(ex&&positive(Number(ex[1])))return {method,path:ROOT+'/'+ex[1]+'/export?format='+ex[2]};
  throw denied();
 }
 if(!can('privacy.request'))throw denied();
 if(apiPath===ROOT){
  if(!exact(body,['kind','request_id','confirm','targets'],['kind','request_id','confirm'])||!['export','delete'].includes(body.kind)||typeof body.request_id!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(body.request_id)||body.confirm!==true)throw fail();
  if(body.kind==='export'){if(Object.hasOwn(body,'targets'))throw fail();return {method,path:ROOT,body:{kind:'export',request_id:body.request_id,confirm:true}};}
  const t=body.targets;
  if(!exact(t,['expired_media','work_ids'])||typeof t.expired_media!=='boolean'||!Array.isArray(t.work_ids)||t.work_ids.length>20||t.work_ids.some(x=>!positive(x))||new Set(t.work_ids).size!==t.work_ids.length||!t.expired_media&&!t.work_ids.length)throw fail();
  return {method,path:ROOT,body:{kind:'delete',request_id:body.request_id,confirm:true,targets:{expired_media:t.expired_media,work_ids:[...t.work_ids]}}};
 }
 const withdraw=/^\/api\/org\/privacy-requests\/([1-9]\d{0,14})\/withdraw$/.exec(apiPath);
 if(!withdraw||!positive(Number(withdraw[1]))||!exact(body,['revision','confirm'])||!positive(body.revision)||body.confirm!==true)throw denied();
 return {method,path:ROOT+'/'+withdraw[1]+'/withdraw',body:{revision:body.revision,confirm:true}};
}
module.exports={ROOT,CANDIDATES,prepare};
