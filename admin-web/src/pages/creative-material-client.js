import {auth,ApiError,toQuery} from '../api.js';
import {digest,secureResourceOrigin,RESOURCE_FORMATS} from './course-asset-client.js';
const MiB=1024*1024,FORMATS={...RESOURCE_FORMATS,wav:{mime:'audio/wav',max:32*MiB}},EXT={png:'png',jpg:'jpeg',jpeg:'jpeg',mp4:'mp4',wav:'wav',pdf:'pdf',pptx:'pptx'};
const INVALID=new Set(['org_disabled','account_disabled','invalid_identity','no_org','session_revoked','org_service_not_started','org_service_expired','org_service_window_invalid','account_expired','account_expiry_invalid','credential_state_invalid','auth_https_required','password_change_required','mfa_required']);
export const canImportCreative=(spec)=>['png','jpeg','mp4','wav'].includes(spec?.format)&&spec.size_bytes<=8*MiB;
export function creativeFileIntent(file){
 const filename=file?.name;if(typeof filename!=='string'||!filename||filename.length>240||/[\\/:\u0000-\u001f\u007f]/.test(filename)||filename.startsWith('.'))throw Error('请选择合法素材文件名。');
 const format=EXT[filename.split('.').at(-1)?.toLowerCase()],spec=FORMATS[format];if(!spec)throw Error('仅支持 PNG、JPEG、MP4、PCM WAV、PDF、PPTX。');
 if(!Number.isSafeInteger(file.size)||file.size<1||file.size>spec.max)throw Error('超出该格式的素材容量上限。');return {filename,format,size_bytes:file.size};
}
export function materialToken(token=auth.token){if(!secureResourceOrigin(window.location))throw Error('私有素材必须使用 HTTPS 或本机环回连接。');if(!token||token!==auth.token)throw Error('登录身份已变化，请重新打开素材库。');return token;}
const base=scope=>scope==='admin'?'/api/admin/creative-materials':scope==='org'?'/api/org/creative-materials':null;
const good=v=>Number.isSafeInteger(v)&&v>0;
async function request(scope,suffix,token,{method='GET',body,raw=false,binary=false,signal}={}){
 materialToken(token);const root=base(scope);if(!root)throw Error('素材范围无效。');
 let r;try{r=await fetch(root+suffix,{method,headers:{Authorization:'Bearer '+token,Accept:binary?'*/*':'application/json',...(body!==undefined?{'Content-Type':raw?'application/octet-stream':'application/json'}:{})},body:body===undefined?undefined:raw?body:JSON.stringify(body),signal,redirect:'error',credentials:'omit',cache:'no-store'});}catch(e){if(e?.name==='AbortError')throw e;throw new ApiError('暂时无法连接素材服务，请核对状态后重试。',0,'network_error');}
 materialToken(token);
 if(!r.ok){let p;try{p=await r.json();}catch{}materialToken(token);const code=p?.error?.code||'',retry=r.headers.get('Retry-After');if(r.status===401||r.status===403&&INVALID.has(code)){auth.clear();auth.notice='登录身份已失效，请重新登录。';window.dispatchEvent(new CustomEvent('kaka:unauthorized'));}throw new ApiError((p?.error?.message||'素材操作未完成。')+(r.status===429&&/^\d{1,5}$/.test(retry||'')?'（请等待 '+retry+' 秒后手动重试）':''),r.status,code);}
 if(binary)return r;const json=await r.json();materialToken(token);return json;
}
export const listCreativeMaterials=(scope,filters,token,signal)=>request(scope,toQuery(filters),token,{signal});
export const listCreativeCategories=(scope,token,signal)=>request(scope,'/categories',token,{signal});
export async function uploadCreativeMaterial({scope,file,fields,token,requestId,sha256,signal}){
 materialToken(token);const fileSpec=creativeFileIntent(file);if(fields.confirm_distribution_rights!==true||!fields.title?.trim()||!fields.license_note?.trim()||typeof fields.allow_project_use!=='boolean'||fields.allow_project_use&&!canImportCreative(fileSpec)||typeof requestId!=='string')throw Error('请明确素材分发权、授权范围与实际文件。');
 const hash=sha256||await digest(file);materialToken(token);
 const input={...fileSpec,title:fields.title.trim(),category_id:fields.category_id,tags:fields.tags,sha256:hash,request_id:requestId,confirm_distribution_rights:true,allow_project_use:fields.allow_project_use,license_note:fields.license_note.trim(),...(scope==='admin'?{org_id:fields.org_id??null}:{})};
 const r=(await request(scope,'/uploads',token,{method:'POST',body:input,signal})).data;if(!/^[a-f0-9]{32}$/.test(r?.upload_id||''))throw Error('未返回可核对的上传预约。');
 const verify=u=>{const m=u?.material,a=m?.attachment;if(u?.status!=='completed'||!good(m?.id)||a?.filename!==fileSpec.filename||a?.format!==fileSpec.format||a?.size_bytes!==fileSpec.size_bytes||a?.sha256!==hash||a?.allow_project_use!==input.allow_project_use)throw Error('上传未完成或摘要不一致，请核对。');return m;};
 if(r.status==='completed')return verify(r);if(r.status!=='pending')throw Error('预约仍在处理或已失效，请刷新核对；不要重复创建。');
 try{return verify((await request(scope,'/uploads/'+r.upload_id+'/content',token,{method:'PUT',body:file,raw:true,signal})).data);}
 catch(e){if(e.status===0||e.status===409){const latest=(await request(scope,'/uploads/'+r.upload_id,token,{signal})).data;if(latest?.status==='completed')return verify(latest);}throw e;}
}
export function modifyCreative(scope,item,changes,token,archive=false){if(!good(item?.id)||!good(item.revision))throw Error('素材版本无效。');return request(scope,'/'+item.id,token,{method:archive?'DELETE':'PUT',body:{revision:item.revision,...changes}});}
export async function readCreativeFile(scope,item,preview,token,signal){
 const a=item?.attachment,spec=preview?a?.preview:a;
 if(!good(item?.id)||!spec||!Object.hasOwn(FORMATS,spec.format)||spec.mime!==FORMATS[spec.format].mime||!good(spec.size_bytes)||spec.size_bytes>FORMATS[spec.format].max||!/^[a-f0-9]{64}$/.test(spec.sha256)||typeof spec.filename!=='string'||!spec.filename||/[\\/:\u0000-\u001f\u007f]/.test(spec.filename)||preview&&(!a.preview_available||spec.format==='pptx'||spec.format==='mp4'&&spec.size_bytes>64*MiB)||!preview&&!a.download_available)throw Error('服务器未提供可核对的原件或预览。');
 const response=await request(scope,'/'+item.id+'/'+(preview?'preview':'download'),token,{binary:true,signal});
 if(response.status!==200||response.headers.get('content-length')!==String(spec.size_bytes)||response.headers.get('content-type')!==spec.mime||response.headers.get('x-content-sha256')!==spec.sha256||response.headers.get('content-range')||response.headers.get('content-encoding')&&response.headers.get('content-encoding')!=='identity'){try{await response.body?.cancel();}catch{}throw Error('素材大小、类型或摘要已变化，请刷新。');}
 const chunks=[],reader=response.body?.getReader();if(!reader)throw Error('无法读取文件。');let n=0,done=false;
 try{for(;;){const x=await reader.read();materialToken(token);if(x.done){done=true;break;}n+=x.value.byteLength;if(n>spec.size_bytes)throw Error('素材超出所选大小。');chunks.push(x.value);}}finally{if(!done)try{await reader.cancel();}catch{}reader.releaseLock();}
 const blob=new Blob(chunks,{type:spec.mime});if(n!==spec.size_bytes||await digest(blob)!==spec.sha256)throw Error('素材原件摘要校验失败。');materialToken(token);return {blob,spec};
}
